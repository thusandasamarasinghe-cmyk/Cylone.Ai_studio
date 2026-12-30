import { useEffect, useRef, useState, type FormEvent, type ChangeEvent } from 'react';
import {
  Download,
  Copy,
  Check,
  Image as ImageIcon,
  AlertCircle,
  Trash2,
  ArrowRight,
  Upload,
  X,
  Maximize2,
  RotateCcw,
} from 'lucide-react';
import { CyloneLogo } from './CyloneLogo';
import { generateImageApi } from '../services/api';
import type { GeneratedImageItem, UILanguage } from '../types/cylone';
import { IMAGE_ASPECT_RATIOS, IMAGE_STYLES, LOCALES } from '../data/locales';

interface ImageWorkspaceProps {
  uiLanguage: UILanguage;
  images: GeneratedImageItem[];
  onImageGenerated: (item: GeneratedImageItem) => void;
  onDeleteImage: (id: string) => void;
}

const IMAGE_STARTERS = [
  'Minimalist futuristic glass architecture overlooking the Indian Ocean at twilight, soft electric blue reflections',
  'Misty tea plantations in Nuwara Eliya, Sri Lanka at sunrise, golden morning light, editorial landscape photography',
  'Sleek futuristic electric sports car parked under rain-lit Colombo skyline, cinematic reflections',
];

