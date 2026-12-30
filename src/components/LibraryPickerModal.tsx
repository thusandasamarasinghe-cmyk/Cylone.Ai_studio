import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Search,
  Check,
  Image as ImageIcon,
  FileText,
  FileType,
  Loader2,
  FolderOpen,
} from 'lucide-react';
import { fetchLibraryContentBlobApi } from '../services/api';
import { getLocalLibraryBlob } from '../services/libraryStore';
import type { LibraryItem, UILanguage } from '../types/cylone';
import { LOCALES } from '../data/locales';

interface LibraryPickerModalProps {
  open: boolean;
  uiLanguage: UILanguage;
  items: LibraryItem[];
  maxSelect: number;
  onClose: () => void;
  onAttachSelected: (selected: LibraryItem[]) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function PickerThumb({ item }: { item: LibraryItem }) {
  const [url, setUrl] = useState<string | null>(item.previewUrl ?? null);

  useEffect(() => {
    if (item.kind !== 'image' || item.previewUrl) return;
    let revoked = false;
    let objUrl: string | null = null;
    void (async () => {
      try {
        const blob =
          item.storage === 'server'
            ? await fetchLibraryContentBlobApi(item.id, false)
            : await getLocalLibraryBlob(item.id);
        if (!blob || revoked) return;
        objUrl = URL.createObjectURL(blob);
        setUrl(objUrl);
      } catch {
        // ignore preview failure
      }
    })();
    return () => {
      revoked = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [item.id, item.kind, item.previewUrl, item.storage]);

  if (item.kind === 'image' && url) {
    return <img src={url} alt={item.name} className="h-11 w-11 rounded-lg object-cover shrink-0" />;
  }
  return (
    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-slate-700/70 bg-[#0b1830]">
      {item.kind === 'pdf' ? (
        <FileType className="h-5 w-5 text-rose-300" />
      ) : item.kind === 'image' ? (
        <ImageIcon className="h-5 w-5 text-cyan-300" />
      ) : (
        <FileText className="h-5 w-5 text-cyan-300" />
      )}
    </div>
  );
}

export function LibraryPickerModal({
  open,
  uiLanguage,
  items,
  maxSelect,
  onClose,
  onAttachSelected,
}: LibraryPickerModalProps) {
  const t = LOCALES[uiLanguage].library;
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [attaching, setAttaching] = useState(false);

  useEffect(() => {
    if (open) {
      setSearch('');
      setSelectedIds([]);
      setAttaching(false);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((i) =>
        q ? i.name.toLowerCase().includes(q) || (i.prompt?.toLowerCase().includes(q) ?? false) : true
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [items, search]);

  if (!open) return null;

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= maxSelect) return prev;
      return [...prev, id];
    });
  };

  const handleConfirm = async () => {
    const picked = items.filter((i) => selectedIds.includes(i.id));
    if (picked.length === 0) return;
    setAttaching(true);
    try {
      await onAttachSelected(picked);
      onClose();
    } finally {
      setAttaching(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={t.pickerTitle}
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-700/70 bg-[#071022] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-50">{t.pickerTitle}</h2>
            <p className="mt-0.5 text-xs text-slate-400">{t.pickerSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/8 hover:text-white cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="border-b border-slate-800/80 px-5 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-xl border border-slate-800 bg-[#040a16] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
            />
          </div>
        </div>

        <div className="cylone-scroll flex-1 overflow-y-auto p-3">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-slate-500">
              <FolderOpen className="h-8 w-8 opacity-60" />
              <p className="text-xs">{items.length === 0 ? t.emptyTitle : t.noFilesMatch}</p>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {filtered.map((item) => {
                const selected = selectedIds.includes(item.id);
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => toggle(item.id)}
                      className={`flex w-full items-center gap-3 rounded-xl border p-2.5 text-left transition-colors cursor-pointer ${
                        selected
                          ? 'border-cyan-400/45 bg-blue-600/20'
                          : 'border-transparent bg-[#0a152a]/50 hover:border-slate-700 hover:bg-[#0c1a33]'
                      }`}
                    >
                      <PickerThumb item={item} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-slate-100">{item.name}</p>
                        <p className="font-mono-code text-[11px] text-slate-500">
                          {item.kind.toUpperCase()} · {formatBytes(item.size)} ·{' '}
                          {item.source === 'generated' ? 'Generated' : 'Uploaded'}
                        </p>
                      </div>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors ${
                          selected
                            ? 'border-cyan-400 bg-cyan-500 text-[#040812]'
                            : 'border-slate-600 bg-transparent'
                        }`}
                      >
                        {selected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-slate-800 px-5 py-3.5">
          <span className="font-mono-code text-[11px] text-slate-400">
            {selectedIds.length} / {maxSelect}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-white/8 cursor-pointer"
            >
              {LOCALES[uiLanguage].cancel}
            </button>
            <button
              type="button"
              disabled={selectedIds.length === 0 || attaching}
              onClick={() => void handleConfirm()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2 text-xs font-semibold text-white hover:from-blue-500 hover:to-cyan-400 disabled:opacity-45 cursor-pointer"
            >
              {attaching && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t.attachSelected}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
