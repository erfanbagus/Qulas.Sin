/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from './lib/firebase';
import {
  loadUserAIPromptLogs,
  loadUserAISettings,
  loadUserWorkspace,
  saveUserAIPromptLogs,
  saveUserAISettings,
  saveUserWorkspace,
  syncUserProfile,
  type WorkspacePayload,
} from './lib/marketplaceService';
import { AuthModal } from './components/AuthModal';
import { MarketplaceModal } from './components/MarketplaceModal';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallBanner, PWAInstallGuideModal } from './components/PWAInstallButton';
import { usePWAInstall } from './hooks/usePWAInstall';
import type {
  MarketplaceItem,
  QulasExportSnapshot,
  UserProfile,
} from './types/marketplace';

const LOCAL_WS_KEY = 'qulas_local_workspace_v1';

function readLocalWorkspace(): WorkspacePayload | null {
  try {
    const raw = localStorage.getItem(LOCAL_WS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      flow: Array.isArray(parsed.flow) ? parsed.flow : [],
      components: Array.isArray(parsed.components) ? parsed.components : [],
      examples: Array.isArray(parsed.examples) ? parsed.examples : [],
    };
  } catch {
    return null;
  }
}

function writeLocalWorkspace(payload: WorkspacePayload): boolean {
  try {
    localStorage.setItem(
      LOCAL_WS_KEY,
      JSON.stringify({
        ...payload,
        updatedAt: Date.now(),
      })
    );
    return true;
  } catch {
    return false;
  }
}

