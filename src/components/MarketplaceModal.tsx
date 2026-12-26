import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  X,
  Upload,
  Play,
  Download,
  Heart,
  Trash2,
  Package,
  GitBranch,
  Layers,
  Cpu,
  Volume2,
  Check,
  RefreshCw,
  Palette,
  Plug,
} from 'lucide-react';
import {
  deleteMarketplaceItem,
  fetchMarketplaceItems,
  fetchMyAcquisitions,
  fetchMyPublishedItems,
  publishMarketplaceItem,
  recordAcquisitionAndDownload,
  toggleItemLike,
} from '../lib/marketplaceService';
import type {
  Currency,
  ItemType,
  MarketplaceItem,
  PricingType,
  QulasExportSnapshot,
  UserAcquisition,
  UserProfile,
} from '../types/marketplace';

interface MarketplaceModalProps {
  open: boolean;
  initialTab?: 'browse' | 'publish' | 'library';
  user: UserProfile | null;
  onClose: () => void;
  onRequireAuth: () => void;
  onRequestExportSnapshot: () => Promise<QulasExportSnapshot>;
  onInstallItem: (item: MarketplaceItem) => void;
  onPlayTour: (item: MarketplaceItem) => void;
}

const TYPE_META: Record<ItemType, { label: string; icon: React.ReactNode }> = {
  component: { label: 'Component', icon: <Cpu className="w-3.5 h-3.5" /> },
  bundle: { label: 'Bundle', icon: <Package className="w-3.5 h-3.5" /> },
  flow: { label: 'Flow', icon: <GitBranch className="w-3.5 h-3.5" /> },
  flow_bundle: { label: 'Flow + Comp', icon: <Layers className="w-3.5 h-3.5" /> },
  theme: { label: 'Theme', icon: <Palette className="w-3.5 h-3.5" /> },
  plugin: { label: 'Plugin', icon: <Plug className="w-3.5 h-3.5" /> },
};

const CATEGORIES = ['Automation', 'Logic Gates', 'UI Widgets', 'Data & JSON', 'Utilities', 'AI & Prompts', 'Themes', 'Plugins'];

function formatPrice(item: MarketplaceItem): string {
  if (item.pricingType === 'free' || item.price <= 0) return 'Gratis';
  if (item.currency === 'USD') return `$${item.price.toFixed(2)}`;
  return `Rp ${item.price.toLocaleString('id-ID')}`;
}