export function ImageWorkspace({
  uiLanguage,
  images,
  onImageGenerated,
  onDeleteImage,
}: ImageWorkspaceProps) {
  const t = LOCALES[uiLanguage].image;
  const common = LOCALES[uiLanguage];

  const [genMode, setGenMode] = useState<'text-to-image' | 'image-to-image'>('text-to-image');
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState<'1:1' | '16:9' | '9:16' | '4:3' | '3:4'>('1:1');
  const [style, setStyle] = useState('none');
  const [refImage, setRefImage] = useState<{
    name: string;
    mimeType: string;
    data: string;
    previewUrl: string;
  } | null>(null);

  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryCooldownSec, setRetryCooldownSec] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [previewItem, setPreviewItem] = useState<GeneratedImageItem | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (retryCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setRetryCooldownSec((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [retryCooldownSec]);

  const handleRefFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Please select a JPG, PNG, or WEBP reference photo.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Reference photo must be 10 MB or smaller.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
      setRefImage({
        name: file.name,
        mimeType: file.type,
        data: base64,
        previewUrl: dataUrl,
      });
      setGenMode('image-to-image');
      setError(null);
    };
    reader.onerror = () => setError('Could not read the selected photo.');
    reader.readAsDataURL(file);
  };

  const handleGenerate = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = prompt.trim();
    if (trimmed.length < 3 || generating) return;
    if (genMode === 'image-to-image' && !refImage) {
      setError('Please upload a reference photo for Image to Image generation.');
      return;
    }

    setGenerating(true);
    setError(null);
    try {
      const result = await generateImageApi({
        prompt: trimmed,
        aspectRatio,
        style,
        ...(genMode === 'image-to-image' && refImage
          ? {
              referenceImage: {
                name: refImage.name,
                mimeType: refImage.mimeType,
                data: refImage.data,
              },
            }
          : {}),
      });
      const item: GeneratedImageItem = {
        id: crypto.randomUUID(),
        prompt: result.prompt,
        aspectRatio,
        style,
        imageUrl: result.imageUrl,
        sourceMode: result.sourceMode,
        createdAt: Date.now(),
      };
      onImageGenerated(item);
      setPrompt('');
    } catch (err) {
      const typed = err as Error & { retryAfterSeconds?: number };
      setError(typed instanceof Error ? typed.message : 'Image generation failed.');
      if (typeof typed?.retryAfterSeconds === 'number' && typed.retryAfterSeconds > 0) {
        setRetryCooldownSec(Math.ceil(typed.retryAfterSeconds));
      } else {
        setRetryCooldownSec(0);
      }
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyPrompt = async (item: GeneratedImageItem) => {
    try {
      await navigator.clipboard.writeText(item.prompt);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1800);
    } catch {
      // ignore
    }
  };

  const handleDownload = (item: GeneratedImageItem) => {
    const ext = item.imageUrl.startsWith('data:image/jpeg')
      ? 'jpg'
      : item.imageUrl.startsWith('data:image/webp')
        ? 'webp'
        : 'png';
    const link = document.createElement('a');
    link.href = item.imageUrl;
    link.download = `cylone-ai-${item.id.slice(0, 8)}.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="cylone-scroll flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto w-full max-w-5xl space-y-8">
        {/* Heading + Mode Segmented Switch */}
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
              {t.title}
            </h1>
            <p className="max-w-2xl text-sm text-slate-400">{t.subtitle}</p>
          </div>

          <div className="inline-flex shrink-0 items-center rounded-xl border border-slate-800/90 bg-[#050b18] p-1">
            <button
              type="button"
              onClick={() => setGenMode('text-to-image')}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                genMode === 'text-to-image'
                  ? 'bg-blue-600/30 text-cyan-200 border border-cyan-400/30'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              {t.textToImage}
            </button>
            <button
              type="button"
              onClick={() => setGenMode('image-to-image')}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                genMode === 'image-to-image'
                  ? 'bg-blue-600/30 text-cyan-200 border border-cyan-400/30'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              {t.imageToImage}
            </button>
          </div>
        </header>

        {/* Glass Prompt Panel */}
        <form onSubmit={handleGenerate} className="glass-panel rounded-2xl p-5 space-y-5">
          {/* Reference Photo Upload (for Image-to-Image) */}
          {genMode === 'image-to-image' && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-300">{t.referencePhoto}</p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleRefFileChange}
                className="hidden"
              />
              {refImage ? (
                <div className="flex items-center gap-4 rounded-xl border border-slate-700/70 bg-[#050c1a] p-3">
                  <img
                    src={refImage.previewUrl}
                    alt={refImage.name}
                    className="h-16 w-16 rounded-lg object-cover border border-slate-700/60"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-slate-200">{refImage.name}</p>
                    <p className="text-[11px] text-slate-500">{refImage.mimeType}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setRefImage(null)}
                    className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/10 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>{t.removeReference}</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-dashed border-slate-700 bg-[#050c1a]/70 px-4 py-6 text-xs font-medium text-slate-300 transition-colors hover:border-cyan-400/50 hover:text-cyan-200 cursor-pointer"
                >
                  <Upload className="h-4 w-4 text-cyan-400" />
                  <span>{t.uploadReference} (JPG, PNG, WEBP)</span>
                </button>
              )}
            </div>
          )}

          <div>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (error) setError(null);
              }}
              placeholder={
                genMode === 'image-to-image'
                  ? 'Describe how to transform or restyle the uploaded reference photo...'
                  : t.promptPlaceholder
              }
              className="w-full resize-none rounded-xl border border-slate-700/70 bg-[#050c1a] px-4 py-3 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 transition-colors focus:border-cyan-400/60 focus:outline-none focus:ring-2 focus:ring-cyan-400/15"
            />
            {genMode === 'text-to-image' && (
              <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
                {IMAGE_STARTERS.map((sample, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setPrompt(sample)}
                    className="truncate max-w-[260px] text-left text-slate-400 transition-colors hover:text-cyan-300 cursor-pointer"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-4 border-t border-slate-800/80 pt-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex flex-wrap items-end gap-5">
              {/* Aspect Ratio Selector */}
              <div>
                <p className="mb-1.5 text-xs font-medium text-slate-300">{t.aspectRatio}</p>
                <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-800/90 bg-[#040812] p-1">
                  {IMAGE_ASPECT_RATIOS.map((ratio) => (
                    <button
                      key={ratio.id}
                      type="button"
                      onClick={() => setAspectRatio(ratio.id)}
                      title={ratio.group}
                      className={`font-mono-code rounded-lg px-2.5 py-1.5 text-xs transition-colors whitespace-nowrap cursor-pointer ${
                        aspectRatio === ratio.id
                          ? 'bg-blue-600/30 text-cyan-200 border border-cyan-400/30'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {ratio.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Style Selector */}
              <div>
                <p className="mb-1.5 text-xs font-medium text-slate-300">{t.styleLabel}</p>
                <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-slate-800/90 bg-[#040812] p-1">
                  {IMAGE_STYLES.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setStyle(opt.id)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        style === opt.id
                          ? 'bg-blue-600/30 text-cyan-200 border border-cyan-400/30'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={generating || prompt.trim().length < 3}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-2.5 text-sm font-semibold text-white transition-all hover:from-blue-500 hover:to-cyan-400 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              {generating ? (
                <>
                  <CyloneLogo size={18} active />
                  <span>{t.generating}</span>
                </>
              ) : (
                <>
                  <span>{t.generate}</span>
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-100 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{error}</span>
              </div>
              {prompt.trim().length >= 3 && (
                <button
                  type="button"
                  disabled={generating || retryCooldownSec > 0}
                  onClick={() => void handleGenerate()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{retryCooldownSec > 0 ? `Retry (${retryCooldownSec}s)` : 'Retry'}</span>
                </button>
              )}
            </div>
          )}
        </form>

        {/* Gallery */}
        <section className="space-y-4">
          {images.length > 0 && (
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-medium text-slate-200">
                {t.galleryTitle}
              </h2>
              <span className="font-mono-code text-xs text-slate-500">{images.length}</span>
            </div>
          )}

          {images.length === 0 && !generating ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-800 bg-[#060d1c]/60 px-6 py-16 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-700/60 bg-[#0b162b] text-cyan-300">
                <ImageIcon className="h-6 w-6" />
              </div>
              <p className="font-display text-base font-medium text-slate-200">{t.emptyTitle}</p>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-slate-500">
                {t.emptySubtitle}
              </p>
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {generating && (
                <div className="flex aspect-square flex-col items-center justify-center gap-3 rounded-2xl border border-cyan-500/25 bg-[#081224]">
                  <CyloneLogo size={38} active />
                  <p className="text-xs text-slate-400">{t.generating}</p>
                </div>
              )}

              {images.map((item) => (
                <figure
                  key={item.id}
                  className="group overflow-hidden rounded-2xl border border-slate-800/90 bg-[#071020] flex flex-col"
                >
                  <button
                    type="button"
                    onClick={() => setPreviewItem(item)}
                    className="relative overflow-hidden bg-[#040812] text-left cursor-pointer"
                  >
                    <img
                      src={item.imageUrl}
                      alt={item.prompt}
                      referrerPolicy="no-referrer"
                      className="h-auto w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                    <span className="absolute right-2.5 top-2.5 inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#040812]/75 text-slate-200 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
                      <Maximize2 className="h-3.5 w-3.5" />
                    </span>
                  </button>
                  <figcaption className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                    <p className="line-clamp-2 text-xs leading-relaxed text-slate-300">
                      {item.prompt}
                    </p>
                    <div className="flex items-center justify-between border-t border-slate-800/80 pt-2.5 text-xs text-slate-500">
                      <span className="font-mono-code">
                        {item.aspectRatio} · {item.sourceMode === 'image-to-image' ? 'Img2Img' : 'Txt2Img'}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleCopyPrompt(item)}
                          aria-label={t.copyPrompt}
                          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/6 hover:text-cyan-300 cursor-pointer"
                        >
                          {copiedId === item.id ? (
                            <Check className="h-3.5 w-3.5 text-cyan-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownload(item)}
                          aria-label={t.download}
                          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-white/6 hover:text-cyan-300 cursor-pointer"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteImage(item.id)}
                          aria-label={common.deleteChat}
                          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Lightbox Image Preview Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-4xl overflow-hidden rounded-2xl border border-slate-700/70 bg-[#071020] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={previewItem.imageUrl}
              alt={previewItem.prompt}
              className="max-h-[75vh] w-auto object-contain"
            />
            <div className="flex items-center justify-between gap-4 border-t border-slate-800 px-5 py-3.5">
              <p className="line-clamp-2 text-xs text-slate-300">{previewItem.prompt}</p>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDownload(previewItem)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>{t.download}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/8 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