export default function App() {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const pendingExportRef = useRef<Record<string, (snap: QulasExportSnapshot) => void>>({});
  const qulasReadyRef = useRef(false);
  const userRef = useRef<UserProfile | null>(null);
  const lastSavedHashRef = useRef<string>('');

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [marketOpen, setMarketOpen] = useState(false);
  const [marketTab, setMarketTab] = useState<'browse' | 'publish' | 'library'>('browse');
  const [pwaDismissed, setPwaDismissed] = useState(false);
  const [pwaGuideOpen, setPwaGuideOpen] = useState(false);
  const pwa = usePWAInstall();

  const postToQulas = useCallback((payload: Record<string, any>) => {
    iframeRef.current?.contentWindow?.postMessage(payload, '*');
  }, []);

  useEffect(() => {
    if (!qulasReadyRef.current) return;
    postToQulas({
      type: 'QULAS_PWA_STATE',
      state: {
        canInstall: pwa.canInstall,
        isIOS: pwa.isIOS,
        isStandalone: pwa.isStandalone,
      },
    });
  }, [pwa.canInstall, pwa.isIOS, pwa.isStandalone, postToQulas]);

  const syncAISettingsForState = useCallback(
    async (profile: UserProfile | null) => {
      if (!qulasReadyRef.current) return;
      if (!profile) {
        postToQulas({ type: 'QULAS_SET_AI_SETTINGS', uid: null, settings: null });
        return;
      }
      try {
        const cloudSettings = await loadUserAISettings(profile.uid);
        if (userRef.current?.uid !== profile.uid) return;
        postToQulas({
          type: 'QULAS_SET_AI_SETTINGS',
          uid: profile.uid,
          settings: cloudSettings,
        });
      } catch (err) {
        console.error('Failed to load AI provider settings:', err);
      }
    },
    [postToQulas]
  );

  const syncAILogsForState = useCallback(
    async (profile: UserProfile | null) => {
      if (!qulasReadyRef.current) return;
      if (!profile) {
        postToQulas({ type: 'QULAS_SET_AI_LOGS', uid: null, entries: null, updatedAt: 0 });
        return;
      }
      try {
        const cloudLogs = await loadUserAIPromptLogs(profile.uid);
        if (userRef.current?.uid !== profile.uid) return;
        postToQulas({
          type: 'QULAS_SET_AI_LOGS',
          uid: profile.uid,
          entries: cloudLogs ? cloudLogs.entries : null,
          updatedAt: cloudLogs ? cloudLogs.updatedAt : 0,
        });
      } catch (err) {
        console.error('Failed to load AI prompt logs:', err);
      }
    },
    [postToQulas]
  );

  const loadWorkspaceForState = useCallback(
    async (profile: UserProfile | null, showToast = false) => {
      if (!qulasReadyRef.current) return;
      if (profile) {
        try {
          const cloudWs = await loadUserWorkspace(profile.uid);
          if (cloudWs && (cloudWs.flow.length > 0 || cloudWs.components.length > 0)) {
            lastSavedHashRef.current = JSON.stringify(cloudWs);
            postToQulas({
              type: 'QULAS_LOAD_WORKSPACE',
              source: 'firebase',
              workspace: cloudWs,
              silent: !showToast,
            });
            return;
          }
          // If cloud is empty but user had local data before signing in, offer seamless sync
          const localWs = readLocalWorkspace();
          if (localWs && (localWs.flow.length > 0 || localWs.components.length > 0)) {
            await saveUserWorkspace(profile.uid, localWs);
            lastSavedHashRef.current = JSON.stringify(localWs);
            postToQulas({
              type: 'QULAS_NOTIFY',
              kind: 'success',
              message: 'Data lokal disinkronkan ke akun Firebase Anda.',
            });
          } else if (showToast) {
            postToQulas({
              type: 'QULAS_NOTIFY',
              kind: 'info',
              message: 'Belum ada workspace tersimpan di cloud.',
            });
          }
        } catch (err) {
          console.error('Failed to load cloud workspace:', err);
          if (showToast) {
            postToQulas({
              type: 'QULAS_NOTIFY',
              kind: 'error',
              message: 'Gagal memuat workspace dari Firebase.',
            });
          }
        }
      } else {
        const localWs = readLocalWorkspace();
        if (localWs && (localWs.flow.length > 0 || localWs.components.length > 0)) {
          lastSavedHashRef.current = JSON.stringify(localWs);
          postToQulas({
            type: 'QULAS_LOAD_WORKSPACE',
            source: 'localStorage',
            workspace: localWs,
            silent: !showToast,
          });
        } else if (showToast) {
          postToQulas({
            type: 'QULAS_NOTIFY',
            kind: 'info',
            message: 'Belum ada workspace tersimpan di perangkat ini.',
          });
        }
      }
    },
    [postToQulas]
  );

  // Auth Readiness Gate
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        const provider = fbUser.providerData.some((p) => p.providerId === 'google.com')
          ? 'google'
          : 'password';
        let profile: UserProfile;
        try {
          profile = await syncUserProfile(fbUser, provider);
        } catch {
          profile = {
            uid: fbUser.uid,
            displayName: fbUser.displayName || fbUser.email?.split('@')[0] || 'AQULAS User',
            email: fbUser.email || '',
            photoURL: fbUser.photoURL || '',
            provider,
          };
        }
        userRef.current = profile;
        setUser(profile);
        postToQulas({ type: 'QULAS_SET_USER', user: profile });
        void loadWorkspaceForState(profile, false);
        void syncAISettingsForState(profile);
        void syncAILogsForState(profile);
      } else {
        userRef.current = null;
        setUser(null);
        postToQulas({ type: 'QULAS_SET_USER', user: null });
        void loadWorkspaceForState(null, false);
        void syncAISettingsForState(null);
        void syncAILogsForState(null);
      }
      setAuthReady(true);
    });
    return unsub;
  }, [postToQulas, loadWorkspaceForState, syncAISettingsForState, syncAILogsForState]);

  // Listen to messages from Qulas iframe
  useEffect(() => {
    const onMessage = async (ev: MessageEvent) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'QULAS_READY') {
        qulasReadyRef.current = true;
        const isDark = document.documentElement.classList.contains('dark');
        postToQulas({ type: 'QULAS_SET_THEME', theme: isDark ? 'dark' : 'light' });
        postToQulas({ type: 'QULAS_SET_USER', user: userRef.current });
        void loadWorkspaceForState(userRef.current, false);
        void syncAISettingsForState(userRef.current);
        void syncAILogsForState(userRef.current);
        postToQulas({
          type: 'QULAS_PWA_STATE',
          state: {
            canInstall: pwa.canInstall,
            isIOS: pwa.isIOS,
            isStandalone: pwa.isStandalone,
          },
        });
      } else if (msg.type === 'QULAS_REQUEST_AI_LOGS') {
        void syncAILogsForState(userRef.current);
      } else if (msg.type === 'QULAS_SAVE_AI_LOGS' && Array.isArray(msg.entries)) {
        const activeUser = userRef.current;
        if (activeUser && (!msg.uid || msg.uid === activeUser.uid)) {
          try {
            await saveUserAIPromptLogs(activeUser.uid, msg.entries, msg.updatedAt || Date.now());
          } catch (err) {
            console.error('Failed to save AI prompt logs to cloud:', err);
          }
        }
      } else if (msg.type === 'QULAS_TRIGGER_PWA_INSTALL') {
        const res = await pwa.install();
        if (res === 'ios' || res === 'unavailable') {
          setPwaGuideOpen(true);
        }
      } else if (msg.type === 'QULAS_SAVE_AI_SETTINGS' && msg.settings) {
        const activeUser = userRef.current;
        if (activeUser && (!msg.uid || msg.uid === activeUser.uid)) {
          try {
            await saveUserAISettings(activeUser.uid, msg.settings);
          } catch (err) {
            console.error('Failed to save AI provider settings to cloud:', err);
            postToQulas({
              type: 'QULAS_NOTIFY',
              kind: 'error',
              message: 'Pengaturan AI tersimpan lokal, namun gagal sinkron ke Firebase.',
            });
          }
        }
      } else if (msg.type === 'QULAS_THEME_CHANGED') {
        const isDark = msg.theme === 'dark';
        document.documentElement.classList.toggle('dark', isDark);
        try {
          localStorage.setItem('qulas_theme', isDark ? 'dark' : 'light');
        } catch {}
      } else if (msg.type === 'QULAS_OPEN_MARKETPLACE') {
        setMarketTab('browse');
        setMarketOpen(true);
      } else if (msg.type === 'QULAS_OPEN_AUTH') {
        setAuthOpen(true);
      } else if (msg.type === 'QULAS_SAVE_WORKSPACE' && msg.workspace) {
        const ws: WorkspacePayload = msg.workspace;
        const hash = JSON.stringify(ws);
        // Skip no-op auto-save writes
        if (!msg.manual && hash === lastSavedHashRef.current) return;
        const activeUser = userRef.current;
        if (activeUser) {
          try {
            await saveUserWorkspace(activeUser.uid, ws);
            lastSavedHashRef.current = hash;
            if (msg.manual) {
              postToQulas({
                type: 'QULAS_NOTIFY',
                kind: 'success',
                message: 'Workspace tersimpan ke Firebase Cloud.',
              });
            }
          } catch (err) {
            console.error('Cloud save failed:', err);
            if (msg.manual) {
              postToQulas({
                type: 'QULAS_NOTIFY',
                kind: 'error',
                message: 'Gagal menyimpan ke Firebase. Periksa koneksi Anda.',
              });
            }
          }
        } else {
          const ok = writeLocalWorkspace(ws);
          if (ok) {
            lastSavedHashRef.current = hash;
            if (msg.manual) {
              postToQulas({
                type: 'QULAS_NOTIFY',
                kind: 'success',
                message: 'Workspace tersimpan di LocalStorage perangkat ini.',
              });
            }
          } else if (msg.manual) {
            postToQulas({
              type: 'QULAS_NOTIFY',
              kind: 'error',
              message: 'LocalStorage penuh atau tidak tersedia.',
            });
          }
        }
      } else if (msg.type === 'QULAS_REQUEST_WORKSPACE') {
        void loadWorkspaceForState(userRef.current, true);
      } else if (msg.type === 'QULAS_EXPORT_DATA_RESPONSE' && msg.requestId) {
        const resolver = pendingExportRef.current[msg.requestId];
        if (resolver) {
          resolver(msg.data);
          delete pendingExportRef.current[msg.requestId];
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [postToQulas, loadWorkspaceForState, syncAISettingsForState, syncAILogsForState, pwa]);

  const requestExportSnapshot = useCallback((): Promise<QulasExportSnapshot> => {
    return new Promise((resolve, reject) => {
      const reqId = `exp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        delete pendingExportRef.current[reqId];
        reject(new Error('Timeout membaca data editor AQULAS'));
      }, 4000);
      pendingExportRef.current[reqId] = (data) => {
        clearTimeout(timer);
        resolve(data);
      };
      postToQulas({ type: 'QULAS_REQUEST_EXPORT_DATA', requestId: reqId });
    });
  }, [postToQulas]);

  const handleInstallItem = useCallback(
    (item: MarketplaceItem) => {
      postToQulas({ type: 'QULAS_INSTALL_ITEM', item });
    },
    [postToQulas]
  );

  const handlePlayTour = useCallback(
    (item: MarketplaceItem) => {
      const tour =
        item.payload?.tour ||
        item.payload?.component?.tour ||
        item.payload?.components?.find((c) => c.tour?.steps?.length)?.tour;
      if (tour) {
        postToQulas({ type: 'QULAS_INSTALL_ITEM', item });
        setTimeout(() => {
          postToQulas({ type: 'QULAS_PLAY_TOUR', tour });
        }, 450);
      }
    },
    [postToQulas]
  );

  return (
    <main className="h-screen w-screen overflow-hidden bg-slate-50 dark:bg-slate-950 relative">
      <iframe
        ref={iframeRef}
        src="/qulas.html"
        title="AQULAS - Flow Logic & Marketplace"
        allow="autoplay; clipboard-write"
        className="w-full h-full border-0 block"
      />

      {authReady && (
        <>
          <AuthModal
            open={authOpen}
            user={user}
            onClose={() => setAuthOpen(false)}
            onAuthChange={(profile) => {
              setUser(profile);
              postToQulas({ type: 'QULAS_SET_USER', user: profile });
            }}
            onOpenMarketplace={(t = 'browse') => {
              setMarketTab(t);
              setMarketOpen(true);
            }}
          />

          <MarketplaceModal
            open={marketOpen}
            initialTab={marketTab}
            user={user}
            onClose={() => setMarketOpen(false)}
            onRequireAuth={() => setAuthOpen(true)}
            onRequestExportSnapshot={requestExportSnapshot}
            onInstallItem={handleInstallItem}
            onPlayTour={handlePlayTour}
          />
        </>
      )}

      <OfflineIndicator />

      <PWAInstallBanner
        pwa={pwa}
        dismissed={pwaDismissed}
        onDismiss={() => setPwaDismissed(true)}
        onOpenIOSGuide={() => setPwaGuideOpen(true)}
      />

      <PWAInstallGuideModal
        open={pwaGuideOpen}
        isIOS={pwa.isIOS}
        onClose={() => setPwaGuideOpen(false)}
      />
    </main>
  );
}
