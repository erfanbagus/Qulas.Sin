import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, isFirestoreQuotaError, OperationType } from './firebase';
import type {
  Currency,
  ItemType,
  MarketplaceItem,
  MarketplacePayload,
  PricingType,
  UserAcquisition,
  UserProfile,
} from '../types/marketplace';

function makeSafeId(prefix = 'item'): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

/** Recursively strip `undefined` values so Firestore accepts nested maps cleanly. */
function cleanForFirestore<T>(val: T): T {
  if (val === undefined) return null as unknown as T;
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) {
    return val.map((item) => cleanForFirestore(item)) as unknown as T;
  }
  const out: Record<string, any> = {};
  Object.entries(val as Record<string, any>).forEach(([k, v]) => {
    if (v !== undefined) {
      out[k] = cleanForFirestore(v);
    }
  });
  return out as T;
}

export async function syncUserProfile(user: User, provider: 'google' | 'password'): Promise<UserProfile> {
  const uid = user.uid;
  const displayName = (user.displayName || user.email?.split('@')[0] || 'AQULAS Creator').slice(0, 80);
  const email = (user.email || `${uid}@users.local`).slice(0, 160);
  const photoURL = (user.photoURL || '').slice(0, 500);

  const privateRef = doc(db, 'users', uid);
  const publicRef = doc(db, 'publicProfiles', uid);

  try {
    const existing = await getDoc(privateRef);
    if (!existing.exists()) {
      await setDoc(privateRef, {
        uid,
        displayName,
        email,
        photoURL,
        bio: '',
        provider,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const data = existing.data() || {};
      if (data.displayName !== displayName || data.email !== email || data.photoURL !== photoURL) {
        await updateDoc(privateRef, {
          displayName,
          email,
          photoURL,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    if (!isFirestoreQuotaError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
    }
    return { uid, displayName, email, photoURL, provider };
  }

  try {
    const existingPub = await getDoc(publicRef);
    if (!existingPub.exists()) {
      await setDoc(publicRef, {
        uid,
        displayName,
        photoURL,
        bio: '',
        updatedAt: serverTimestamp(),
      });
    } else {
      const pubData = existingPub.data() || {};
      if (pubData.displayName !== displayName || pubData.photoURL !== photoURL) {
        await updateDoc(publicRef, {
          displayName,
          photoURL,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (err) {
    if (!isFirestoreQuotaError(err)) {
      handleFirestoreError(err, OperationType.WRITE, `publicProfiles/${uid}`);
    }
  }

  return { uid, displayName, email, photoURL, provider };
}

export async function loginWithGoogle(): Promise<UserProfile> {
  const cred = await signInWithPopup(auth, googleProvider);
  return syncUserProfile(cred.user, 'google');
}

export async function registerWithEmail(
  name: string,
  email: string,
  password: string
): Promise<UserProfile> {
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (name.trim()) {
    await updateProfile(cred.user, { displayName: name.trim().slice(0, 80) });
  }
  return syncUserProfile(cred.user, 'password');
}

export async function loginWithEmail(email: string, password: string): Promise<UserProfile> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return syncUserProfile(cred.user, 'password');
}

export async function logoutAccount(): Promise<void> {
  await signOut(auth);
}

export async function fetchMarketplaceItems(): Promise<MarketplaceItem[]> {
  const path = 'marketplaceItems';
  try {
    const q = query(
      collection(db, path),
      where('published', '==', true),
      limit(60)
    );
    const snap = await getDocs(q);
    const rows: MarketplaceItem[] = [];
    snap.forEach((d) => {
      rows.push({ id: d.id, ...(d.data() as Omit<MarketplaceItem, 'id'>) });
    });
    rows.sort((a, b) => {
      const ta = a.createdAt?.seconds || 0;
      const tb = b.createdAt?.seconds || 0;
      return tb - ta;
    });
    return rows;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchMyPublishedItems(uid: string): Promise<MarketplaceItem[]> {
  const path = 'marketplaceItems';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const rows: MarketplaceItem[] = [];
    snap.forEach((d) => {
      rows.push({ id: d.id, ...(d.data() as Omit<MarketplaceItem, 'id'>) });
    });
    return rows;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function fetchMyAcquisitions(uid: string): Promise<UserAcquisition[]> {
  const path = `users/${uid}/acquisitions`;
  try {
    const q = query(collection(db, path), where('buyerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    const rows: UserAcquisition[] = [];
    snap.forEach((d) => rows.push(d.data() as UserAcquisition));
    return rows;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export interface PublishInput {
  itemType: ItemType;
  title: string;
  description: string;
  category: string;
  tags: string[];
  pricingType: PricingType;
  price: number;
  currency: Currency;
  previewIcon?: string;
  nodeCount: number;
  componentCount: number;
  hasTour: boolean;
  payload: MarketplacePayload;
}

export async function publishMarketplaceItem(
  user: UserProfile,
  input: PublishInput
): Promise<MarketplaceItem> {
  const id = makeSafeId('qls');
  const path = `marketplaceItems/${id}`;
  const cleanTags = input.tags
    .map((t) => t.trim().slice(0, 32))
    .filter(Boolean)
    .slice(0, 10);

  const safePrice = input.pricingType === 'free' ? 0 : Math.max(0, Math.min(100000000, Number(input.price) || 0));

  const docData = {
    id,
    ownerId: user.uid,
    authorName: (user.displayName || 'AQULAS Creator').slice(0, 80),
    authorPhoto: (user.photoURL || '').slice(0, 500),
    itemType: input.itemType,
    title: input.title.trim().slice(0, 100),
    description: input.description.trim().slice(0, 1000),
    category: (input.category || 'Automation').trim().slice(0, 50),
    tags: cleanTags,
    pricingType: input.pricingType,
    price: safePrice,
    currency: input.currency,
    previewIcon: (input.previewIcon || '').slice(0, 20000),
    nodeCount: Math.max(0, Math.min(2000, Math.round(input.nodeCount || 0))),
    componentCount: Math.max(0, Math.min(500, Math.round(input.componentCount || 0))),
    hasTour: Boolean(input.hasTour),
    payload: cleanForFirestore(input.payload),
    downloads: 0,
    likes: 0,
    published: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'marketplaceItems', id), docData);
    return {
      ...docData,
      createdAt: { seconds: Math.floor(Date.now() / 1000) },
      updatedAt: { seconds: Math.floor(Date.now() / 1000) },
    } as MarketplaceItem;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteMarketplaceItem(itemId: string): Promise<void> {
  const path = `marketplaceItems/${itemId}`;
  try {
    await deleteDoc(doc(db, 'marketplaceItems', itemId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function recordAcquisitionAndDownload(
  user: UserProfile,
  item: MarketplaceItem
): Promise<void> {
  const acqPath = `users/${user.uid}/acquisitions/${item.id}`;
  try {
    const acqRef = doc(db, 'users', user.uid, 'acquisitions', item.id);
    const existing = await getDoc(acqRef);
    if (!existing.exists()) {
      await setDoc(acqRef, {
        itemId: item.id,
        buyerId: user.uid,
        ownerId: item.ownerId,
        title: item.title.slice(0, 100),
        itemType: item.itemType,
        pricingType: item.pricingType,
        pricePaid: item.pricingType === 'free' ? 0 : item.price,
        currency: item.currency,
        acquiredAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, acqPath);
  }

  try {
    await updateDoc(doc(db, 'marketplaceItems', item.id), {
      downloads: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `marketplaceItems/${item.id}`);
  }
}

export async function toggleItemLike(itemId: string, delta: 1 | -1): Promise<void> {
  const path = `marketplaceItems/${itemId}`;
  try {
    await updateDoc(doc(db, 'marketplaceItems', itemId), {
      likes: increment(delta),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export interface WorkspacePayload {
  flow: any[];
  components: any[];
  examples?: any[];
}

export async function saveUserWorkspace(
  uid: string,
  workspaceData: WorkspacePayload,
  workspaceId = 'default',
  title = 'AQULAS Workspace'
): Promise<void> {
  const path = `users/${uid}/workspaces/${workspaceId}`;
  const safeData = cleanForFirestore({
    flow: Array.isArray(workspaceData.flow) ? workspaceData.flow : [],
    components: Array.isArray(workspaceData.components) ? workspaceData.components : [],
    examples: Array.isArray(workspaceData.examples) ? workspaceData.examples : [],
  });
  try {
    await setDoc(doc(db, 'users', uid, 'workspaces', workspaceId), {
      id: workspaceId,
      ownerId: uid,
      title: (title || 'AQULAS Workspace').slice(0, 100),
      version: '2.1',
      data: safeData,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadUserWorkspace(
  uid: string,
  workspaceId = 'default'
): Promise<WorkspacePayload | null> {
  const path = `users/${uid}/workspaces/${workspaceId}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'workspaces', workspaceId));
    if (!snap.exists()) return null;
    const raw = snap.data()?.data;
    if (!raw || typeof raw !== 'object') return null;
    return {
      flow: Array.isArray(raw.flow) ? raw.flow : [],
      components: Array.isArray(raw.components) ? raw.components : [],
      examples: Array.isArray(raw.examples) ? raw.examples : [],
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

const AI_SETTINGS_DOC_ID = 'ai_providers';

export async function saveUserAISettings(
  uid: string,
  settings: Record<string, any>
): Promise<void> {
  const path = `users/${uid}/workspaces/${AI_SETTINGS_DOC_ID}`;
  const safeData = cleanForFirestore(settings && typeof settings === 'object' ? settings : {});
  try {
    await setDoc(doc(db, 'users', uid, 'workspaces', AI_SETTINGS_DOC_ID), {
      id: AI_SETTINGS_DOC_ID,
      ownerId: uid,
      title: 'AI Provider Settings',
      version: '2.2',
      data: safeData,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadUserAISettings(
  uid: string
): Promise<Record<string, any> | null> {
  const path = `users/${uid}/workspaces/${AI_SETTINGS_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'workspaces', AI_SETTINGS_DOC_ID));
    if (!snap.exists()) return null;
    const raw = snap.data()?.data;
    return raw && typeof raw === 'object' ? (raw as Record<string, any>) : null;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

const AI_LOGS_DOC_ID = 'ai_prompt_logs';
export const AI_PROMPT_LOG_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
const AI_PROMPT_LOG_MAX_ENTRIES = 50;

export interface AIPromptLogEntry {
  id: string;
  timestamp: number;
  kind: string;
  scope?: string;
  prompt: string;
  language?: string;
  providerName?: string;
  providerModel?: string;
  status: string;
  targetNames?: string[];
  targetKeys?: string[];
  summary?: string;
  errorMessage?: string;
  streamed?: boolean;
  chars?: number;
  elapsedMs?: number;
}

export function pruneAIPromptLogEntries(
  rawEntries: unknown,
  now = Date.now()
): { entries: AIPromptLogEntry[]; removedCount: number } {
  const list = Array.isArray(rawEntries) ? rawEntries : [];
  const cutoff = now - AI_PROMPT_LOG_RETENTION_MS;
  const kept: AIPromptLogEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const ts = Number((item as any).timestamp);
    if (!Number.isFinite(ts) || ts < cutoff || ts > now + 60_000) continue;
    kept.push({
      id: String((item as any).id || `log-${ts}`),
      timestamp: ts,
      kind: String((item as any).kind || 'generate_component'),
      scope: String((item as any).scope || 'new'),
      prompt: String((item as any).prompt || '').slice(0, 1000),
      language: String((item as any).language || 'id'),
      providerName: String((item as any).providerName || '').slice(0, 80),
      providerModel: String((item as any).providerModel || '').slice(0, 100),
      status: String((item as any).status || 'success'),
      targetNames: Array.isArray((item as any).targetNames)
        ? (item as any).targetNames.slice(0, 30).map((n: any) => String(n || '').slice(0, 80))
        : [],
      targetKeys: Array.isArray((item as any).targetKeys)
        ? (item as any).targetKeys.slice(0, 30).map((k: any) => String(k || '').slice(0, 100))
        : [],
      summary: String((item as any).summary || '').slice(0, 300),
      errorMessage: String((item as any).errorMessage || '').slice(0, 400),
      streamed: Boolean((item as any).streamed),
      chars: Number((item as any).chars) || 0,
      elapsedMs: Number((item as any).elapsedMs) || 0,
    });
  }
  kept.sort((a, b) => b.timestamp - a.timestamp);
  const sliced = kept.slice(0, AI_PROMPT_LOG_MAX_ENTRIES);
  return { entries: sliced, removedCount: Math.max(0, list.length - sliced.length) };
}

export async function saveUserAIPromptLogs(
  uid: string,
  rawEntries: AIPromptLogEntry[],
  clientUpdatedAt = Date.now()
): Promise<{ entries: AIPromptLogEntry[]; updatedAt: number }> {
  const path = `users/${uid}/workspaces/${AI_LOGS_DOC_ID}`;
  const { entries } = pruneAIPromptLogEntries(rawEntries, Date.now());
  const safeUpdatedAt = Number(clientUpdatedAt) || Date.now();
  const safeData = cleanForFirestore({
    entries,
    updatedAt: safeUpdatedAt,
    prunedAt: Date.now(),
  });
  try {
    await setDoc(doc(db, 'users', uid, 'workspaces', AI_LOGS_DOC_ID), {
      id: AI_LOGS_DOC_ID,
      ownerId: uid,
      title: 'AI Prompt Logs',
      version: '1.0',
      data: safeData,
      updatedAt: serverTimestamp(),
    });
    return { entries, updatedAt: safeUpdatedAt };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadUserAIPromptLogs(
  uid: string
): Promise<{ entries: AIPromptLogEntry[]; updatedAt: number } | null> {
  const path = `users/${uid}/workspaces/${AI_LOGS_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'workspaces', AI_LOGS_DOC_ID));
    if (!snap.exists()) return null;
    const raw = snap.data()?.data;
    if (!raw || typeof raw !== 'object') return null;
    const { entries, removedCount } = pruneAIPromptLogEntries((raw as any).entries, Date.now());
    const updatedAt = Number((raw as any).updatedAt) || Date.now();
    // Persist pruned logs once when expired entries were removed (skip quietly if quota exhausted)
    if (removedCount > 0) {
      try {
        await saveUserAIPromptLogs(uid, entries, Date.now());
      } catch (pruneErr) {
        if (!isFirestoreQuotaError(pruneErr)) {
          console.warn('Failed to persist pruned AI logs to Firebase:', pruneErr);
        }
      }
    }
    return { entries, updatedAt };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}
