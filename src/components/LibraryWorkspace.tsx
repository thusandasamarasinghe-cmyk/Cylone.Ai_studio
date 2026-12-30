import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  FolderOpen,
  Search,
  Upload,
  Download,
  Trash2,
  Maximize2,
  X,
  FileText,
  FileType,
  Image as ImageIcon,
  MessageSquarePlus,
  Loader2,
  AlertCircle,
  Clock,
  HardDrive,
} from 'lucide-react';
import {
  fetchLibraryContentBlobApi,
  deleteLibraryItemApi,
} from '../services/api';
import {
  deleteLocalLibraryItem,
  getLocalLibraryBlob,
} from '../services/libraryStore';
import type {
  AuthUser,
  LibraryCategory,
  LibraryItem,
  LibrarySortBy,
  UILanguage,
} from '../types/cylone';
import { LOCALES } from '../data/locales';

interface LibraryWorkspaceProps {
  uiLanguage: UILanguage;
  user: AuthUser | null;
  items: LibraryItem[];
  loading: boolean;
  onUploadFiles: (files: File[]) => Promise<void>;
  onItemDeleted: (id: string) => void;
  onUseInChat: (item: LibraryItem) => Promise<void>;
  onOpenAuth: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function LibraryThumbnail({
  item,
  onLoadedUrl,
}: {
  item: LibraryItem;
  onLoadedUrl?: (id: string, url: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(item.previewUrl ?? null);

  useEffect(() => {
    if (item.kind !== 'image') return;
    if (item.previewUrl) {
      setUrl(item.previewUrl);
      return;
    }
    let revoked = false;
    let objectUrl: string | null = null;
    const load = async () => {
      try {
        const blob =
          item.storage === 'server'
            ? await fetchLibraryContentBlobApi(item.id, false)
            : await getLocalLibraryBlob(item.id);
        if (!blob || revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
        onLoadedUrl?.(item.id, objectUrl);
      } catch {
        // ignore thumbnail fetch error
      }
    };
    void load();
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.id, item.kind, item.previewUrl, item.storage, onLoadedUrl]);

  if (item.kind === 'image') {
    return url ? (
      <img
        src={url}
        alt={item.prompt || item.name}
        className="h-44 w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
    ) : (
      <div className="flex h-44 w-full items-center justify-center bg-[#060f20] text-slate-500">
        <ImageIcon className="h-7 w-7 opacity-60" />
      </div>
    );
  }

  return (
    <div className="flex h-44 w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#071329] to-[#040914] px-4 text-center">
      <div
        className={`flex h-12 w-12 items-center justify-center rounded-2xl border ${
          item.kind === 'pdf'
            ? 'border-rose-400/25 bg-rose-500/10 text-rose-300'
            : 'border-cyan-400/25 bg-cyan-500/10 text-cyan-300'
        }`}
      >
        {item.kind === 'pdf' ? <FileType className="h-6 w-6" /> : <FileText className="h-6 w-6" />}
      </div>
      <span className="font-mono-code text-xs uppercase tracking-wider text-slate-400">
        {item.kind}
      </span>
      {item.extractedText && (
        <p className="line-clamp-2 max-w-[200px] text-[11px] leading-relaxed text-slate-500">
          {item.extractedText.slice(0, 120)}
        </p>
      )}
    </div>
  );
}

export function LibraryWorkspace({
  uiLanguage,
  user,
  items,
  loading,
  onUploadFiles,
  onItemDeleted,
  onUseInChat,
  onOpenAuth,
}: LibraryWorkspaceProps) {
  const t = LOCALES[uiLanguage].library;
  const [category, setCategory] = useState<LibraryCategory>('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'pdf' | 'docx' | 'txt'>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<LibrarySortBy>('newest');

  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<LibraryItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load full image/PDF preview URL when lightbox opens
  useEffect(() => {
    if (!previewItem || previewItem.kind !== 'image') {
      setPreviewUrl(null);
      return;
    }
    if (previewItem.previewUrl) {
      setPreviewUrl(previewItem.previewUrl);
      return;
    }
    let cancelled = false;
    let objUrl: string | null = null;
    void (async () => {
      try {
        const blob =
          previewItem.storage === 'server'
            ? await fetchLibraryContentBlobApi(previewItem.id, false)
            : await getLocalLibraryBlob(previewItem.id);
        if (!blob || cancelled) return;
        objUrl = URL.createObjectURL(blob);
        setPreviewUrl(objUrl);
      } catch {
        setPreviewUrl(null);
      }
    })();
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [previewItem]);

  const counts = useMemo(() => {
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return {
      all: items.length,
      generated_images: items.filter((i) => i.kind === 'image' && i.source === 'generated').length,
      uploaded_images: items.filter((i) => i.kind === 'image' && i.source === 'uploaded').length,
      documents: items.filter((i) => i.kind === 'pdf' || i.kind === 'docx' || i.kind === 'txt')
        .length,
      recent: items.filter((i) => i.createdAt >= weekAgo).length,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const q = search.trim().toLowerCase();

    let list = items.slice();
    if (category === 'generated_images') {
      list = list.filter((i) => i.kind === 'image' && i.source === 'generated');
    } else if (category === 'uploaded_images') {
      list = list.filter((i) => i.kind === 'image' && i.source === 'uploaded');
    } else if (category === 'documents') {
      list = list.filter((i) => i.kind === 'pdf' || i.kind === 'docx' || i.kind === 'txt');
    } else if (category === 'recent') {
      list = list.filter((i) => i.createdAt >= weekAgo);
    }

    if (kindFilter !== 'all') {
      list = list.filter((i) => i.kind === kindFilter);
    }

    if (q) {
      list = list.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          (i.prompt ? i.prompt.toLowerCase().includes(q) : false)
      );
    }

    if (sortBy === 'oldest') list.sort((a, b) => a.createdAt - b.createdAt);
    else if (sortBy === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
    else if (sortBy === 'size') list.sort((a, b) => b.size - a.size);
    else list.sort((a, b) => b.createdAt - a.createdAt);

    return list;
  }, [items, category, kindFilter, search, sortBy]);

  const handleUploadChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setError(null);
    setUploading(true);
    try {
      await onUploadFiles(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (item: LibraryItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      const blob =
        item.storage === 'server'
          ? await fetchLibraryContentBlobApi(item.id, true)
          : await getLocalLibraryBlob(item.id);
      if (!blob) throw new Error('File data is unavailable.');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: LibraryItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      if (item.storage === 'server') {
        await deleteLibraryItemApi(item.id);
      } else {
        await deleteLocalLibraryItem(item.id);
      }
      if (previewItem?.id === item.id) setPreviewItem(null);
      onItemDeleted(item.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete file.');
    } finally {
      setBusyId(null);
    }
  };

  const handleUseInChat = async (item: LibraryItem) => {
    setBusyId(item.id);
    setError(null);
    try {
      await onUseInChat(item);
      setPreviewItem(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not attach file to chat.');
    } finally {
      setBusyId(null);
    }
  };

  const categories: Array<{ id: LibraryCategory; label: string; count: number }> = [
    { id: 'all', label: t.categories.all, count: counts.all },
    { id: 'generated_images', label: t.categories.generated_images, count: counts.generated_images },
    { id: 'uploaded_images', label: t.categories.uploaded_images, count: counts.uploaded_images },
    { id: 'documents', label: t.categories.documents, count: counts.documents },
    { id: 'recent', label: t.categories.recent, count: counts.recent },
  ];

  return (
    <div className="cylone-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto w-full max-w-6xl space-y-6">
        {/* Header */}
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
                {t.title}
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/25 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-medium text-cyan-200">
                <HardDrive className="h-3 w-3" />
                <span>{user ? t.syncedBadge : t.localBadge}</span>
              </span>
            </div>
            <p className="max-w-2xl text-sm text-slate-400">{t.subtitle}</p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,.pdf,.txt,.docx,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={handleUploadChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-2.5 text-sm font-semibold text-white transition-all hover:from-blue-500 hover:to-cyan-400 disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              <span>{uploading ? t.uploading : t.uploadFile}</span>
            </button>
          </div>
        </header>

        {/* Sign-in sync notice for guests */}
        {!user && (
          <div className="flex flex-col gap-3 rounded-xl border border-blue-500/25 bg-blue-500/8 px-4 py-3 text-xs text-slate-200 sm:flex-row sm:items-center sm:justify-between">
            <span>{t.signInNotice}</span>
            <button
              type="button"
              onClick={onOpenAuth}
              className="shrink-0 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 font-medium text-cyan-200 transition-colors hover:bg-cyan-500/25 cursor-pointer"
            >
              {LOCALES[uiLanguage].signIn}
            </button>
          </div>
        )}

        {/* Categories */}
        <div className="flex flex-wrap gap-1.5 border-b border-slate-800/80 pb-3">
          {categories.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'border border-cyan-400/35 bg-blue-600/25 text-cyan-100'
                    : 'border border-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                <span>{cat.label}</span>
                <span className="font-mono-code text-[11px] opacity-70">{cat.count}</span>
              </button>
            );
          })}
        </div>

        {/* Search, Type Filter & Sort */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.searchPlaceholder}
              className="w-full rounded-xl border border-slate-800/90 bg-[#060f20] py-2.5 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={kindFilter}
              onChange={(e) =>
                setKindFilter(e.target.value as 'all' | 'image' | 'pdf' | 'docx' | 'txt')
              }
              aria-label="Filter by file type"
              className="rounded-xl border border-slate-800/90 bg-[#060f20] px-3 py-2 text-xs text-slate-200 focus:border-cyan-400/50 focus:outline-none cursor-pointer"
            >
              <option value="all">{t.allTypes}</option>
              <option value="image">Images (JPG/PNG/WEBP)</option>
              <option value="pdf">PDF</option>
              <option value="docx">DOCX</option>
              <option value="txt">TXT</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as LibrarySortBy)}
              aria-label="Sort files"
              className="rounded-xl border border-slate-800/90 bg-[#060f20] px-3 py-2 text-xs text-slate-200 focus:border-cyan-400/50 focus:outline-none cursor-pointer"
            >
              <option value="newest">{t.sortNewest}</option>
              <option value="oldest">{t.sortOldest}</option>
              <option value="name">{t.sortName}</option>
              <option value="size">{t.sortSize}</option>
            </select>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
          >
            <span className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>{error}</span>
            </span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-amber-300 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Content Grid */}
        {loading ? (
          <div className="flex flex-col items-center justify-center gap-3 py-20 text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin text-cyan-400" />
            <span className="text-xs">Loading library...</span>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-[#060d1c]/60 px-6 py-16 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-700/60 bg-[#0b162b] text-cyan-300">
              <FolderOpen className="h-6 w-6" />
            </div>
            <p className="font-display text-base font-medium text-slate-200">
              {items.length === 0 ? t.emptyTitle : t.noFilesMatch}
            </p>
            <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
              {t.emptySubtitle}
            </p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredItems.map((item) => (
              <article
                key={item.id}
                className="group flex flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-[#071020] transition-colors hover:border-cyan-400/30"
              >
                <button
                  type="button"
                  onClick={() => setPreviewItem(item)}
                  className="relative overflow-hidden text-left cursor-pointer"
                >
                  <LibraryThumbnail item={item} />
                  <span className="absolute right-2.5 top-2.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#040812]/75 text-slate-200 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                    <Maximize2 className="h-3.5 w-3.5" />
                  </span>
                </button>

                <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                  <div className="space-y-1 min-w-0">
                    <p className="truncate text-xs font-medium text-slate-100" title={item.name}>
                      {item.name}
                    </p>
                    {item.prompt && (
                      <p className="line-clamp-2 text-[11px] leading-relaxed text-slate-400">
                        {item.prompt}
                      </p>
                    )}
                    <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
                      <Clock className="h-3 w-3 shrink-0" />
                      <span className="truncate">{formatDate(item.createdAt)}</span>
                    </p>
                  </div>

                  <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-500">
                    <span className="font-mono-code">
                      {item.kind.toUpperCase()} · {formatBytes(item.size)}
                    </span>

                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleUseInChat(item)}
                        title={t.useInChat}
                        aria-label={t.useInChat}
                        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/8 hover:text-cyan-300 disabled:opacity-40 cursor-pointer"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleDownload(item)}
                        title={t.download}
                        aria-label={t.download}
                        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/8 hover:text-cyan-300 disabled:opacity-40 cursor-pointer"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id}
                        onClick={() => void handleDelete(item)}
                        title={t.delete}
                        aria-label={t.delete}
                        className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {/* File Preview / Lightbox Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="relative flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700/70 bg-[#071020] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div className="min-w-0 pr-4">
                <p className="truncate text-sm font-medium text-slate-100">{previewItem.name}</p>
                <p className="font-mono-code text-[11px] text-slate-400">
                  {previewItem.kind.toUpperCase()} · {formatBytes(previewItem.size)} ·{' '}
                  {previewItem.source === 'generated' ? 'Generated' : 'Uploaded'} ·{' '}
                  {formatDate(previewItem.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/8 hover:text-white cursor-pointer"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            <div className="cylone-scroll flex-1 overflow-y-auto bg-[#040812] p-5">
              {previewItem.kind === 'image' ? (
                <div className="flex items-center justify-center">
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt={previewItem.prompt || previewItem.name}
                      className="max-h-[60vh] rounded-xl object-contain"
                    />
                  ) : (
                    <div className="py-16 text-slate-500">
                      <Loader2 className="h-6 w-6 animate-spin" />
                    </div>
                  )}
                </div>
              ) : previewItem.extractedText ? (
                <pre className="whitespace-pre-wrap break-words rounded-xl border border-slate-800 bg-[#071020] p-4 font-mono-code text-xs leading-relaxed text-slate-200">
                  {previewItem.extractedText.slice(0, 12_000)}
                </pre>
              ) : (
                <div className="flex flex-col items-center justify-center gap-3 py-14 text-center text-slate-400">
                  <FileType className="h-10 w-10 text-rose-300" />
                  <p className="text-sm text-slate-200">{previewItem.name}</p>
                  <p className="text-xs text-slate-500">
                    Click Download to open this PDF locally, or Use in chat so Cylone.Ai can read and summarize it.
                  </p>
                </div>
              )}

              {previewItem.prompt && (
                <div className="mt-4 rounded-xl border border-slate-800/80 bg-[#071020] p-3.5 text-xs text-slate-300">
                  <span className="block text-[11px] font-medium text-cyan-300 mb-1">Prompt</span>
                  {previewItem.prompt}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-800 px-5 py-3.5">
              <button
                type="button"
                disabled={busyId === previewItem.id}
                onClick={() => void handleUseInChat(previewItem)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-400/35 bg-cyan-500/15 px-3.5 py-2 text-xs font-medium text-cyan-100 hover:bg-cyan-500/25 cursor-pointer"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span>{t.useInChat}</span>
              </button>
              <button
                type="button"
                disabled={busyId === previewItem.id}
                onClick={() => void handleDownload(previewItem)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t.download}</span>
              </button>
              <button
                type="button"
                disabled={busyId === previewItem.id}
                onClick={() => void handleDelete(previewItem)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/15 px-3.5 py-2 text-xs font-medium text-rose-200 hover:bg-rose-500/25 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t.delete}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