export const MarketplaceModal: React.FC<MarketplaceModalProps> = ({
  open,
  initialTab = 'browse',
  user,
  onClose,
  onRequireAuth,
  onRequestExportSnapshot,
  onInstallItem,
  onPlayTour,
}) => {
  const [tab, setTab] = useState<'browse' | 'publish' | 'library'>(initialTab);
  const [items, setItems] = useState<MarketplaceItem[]>([]);
  const [myItems, setMyItems] = useState<MarketplaceItem[]>([]);
  const [acquisitions, setAcquisitions] = useState<UserAcquisition[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Browse Filters
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | ItemType>('all');
  const [priceFilter, setPriceFilter] = useState<'all' | PricingType>('all');
  const [selectedItem, setSelectedItem] = useState<MarketplaceItem | null>(null);
  const [likedIds, setLikedIds] = useState<Record<string, boolean>>({});
  const [actionMsg, setActionMsg] = useState('');

  // Publish Form State
  const [snapshot, setSnapshot] = useState<QulasExportSnapshot | null>(null);
  const [pubType, setPubType] = useState<ItemType>('component');
  const [pubTitle, setPubTitle] = useState('');
  const [pubDesc, setPubDesc] = useState('');
  const [pubCategory, setPubCategory] = useState('Automation');
  const [pubTags, setPubTags] = useState('');
  const [pubPricing, setPubPricing] = useState<PricingType>('free');
  const [pubPrice, setPubPrice] = useState('25000');
  const [pubCurrency, setPubCurrency] = useState<Currency>('IDR');
  const [selectedCompId, setSelectedCompId] = useState('');
  const [selectedBundleIds, setSelectedBundleIds] = useState<string[]>([]);
  const [selectedThemeId, setSelectedThemeId] = useState('');
  const [selectedPluginId, setSelectedPluginId] = useState('');
  const [publishing, setPublishing] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, open]);

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const publicList = await fetchMarketplaceItems();
      setItems(publicList);
      if (user) {
        const [mine, acqs] = await Promise.all([
          fetchMyPublishedItems(user.uid),
          fetchMyAcquisitions(user.uid),
        ]);
        setMyItems(mine);
        setAcquisitions(acqs);
      } else {
        setMyItems([]);
        setAcquisitions([]);
      }
    } catch (err: any) {
      setError('Gagal memuat Marketplace. Periksa koneksi atau aturan Firestore.');
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadData();
    void onRequestExportSnapshot()
      .then((snap) => {
        setSnapshot(snap);
        const nonSys = snap.components.filter((c) => !c.isSystem);
        const first = nonSys[0] || snap.components[0];
        if (first) setSelectedCompId(first.id);
        if (snap.themes?.[0]) setSelectedThemeId(snap.themes[0].id);
        if (snap.plugins?.[0]) setSelectedPluginId(snap.plugins[0].id);
      })
      .catch(() => {});
  }, [open, user?.uid]);

  const acquiredIdSet = useMemo(() => new Set(acquisitions.map((a) => a.itemId)), [acquisitions]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== 'all' && item.itemType !== typeFilter) return false;
      if (priceFilter !== 'all' && item.pricingType !== priceFilter) return false;
      if (q) {
        const hay = `${item.title} ${item.description} ${item.authorName} ${item.category} ${(item.tags || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, search, typeFilter, priceFilter]);

  if (!open) return null;

  const flash = (msg: string) => {
    setActionMsg(msg);
    setTimeout(() => setActionMsg(''), 3200);
  };

  const handleInstall = async (item: MarketplaceItem) => {
    if (item.pricingType === 'paid' && !acquiredIdSet.has(item.id) && item.ownerId !== user?.uid) {
      if (!user) {
        onRequireAuth();
        return;
      }
      try {
        await recordAcquisitionAndDownload(user, item);
        setAcquisitions((prev) => [
          ...prev,
          {
            itemId: item.id,
            buyerId: user.uid,
            ownerId: item.ownerId,
            title: item.title,
            itemType: item.itemType,
            pricingType: item.pricingType,
            pricePaid: item.price,
            currency: item.currency,
          },
        ]);
        setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, downloads: it.downloads + 1 } : it)));
        onInstallItem(item);
        flash(`"${item.title}" dibeli (simulasi) dan langsung dipasang ke AQULAS.`);
        setSelectedItem(null);
      } catch (err) {
        setError('Gagal menyimpan transaksi. Pastikan Anda sudah login.');
      }
      return;
    }

    if (user) {
      void recordAcquisitionAndDownload(user, item).catch(() => {});
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, downloads: it.downloads + 1 } : it)));
    }
    onInstallItem(item);
    flash(`"${item.title}" berhasil dipasang ke editor.`);
    setSelectedItem(null);
  };

  const handleLike = async (item: MarketplaceItem) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    const already = Boolean(likedIds[item.id]);
    const delta: 1 | -1 = already ? -1 : 1;
    setLikedIds((prev) => ({ ...prev, [item.id]: !already }));
    setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, likes: Math.max(0, it.likes + delta) } : it)));
    try {
      await toggleItemLike(item.id, delta);
    } catch {
      setLikedIds((prev) => ({ ...prev, [item.id]: already }));
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, likes: Math.max(0, it.likes - delta) } : it)));
    }
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!snapshot) {
      setError('Data editor AQULAS belum siap. Coba muat ulang.');
      return;
    }
    if (pubTitle.trim().length < 2) {
      setError('Judul minimal 2 karakter.');
      return;
    }

    let payload: MarketplaceItem['payload'] = {};
    let nodeCount = 0;
    let componentCount = 0;
    let previewIcon = '';
    let hasTour = false;

    if (pubType === 'component') {
      const comp = snapshot.components.find((c) => c.id === selectedCompId);
      if (!comp) {
        setError('Pilih komponen yang akan diunggah.');
        return;
      }
      payload = { component: comp, tour: comp.tour || null };
      componentCount = 1;
      previewIcon = comp.icon || '';
      hasTour = Boolean(comp.tour?.steps?.length);
    } else if (pubType === 'bundle') {
      const comps = snapshot.components.filter((c) => selectedBundleIds.includes(c.id));
      if (comps.length === 0) {
        setError('Centang minimal 1 komponen untuk bundle.');
        return;
      }
      payload = { components: comps };
      componentCount = comps.length;
      previewIcon = comps[0]?.icon || '';
      hasTour = comps.some((c) => Boolean(c.tour?.steps?.length));
    } else if (pubType === 'flow') {
      payload = { flow: snapshot.flowOnly.flow, tour: snapshot.flowOnly.tour || null };
      nodeCount = snapshot.flowOnly.nodeCount;
      hasTour = snapshot.flowOnly.hasTour;
    } else if (pubType === 'theme') {
      const themeObj = (snapshot.themes || []).find((t) => t.id === selectedThemeId);
      if (!themeObj) {
        setError('Pilih tema yang akan diunggah.');
        return;
      }
      payload = { theme: themeObj };
      componentCount = 1;
      hasTour = false;
    } else if (pubType === 'plugin') {
      const pluginObj = (snapshot.plugins || []).find((p) => p.id === selectedPluginId);
      if (!pluginObj) {
        setError('Pilih plugin yang akan diunggah.');
        return;
      }
      payload = { plugin: pluginObj };
      componentCount = 1;
      hasTour = false;
    } else {
      payload = {
        flow: snapshot.flowBundle.flow,
        components: snapshot.flowBundle.components,
        tour: snapshot.flowBundle.tour || null,
      };
      nodeCount = snapshot.flowBundle.nodeCount;
      componentCount = snapshot.flowBundle.componentCount;
      previewIcon = snapshot.flowBundle.components[0]?.icon || '';
      hasTour = snapshot.flowBundle.hasTour;
    }

    setPublishing(true);
    setError('');
    try {
      const created = await publishMarketplaceItem(user, {
        itemType: pubType,
        title: pubTitle.trim(),
        description: pubDesc.trim(),
        category: pubCategory,
        tags: pubTags.split(',').map((t) => t.trim()).filter(Boolean),
        pricingType: pubPricing,
        price: pubPricing === 'free' ? 0 : Number(pubPrice) || 0,
        currency: pubCurrency,
        previewIcon,
        nodeCount,
        componentCount,
        hasTour,
        payload,
      });
      setItems((prev) => [created, ...prev]);
      setMyItems((prev) => [created, ...prev]);
      setPubTitle('');
      setPubDesc('');
      setPubTags('');
      setTab('browse');
      flash(`"${created.title}" berhasil dipublikasikan ke Marketplace!`);
    } catch (err: any) {
      setError('Gagal mengunggah listing. Pastikan ukuran total flow/komponen wajar (< 900 KB).');
      console.error(err);
    } finally {
      setPublishing(false);
    }
  };

  const handleDeleteMine = async (id: string) => {
    try {
      await deleteMarketplaceItem(id);
      setMyItems((prev) => prev.filter((i) => i.id !== id));
      setItems((prev) => prev.filter((i) => i.id !== id));
      flash('Listing berhasil dihapus dari Marketplace.');
    } catch {
      setError('Gagal menghapus listing.');
    }
  };

  const toggleBundleSelection = (id: string) => {
    setSelectedBundleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="fixed inset-0 z-[11500] bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5">
      <div className="w-full max-w-6xl h-[92vh] rounded-2xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden text-slate-900 dark:text-slate-100">
        {/* Top Bar Contract (single row, 3 zones) */}
        <header className="px-5 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-6 shrink-0">
          <div className="font-bold text-base tracking-tight whitespace-nowrap shrink-0">
            AQULAS Marketplace
          </div>

          <nav className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 shrink-0">
            <button
              type="button"
              onClick={() => setTab('browse')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap transition-colors ${
                tab === 'browse'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Jelajahi
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  onRequireAuth();
                  return;
                }
                setTab('publish');
              }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap transition-colors ${
                tab === 'publish'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Unggah Karya
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  onRequireAuth();
                  return;
                }
                setTab('library');
              }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap transition-colors ${
                tab === 'library'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Koleksi Saya
            </button>
          </nav>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup Marketplace"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {actionMsg && (
          <div className="px-5 py-2 bg-emerald-50 dark:bg-emerald-950/50 border-b border-emerald-200 dark:border-emerald-800 text-xs font-medium text-emerald-800 dark:text-emerald-200 flex items-center gap-2 shrink-0">
            <Check className="w-3.5 h-3.5" />
            {actionMsg}
          </div>
        )}
        {error && (
          <div className="px-5 py-2 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-800 text-xs font-medium text-red-700 dark:text-red-300 flex items-center justify-between shrink-0">
            <span>{error}</span>
            <button type="button" onClick={() => setError('')} className="text-red-500 font-bold">✕</button>
          </div>
        )}

        {/* MAIN BODY */}
        <div className="flex-1 overflow-y-auto qulas-scrollbar">
          {tab === 'browse' && (
            <div className="p-5 sm:p-6 space-y-6">
              {/* Hero Banner */}
              <div className="relative rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 h-44 sm:h-52 flex items-end">
                <img
                  src="/src/assets/images/marketplace_hero_nodes_1798101090638.jpg"
                  alt="Abstract connected AQULAS flow nodes"
                  referrerPolicy="no-referrer"
                  className="absolute inset-0 w-full h-full object-cover opacity-80"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-transparent" />
                <div className="relative p-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4 w-full">
                  <div className="max-w-xl">
                    <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
                      Ekosistem Komponen & Otomasi Flow
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-300 mt-1 leading-relaxed">
                      Temukan, pelajari melalui panduan suara TTS resmi, atau publikasikan komponen, bundle, dan flow siap pakai — gratis maupun berbayar.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!user) onRequireAuth();
                      else setTab('publish');
                    }}
                    className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Publikasikan Karya
                  </button>
                </div>
              </div>

              {/* Filter Toolbar */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Cari flow, komponen, atau kreator..."
                    className="w-full pl-10 pr-4 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 focus:outline-none focus:border-sky-500"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800 overflow-x-auto max-w-full">
                    {(['all', 'component', 'bundle', 'flow', 'flow_bundle', 'theme', 'plugin'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTypeFilter(t)}
                        className={`px-2.5 py-1 text-[11px] font-semibold rounded-md whitespace-nowrap transition-colors ${
                          typeFilter === t
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {t === 'all' ? 'Semua' : TYPE_META[t].label}
                      </button>
                    ))}
                  </div>
                  <select
                    value={priceFilter}
                    onChange={(e) => setPriceFilter(e.target.value as any)}
                    className="text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-1.5"
                  >
                    <option value="all">Semua Harga</option>
                    <option value="free">Gratis</option>
                    <option value="paid">Berbayar</option>
                  </select>
                  <button
                    type="button"
                    onClick={loadData}
                    title="Muat ulang"
                    className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {/* Grid */}
              {loading ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <div
                      key={n}
                      className="h-44 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse p-5"
                    />
                  ))}
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="py-20 text-center border border-dashed border-slate-300 dark:border-slate-800 rounded-2xl bg-white/60 dark:bg-slate-900/40">
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    Belum ada karya yang cocok
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
                    Jadilah kreator pertama yang membagikan komponen atau flow Anda ke komunitas.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      if (!user) onRequireAuth();
                      else setTab('publish');
                    }}
                    className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold"
                  >
                    Unggah Karya Pertama
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredItems.map((item) => {
                    const meta = TYPE_META[item.itemType];
                    const owned = item.ownerId === user?.uid || acquiredIdSet.has(item.id);
                    return (
                      <article
                        key={item.id}
                        className="group rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4 hover:border-sky-500/60 transition-colors"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-10 h-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-center shrink-0 text-slate-700 dark:text-slate-200">
                                {item.previewIcon ? (
                                  <span
                                    className="w-6 h-6 inline-flex items-center justify-center"
                                    dangerouslySetInnerHTML={{ __html: item.previewIcon }}
                                  />
                                ) : (
                                  meta.icon
                                )}
                              </div>
                              <div className="min-w-0">
                                <h3 className="text-sm font-bold truncate">{item.title}</h3>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5 truncate">
                                  <span>{meta.label}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>{item.category}</span>
                                  {item.hasTour && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400 font-medium">
                                        <Volume2 className="w-3 h-3" /> Tour
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                            <span
                              className={`text-xs font-bold tabular-nums whitespace-nowrap shrink-0 ${
                                item.pricingType === 'free'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-900 dark:text-white'
                              }`}
                            >
                              {formatPrice(item)}
                            </span>
                          </div>

                          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-2 min-h-[2.4rem]">
                            {item.description || 'Tidak ada deskripsi tambahan.'}
                          </p>
                          {item.itemType === 'theme' && item.payload?.theme && (
                            <div className="flex items-center gap-1.5 pt-1">
                              {[
                                item.payload.theme.light?.['--qs-bg'],
                                item.payload.theme.light?.['--qs-surface'],
                                item.payload.theme.dark?.['--qs-bg'],
                                item.payload.theme.dark?.['--qs-surface'],
                                item.payload.theme.dark?.['--qs-accent'] || item.payload.theme.light?.['--qs-accent'],
                              ]
                                .filter(Boolean)
                                .map((sw, idx) => (
                                  <span
                                    key={idx}
                                    className="w-6 h-4 rounded border border-slate-300/70 dark:border-slate-700"
                                    style={{ background: sw }}
                                    title={sw}
                                  />
                                ))}
                            </div>
                          )}
                        </div>

                        <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="truncate">Oleh {item.authorName}</span>
                            <div className="flex items-center gap-3 tabular-nums shrink-0">
                              <span className="inline-flex items-center gap-1">
                                <Download className="w-3 h-3" /> {item.downloads}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleLike(item)}
                                className={`inline-flex items-center gap-1 hover:text-rose-500 transition-colors ${
                                  likedIds[item.id] ? 'text-rose-500 font-semibold' : ''
                                }`}
                              >
                                <Heart className="w-3 h-3" /> {item.likes}
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedItem(item)}
                              className="flex-1 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                            >
                              Detail
                            </button>
                            {item.hasTour && (
                              <button
                                type="button"
                                onClick={() => {
                                  onPlayTour(item);
                                  onClose();
                                }}
                                title="Putar Panduan TTS"
                                className="py-2 px-3 text-xs font-semibold rounded-lg border border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-950/30 transition-colors"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleInstall(item)}
                              className="flex-1 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white transition-colors"
                            >
                              {owned ? 'Pasang Lagi' : item.pricingType === 'free' ? 'Pasang' : 'Beli & Pasang'}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'publish' && (
            <div className="p-6 max-w-3xl mx-auto">
              <div className="mb-6">
                <h2 className="text-lg font-bold tracking-tight">Unggah ke Marketplace</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Pilih jenis paket dari editor AQULAS Anda saat ini, atur harga gratis atau berbayar, lalu bagikan ke komunitas.
                </p>
              </div>

              <form onSubmit={handlePublish} className="space-y-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
                {/* Item Type Selection */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">
                    Jenis Unggahan
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {(
                      [
                        ['component', 'Component', '1 komponen'],
                        ['bundle', 'Comp Bundle', 'Banyak komponen'],
                        ['flow', 'Flow Saja', 'Tab aktif'],
                        ['flow_bundle', 'Flow + Comp', 'Lengkap siap jalan'],
                        ['theme', 'Theme', 'Palet warna UI'],
                        ['plugin', 'Plugin', 'Ekstensi Library'],
                      ] as const
                    ).map(([key, label, sub]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setPubType(key);
                          if (key === 'theme') setPubCategory('Themes');
                          else if (key === 'plugin') setPubCategory('Plugins');
                        }}
                        className={`p-3 rounded-xl border text-left transition-colors ${
                          pubType === key
                            ? 'border-sky-600 bg-sky-50/70 dark:bg-sky-950/30'
                            : 'border-slate-200 dark:border-slate-700 hover:border-slate-300 dark:hover:border-slate-600'
                        }`}
                      >
                        <div className="text-xs font-bold">{label}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{sub}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Source selector */}
                {snapshot && pubType === 'component' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                      Pilih Komponen dari Editor
                    </label>
                    <select
                      value={selectedCompId}
                      onChange={(e) => {
                        setSelectedCompId(e.target.value);
                        const found = snapshot.components.find((c) => c.id === e.target.value);
                        if (found && !pubTitle) setPubTitle(found.name);
                      }}
                      className="w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                    >
                      {snapshot.components.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.group || 'General'}) — {c.ports.length} port{c.tour?.steps?.length ? ' · Ada Tour TTS' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {snapshot && pubType === 'bundle' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                      Pilih Komponen untuk Bundle ({selectedBundleIds.length} dipilih)
                    </label>
                    <div className="max-h-48 overflow-y-auto qulas-scrollbar border border-slate-200 dark:border-slate-700 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
                      {snapshot.components.map((c) => (
                        <label
                          key={c.id}
                          className="flex items-center gap-3 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedBundleIds.includes(c.id)}
                            onChange={() => toggleBundleSelection(c.id)}
                            className="accent-sky-600"
                          />
                          <span className="font-semibold flex-1 truncate">{c.name}</span>
                          <span className="text-slate-400 tabular-nums">{c.ports.length} port</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {snapshot && (pubType === 'flow' || pubType === 'flow_bundle') && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-4 py-3 text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      Tab Aktif: {snapshot.flowBundle.title}
                    </span>
                    <span className="tabular-nums">{snapshot.flowBundle.nodeCount} node</span>
                    {pubType === 'flow_bundle' && (
                      <span className="tabular-nums">{snapshot.flowBundle.componentCount} komponen dibundel</span>
                    )}
                    {snapshot.flowBundle.hasTour && (
                      <span className="text-sky-600 dark:text-sky-400 font-semibold">Termasuk Tour TTS</span>
                    )}
                  </div>
                )}

                {snapshot && pubType === 'theme' && (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Pilih Tema untuk Dibagikan / Dijual
                    </label>
                    <select
                      value={selectedThemeId}
                      onChange={(e) => {
                        setSelectedThemeId(e.target.value);
                        const found = (snapshot.themes || []).find((t) => t.id === e.target.value);
                        if (found && !pubTitle) setPubTitle(found.name);
                      }}
                      className="w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                    >
                      {(snapshot.themes || []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} {t.description ? `— ${t.description}` : ''}
                        </option>
                      ))}
                    </select>
                    {(() => {
                      const t = (snapshot.themes || []).find((x) => x.id === selectedThemeId);
                      if (!t) return null;
                      return (
                        <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 text-xs">
                          <span className="font-semibold">Light:</span>
                          {['--qs-bg', '--qs-surface', '--qs-accent'].map((k) => (
                            <span key={`l-${k}`} className="inline-flex items-center gap-1">
                              <span className="w-4 h-4 rounded border border-slate-300" style={{ background: t.light?.[k] }} />
                            </span>
                          ))}
                          <span className="font-semibold ml-2">Dark:</span>
                          {['--qs-bg', '--qs-surface', '--qs-accent'].map((k) => (
                            <span key={`d-${k}`} className="inline-flex items-center gap-1">
                              <span className="w-4 h-4 rounded border border-slate-600" style={{ background: t.dark?.[k] }} />
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {snapshot && pubType === 'plugin' && (
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                      Pilih Plugin dari Library Manager
                    </label>
                    <select
                      value={selectedPluginId}
                      onChange={(e) => {
                        setSelectedPluginId(e.target.value);
                        const found = (snapshot.plugins || []).find((p) => p.id === e.target.value);
                        if (found && !pubTitle) setPubTitle(found.name);
                      }}
                      className="w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                    >
                      {(snapshot.plugins || []).length === 0 ? (
                        <option value="">Belum ada plugin di Library Manager</option>
                      ) : (
                        (snapshot.plugins || []).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.type})
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <label className="block">
                    <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Judul Listing</span>
                    <input
                      type="text"
                      required
                      maxLength={100}
                      value={pubTitle}
                      onChange={(e) => setPubTitle(e.target.value)}
                      placeholder="Contoh: Smart Timer Otomatis"
                      className="mt-1 w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Kategori</span>
                    <select
                      value={pubCategory}
                      onChange={(e) => setPubCategory(e.target.value)}
                      className="mt-1 w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="block">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Deskripsi</span>
                  <textarea
                    rows={3}
                    maxLength={1000}
                    value={pubDesc}
                    onChange={(e) => setPubDesc(e.target.value)}
                    placeholder="Jelaskan fungsi, cara pemasangan, dan contoh kasus penggunaan..."
                    className="mt-1 w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 resize-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">Tag (pisahkan koma)</span>
                  <input
                    type="text"
                    value={pubTags}
                    onChange={(e) => setPubTags(e.target.value)}
                    placeholder="timer, logika, notifikasi"
                    className="mt-1 w-full text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                  />
                </label>

                {/* Pricing */}
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPubPricing('free')}
                      className={`px-4 py-2 text-xs font-semibold rounded-lg border transition-colors ${
                        pubPricing === 'free'
                          ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Bagikan Gratis
                    </button>
                    <button
                      type="button"
                      onClick={() => setPubPricing('paid')}
                      className={`px-4 py-2 text-xs font-semibold rounded-lg border transition-colors ${
                        pubPricing === 'paid'
                          ? 'border-sky-600 bg-sky-50 dark:bg-sky-950/30 text-sky-700 dark:text-sky-300'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Jual Berbayar
                    </button>
                  </div>

                  {pubPricing === 'paid' && (
                    <div className="flex items-center gap-3 max-w-sm">
                      <select
                        value={pubCurrency}
                        onChange={(e) => setPubCurrency(e.target.value as Currency)}
                        className="text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                      >
                        <option value="IDR">IDR (Rp)</option>
                        <option value="USD">USD ($)</option>
                      </select>
                      <input
                        type="number"
                        min={1}
                        step={pubCurrency === 'USD' ? '0.5' : '1000'}
                        value={pubPrice}
                        onChange={(e) => setPubPrice(e.target.value)}
                        className="flex-1 text-sm font-mono tabular-nums rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2"
                      />
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setTab('browse')}
                    className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={publishing}
                    className="px-5 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white disabled:opacity-50"
                  >
                    {publishing ? 'Mengunggah...' : 'Publikasikan Sekarang'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {tab === 'library' && (
            <div className="p-6 space-y-8">
              <section className="space-y-3">
                <h2 className="text-base font-bold tracking-tight">Karya yang Saya Publikasikan ({myItems.length})</h2>
                {myItems.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Anda belum mengunggah karya ke Marketplace.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900">
                    {myItems.map((it) => (
                      <div key={it.id} className="p-4 flex items-center justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-sm font-bold truncate">{it.title}</div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                            {TYPE_META[it.itemType].label} · {formatPrice(it)} · {it.downloads} unduhan · {it.likes} suka
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleInstall(it)}
                            className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            Pasang
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteMine(it.id)}
                            className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30"
                            title="Hapus listing"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="space-y-3">
                <h2 className="text-base font-bold tracking-tight">Riwayat Klaim & Pembelian ({acquisitions.length})</h2>
                {acquisitions.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Item yang Anda klaim atau beli akan tersimpan di sini.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900">
                    {acquisitions.map((acq) => (
                      <div key={acq.itemId} className="p-4 flex items-center justify-between gap-4 text-xs">
                        <div>
                          <div className="font-semibold text-sm">{acq.title}</div>
                          <div className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {TYPE_META[acq.itemType]?.label || acq.itemType} ·{' '}
                            {acq.pricingType === 'free'
                              ? 'Gratis'
                              : acq.currency === 'USD'
                              ? `$${acq.pricePaid.toFixed(2)}`
                              : `Rp ${acq.pricePaid.toLocaleString('id-ID')}`}
                          </div>
                        </div>
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Dimiliki</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>

      {/* Item Detail Sub-modal */}
      {selectedItem && (
        <div
          className="fixed inset-0 z-[12000] bg-slate-950/60 flex items-center justify-center p-4"
          onClick={() => setSelectedItem(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4 text-slate-900 dark:text-slate-100"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {TYPE_META[selectedItem.itemType].label} · {selectedItem.category} · Oleh {selectedItem.authorName}
                </div>
                <h3 className="text-lg font-bold mt-0.5">{selectedItem.title}</h3>
              </div>
              <button type="button" onClick={() => setSelectedItem(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {selectedItem.description || 'Tidak ada deskripsi.'}
            </p>

            <div className="grid grid-cols-3 gap-3 py-3 border-y border-slate-200 dark:border-slate-800 text-xs tabular-nums">
              <div>
                <div className="text-slate-400">Harga</div>
                <div className="font-bold mt-0.5">{formatPrice(selectedItem)}</div>
              </div>
              <div>
                <div className="text-slate-400">Isi Paket</div>
                <div className="font-bold mt-0.5">
                  {selectedItem.itemType === 'theme'
                    ? 'Palet Light & Dark'
                    : selectedItem.itemType === 'plugin'
                    ? `Plugin (${selectedItem.payload?.plugin?.type || 'init'})`
                    : `${selectedItem.nodeCount > 0 ? `${selectedItem.nodeCount} node ` : ''}${selectedItem.componentCount > 0 ? `${selectedItem.componentCount} comp` : ''}`}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Panduan TTS</div>
                <div className="font-bold mt-0.5">{selectedItem.hasTour ? 'Tersedia' : 'Belum ada'}</div>
              </div>
            </div>

            {selectedItem.itemType === 'theme' && selectedItem.payload?.theme && (
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-2 text-xs">
                <div className="font-semibold">Pratinjau Palet Warna</div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-[11px] text-slate-400 mb-1">Mode Terang</div>
                    <div className="flex gap-1.5">
                      {['--qs-bg', '--qs-surface', '--qs-surface-2', '--qs-accent'].map((k) => (
                        <span key={k} className="w-7 h-6 rounded border border-slate-300" style={{ background: selectedItem.payload.theme?.light?.[k] }} title={`${k}: ${selectedItem.payload.theme?.light?.[k]}`} />
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-400 mb-1">Mode Gelap</div>
                    <div className="flex gap-1.5">
                      {['--qs-bg', '--qs-surface', '--qs-surface-2', '--qs-accent'].map((k) => (
                        <span key={k} className="w-7 h-6 rounded border border-slate-700" style={{ background: selectedItem.payload.theme?.dark?.[k] }} title={`${k}: ${selectedItem.payload.theme?.dark?.[k]}`} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {selectedItem.itemType === 'plugin' && selectedItem.payload?.plugin && (
              <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 space-y-1.5 text-xs">
                <div className="font-semibold">Cuplikan Kode Plugin ({selectedItem.payload.plugin.type})</div>
                <pre className="text-[11px] font-mono overflow-x-auto max-h-32 text-slate-700 dark:text-slate-300 whitespace-pre-wrap">{selectedItem.payload.plugin.code?.slice(0, 600)}</pre>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              {selectedItem.hasTour && (
                <button
                  type="button"
                  onClick={() => {
                    onPlayTour(selectedItem);
                    setSelectedItem(null);
                    onClose();
                  }}
                  className="px-4 py-2 text-xs font-semibold rounded-lg border border-sky-500/40 text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/30 flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  Putar Guide TTS
                </button>
              )}
              <button
                type="button"
                onClick={() => handleInstall(selectedItem)}
                className="px-5 py-2 text-xs font-semibold rounded-lg bg-sky-600 hover:bg-sky-700 text-white"
              >
                {selectedItem.pricingType === 'free' ? 'Pasang Gratis' : 'Beli & Pasang'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
