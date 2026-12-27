import { Download, Share, X } from 'lucide-react';
import type { PWAInstallState } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  pwa: PWAInstallState;
  dismissed: boolean;
  onDismiss: () => void;
  onOpenIOSGuide: () => void;
}

export function PWAInstallBanner({
  pwa,
  dismissed,
  onDismiss,
  onOpenIOSGuide,
}: PWAInstallButtonProps) {
  if (pwa.isStandalone || dismissed || (!pwa.canInstall && !pwa.isIOS)) {
    return null;
  }

  const handleClick = async () => {
    const res = await pwa.install();
    if (res === 'ios') {
      onOpenIOSGuide();
    }
  };

  return (
    <div className="fixed left-3 top-[58px] md:left-auto md:right-4 md:top-auto md:bottom-4 z-40 flex items-center gap-2 rounded-full bg-slate-900/95 text-white px-3.5 py-2 shadow-xl border border-slate-700/80 backdrop-blur-md">
      <button
        type="button"
        onClick={handleClick}
        className="flex items-center gap-2 text-xs font-semibold tracking-tight hover:text-sky-300 transition-colors cursor-pointer"
      >
        {pwa.isIOS ? (
          <Share className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        ) : (
          <Download className="w-3.5 h-3.5 text-sky-400 shrink-0" />
        )}
        <span>{pwa.isIOS ? 'Tambah Shortcut AQULAS' : 'Install Aplikasi AQULAS'}</span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Tutup banner install"
        className="p-0.5 rounded-full text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export function PWAInstallGuideModal({
  open,
  isIOS,
  onClose,
}: {
  open: boolean;
  isIOS: boolean;
  onClose: () => void;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-slate-950/60 backdrop-blur-xs p-0 md:p-4"
      onClick={onClose}
    >
      <div
        className="w-full md:max-w-sm rounded-t-2xl md:rounded-2xl bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-800 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-bold">Install AQULAS di HP</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isIOS ? (
          <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300 list-decimal list-inside">
            <li>
              Ketuk ikon <strong className="text-slate-900 dark:text-white">Share</strong> (kotak dengan panah ke atas) di toolbar Safari.
            </li>
            <li>
              Gulir ke bawah lalu pilih <strong className="text-slate-900 dark:text-white">Add to Home Screen</strong> (Tambah ke Layar Utama).
            </li>
            <li>
              Ketuk <strong className="text-slate-900 dark:text-white">Add</strong> untuk membuat shortcut aplikasi AQULAS.
            </li>
          </ol>
        ) : (
          <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300 list-decimal list-inside">
            <li>
              Buka menu browser (<strong className="text-slate-900 dark:text-white">⋮</strong> di pojok kanan atas Chrome/Edge).
            </li>
            <li>
              Pilih <strong className="text-slate-900 dark:text-white">Install app</strong> atau <strong className="text-slate-900 dark:text-white">Add to Home screen</strong>.
            </li>
            <li>
              AQULAS akan tampil seperti aplikasi penuh langsung dari layar utama HP Anda.
            </li>
          </ol>
        )}

        <button
          type="button"
          onClick={onClose}
          className="mt-5 w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          Mengerti
        </button>
      </div>
    </div>
  );
}
