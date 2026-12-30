import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  Square,
  Copy,
  Check,
  RotateCcw,
  AlertCircle,
  ArrowUpRight,
  Plus,
  Image as ImageIcon,
  FileText,
  FileType,
  Paperclip,
  X,
  Mic,
  AudioLines,
  Loader2,
  FolderOpen,
} from 'lucide-react';
import { CyloneLogo } from './CyloneLogo';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SpeechPlayer } from './SpeechPlayer';
import { LibraryPickerModal } from './LibraryPickerModal';
import {
  fetchLibraryAsAttachmentApi,
  processAttachmentApi,
  transcribeAudioApi,
} from '../services/api';
import { getLocalLibraryAsAttachment } from '../services/libraryStore';
import type {
  ChatAttachment,
  ChatMessage,
  ChatMode,
  CodingOptions,
  LibraryItem,
  ResponseLanguage,
  UILanguage,
  WritingOptions,
} from '../types/cylone';
import {
  CODING_ACTIONS,
  CODING_LANGUAGES,
  LOCALES,
  WRITING_FORMATS,
  WRITING_TONES,
} from '../data/locales';

interface ChatWorkspaceProps {
  mode: ChatMode;
  uiLanguage: UILanguage;
  responseLanguage: ResponseLanguage;
  messages: ChatMessage[];
  isGenerating: boolean;
  writingOptions: WritingOptions;
  codingOptions: CodingOptions;
  libraryItems: LibraryItem[];
  queuedAttachments?: ChatAttachment[];
  onClearQueuedAttachments?: () => void;
  onAttachmentSaved?: (att: ChatAttachment) => void;
  onWritingOptionsChange: (opts: WritingOptions) => void;
  onCodingOptionsChange: (opts: CodingOptions) => void;
  onSendMessage: (content: string, attachments?: ChatAttachment[]) => void;
  onStopGeneration: () => void;
  onRegenerate: (assistantMessageId?: string) => void;
  onOpenVoiceMode: () => void;
}

interface PendingUpload {
  tempId: string;
  name: string;
  progress: number;
}

const HERO_VORTEX_URL = '/src/assets/images/cylone_vortex_hero_1798611149316.jpg';
const MAX_ATTACHMENTS = 6;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ChatWorkspace({
  mode,
  uiLanguage,
  responseLanguage,
  messages,
  isGenerating,
  writingOptions,
  codingOptions,
  libraryItems,
  queuedAttachments,
  onClearQueuedAttachments,
  onAttachmentSaved,
  onWritingOptionsChange,
  onCodingOptionsChange,
  onSendMessage,
  onStopGeneration,
  onRegenerate,
  onOpenVoiceMode,
}: ChatWorkspaceProps) {
  const t = LOCALES[uiLanguage];
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  // Attachment state
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [previewImgUrl, setPreviewImgUrl] = useState<string | null>(null);

  // Voice input state
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const photoInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const anyFileInputRef = useRef<HTMLInputElement>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const cancelRecordingRef = useRef(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: isGenerating ? 'auto' : 'smooth' });
  }, [messages, isGenerating]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  // Close attachment menu when clicking outside
  useEffect(() => {
    if (!attachMenuOpen) return;
    const handleClickOutside = (ev: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [attachMenuOpen]);

  // Cleanup recorder on unmount
  useEffect(() => {
    return () => {
      if (recordTimerRef.current) window.clearInterval(recordTimerRef.current);
      if (mediaStreamRef.current) {
        for (const track of mediaStreamRef.current.getTracks()) track.stop();
      }
    };
  }, []);

  // Merge any files sent from Library ("Use in chat")
  useEffect(() => {
    if (!queuedAttachments || queuedAttachments.length === 0) return;
    setAttachments((prev) => [...prev, ...queuedAttachments].slice(0, MAX_ATTACHMENTS));
    onClearQueuedAttachments?.();
    textareaRef.current?.focus();
  }, [queuedAttachments, onClearQueuedAttachments]);

  const handleAttachFromLibrary = async (selected: LibraryItem[]) => {
    setAttachmentError(null);
    const loaded: ChatAttachment[] = [];
    for (const item of selected) {
      try {
        const att =
          item.storage === 'server'
            ? await fetchLibraryAsAttachmentApi(item)
            : await getLocalLibraryAsAttachment(item.id);
        if (att) loaded.push(att);
      } catch (err) {
        setAttachmentError(
          err instanceof Error ? err.message : `Could not load "${item.name}" from Library.`
        );
      }
    }
    if (loaded.length > 0) {
      setAttachments((prev) => [...prev, ...loaded].slice(0, MAX_ATTACHMENTS));
      textareaRef.current?.focus();
    }
  };

  const handleFilesSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files ?? []);
    e.target.value = '';
    setAttachMenuOpen(false);
    if (fileList.length === 0) return;

    setAttachmentError(null);
    const remainingSlots = MAX_ATTACHMENTS - (attachments.length + pendingUploads.length);
    if (remainingSlots <= 0) {
      setAttachmentError(`You can attach up to ${MAX_ATTACHMENTS} files per message.`);
      return;
    }

    const toProcess = fileList.slice(0, remainingSlots);
    if (fileList.length > remainingSlots) {
      setAttachmentError(
        `Only ${remainingSlots} more file(s) could be added (maximum ${MAX_ATTACHMENTS} per message).`
      );
    }

    await Promise.all(
      toProcess.map(async (file) => {
        const tempId = crypto.randomUUID();
        setPendingUploads((prev) => [...prev, { tempId, name: file.name, progress: 5 }]);
        try {
          const processed = await processAttachmentApi(file, (percent) => {
            setPendingUploads((prev) =>
              prev.map((u) => (u.tempId === tempId ? { ...u, progress: percent } : u))
            );
          });
          setAttachments((prev) => [...prev, processed]);
          onAttachmentSaved?.(processed);
        } catch (err) {
          setAttachmentError(
            err instanceof Error ? err.message : `Failed to attach "${file.name}".`
          );
        } finally {
          setPendingUploads((prev) => prev.filter((u) => u.tempId !== tempId));
        }
      })
    );
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const stopTracks = () => {
    if (recordTimerRef.current) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
  };

  const startRecording = async () => {
    setVoiceError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setVoiceError('Voice recording is not supported in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      cancelRecordingRef.current = false;

      const mimeCandidate = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/mp4')
            ? 'audio/mp4'
            : '';

      const recorder = mimeCandidate
        ? new MediaRecorder(stream, { mimeType: mimeCandidate })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        stopTracks();
        setIsRecording(false);
        setRecordSeconds(0);

        if (cancelRecordingRef.current) {
          audioChunksRef.current = [];
          return;
        }

        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        audioChunksRef.current = [];

        if (blob.size < 200) {
          setVoiceError('Recording was too short. Please try speaking again.');
          return;
        }

        setIsTranscribing(true);
        try {
          const text = await transcribeAudioApi({
            audioBlob: blob,
            language: responseLanguage,
          });
          setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
          textareaRef.current?.focus();
        } catch (err) {
          setVoiceError(err instanceof Error ? err.message : 'Speech transcription failed.');
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordSeconds(0);
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      stopTracks();
      setVoiceError('Microphone access was denied. Please allow microphone permissions and try again.');
    }
  };

  const stopRecording = () => {
    cancelRecordingRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const cancelRecording = () => {
    cancelRecordingRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      stopTracks();
      setIsRecording(false);
      setRecordSeconds(0);
    }
  };

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if ((!trimmed && attachments.length === 0) || isGenerating || pendingUploads.length > 0) return;
    onSendMessage(trimmed, attachments.length > 0 ? attachments : undefined);
    setDraft('');
    setAttachments([]);
    setAttachmentError(null);
    setVoiceError(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleCopyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const isEmpty = messages.length === 0;
  const canSend =
    (draft.trim().length > 0 || attachments.length > 0) &&
    !isGenerating &&
    pendingUploads.length === 0 &&
    !isRecording &&
    !isTranscribing;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Hidden File Inputs */}
      <input
        ref={photoInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        onChange={handleFilesSelected}
        className="hidden"
      />
      <input
        ref={docInputRef}
        type="file"
        multiple
        accept=".txt,.docx,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={handleFilesSelected}
        className="hidden"
      />
      <input
        ref={pdfInputRef}
        type="file"
        multiple
        accept=".pdf,application/pdf"
        onChange={handleFilesSelected}
        className="hidden"
      />
      <input
        ref={anyFileInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,.pdf,.txt,.docx,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={handleFilesSelected}
        className="hidden"
      />

      {/* Main scrollable stage */}
      <div className="cylone-scroll relative flex-1 overflow-y-auto">
        {isEmpty ? (
          <div className="relative flex min-h-full flex-col items-center justify-center px-5 py-10 sm:px-8">
            <div className="pointer-events-none absolute inset-0 overflow-hidden">
              {!heroImgFailed && (
                <img
                  src={HERO_VORTEX_URL}
                  alt=""
                  aria-hidden="true"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgFailed(true)}
                  className="h-full w-full object-cover object-center opacity-45"
                />
              )}
              <div className="absolute inset-0 bg-gradient-to-b from-[#040812]/80 via-[#040812]/45 to-[#040812]" />
            </div>

            <div className="relative z-10 w-full max-w-3xl text-center">
              <div className="mb-5 flex justify-center">
                <CyloneLogo size={52} />
              </div>

              <h1 className="font-display text-3xl font-semibold tracking-tight text-slate-50 sm:text-4xl text-balance">
                {t.welcomeTitle[mode]}
              </h1>
              <p className="mx-auto mt-3 max-w-xl text-sm leading-relaxed text-slate-300/90 sm:text-[15px]">
                {t.welcomeSubtitle[mode]}
              </p>

              <div className="mt-9 grid gap-3 text-left sm:grid-cols-2">
                {t.starters[mode].map((starter) => (
                  <button
                    key={starter.title}
                    type="button"
                    onClick={() => onSendMessage(starter.prompt)}
                    className="group glass-surface flex flex-col justify-between gap-2 rounded-xl p-4 text-left transition-all hover:border-cyan-400/35 hover:bg-[#0d1a33]/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-sm font-medium text-slate-100 leading-snug">
                        {starter.title}
                      </span>
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-cyan-300" />
                    </div>
                    <span className="line-clamp-2 text-xs leading-relaxed text-slate-400">
                      {starter.prompt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-[820px] space-y-6 px-4 py-6 sm:px-6 sm:py-8">
            {messages.map((msg, idx) => {
              const isUser = msg.role === 'user';
              const isLast = idx === messages.length - 1;
              const isStreamingThis = isGenerating && isLast && !isUser;

              if (isUser) {
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-2">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex max-w-[85%] flex-wrap justify-end gap-2 sm:max-w-[75%]">
                        {msg.attachments.map((att) =>
                          att.kind === 'image' && (att.previewUrl || att.data) ? (
                            <button
                              key={att.id}
                              type="button"
                              onClick={() =>
                                setPreviewImgUrl(
                                  att.previewUrl || `data:${att.mimeType};base64,${att.data}`
                                )
                              }
                              className="overflow-hidden rounded-xl border border-cyan-400/25 bg-[#071020] cursor-pointer"
                            >
                              <img
                                src={att.previewUrl || `data:${att.mimeType};base64,${att.data}`}
                                alt={att.name}
                                className="h-28 w-28 object-cover transition-transform hover:scale-105"
                              />
                            </button>
                          ) : (
                            <div
                              key={att.id}
                              className="flex items-center gap-2.5 rounded-xl border border-slate-700/70 bg-[#081326] px-3 py-2 text-left"
                            >
                              {att.kind === 'pdf' ? (
                                <FileType className="h-4 w-4 shrink-0 text-rose-300" />
                              ) : (
                                <FileText className="h-4 w-4 shrink-0 text-cyan-300" />
                              )}
                              <div className="min-w-0">
                                <p className="max-w-[180px] truncate text-xs font-medium text-slate-200">
                                  {att.name}
                                </p>
                                <p className="font-mono-code text-[11px] text-slate-500">
                                  {att.kind.toUpperCase()} · {formatBytes(att.size)}
                                </p>
                              </div>
                            </div>
                          )
                        )}
                      </div>
                    )}

                    {msg.content && (
                      <div className="max-w-[85%] rounded-2xl rounded-br-md border border-blue-500/25 bg-gradient-to-br from-blue-600/28 to-cyan-600/18 px-4 py-3 text-[15px] leading-relaxed text-slate-50 whitespace-pre-wrap break-words sm:max-w-[75%]">
                        {msg.content}
                      </div>
                    )}
                  </div>
                );
              }

              return (
                <div key={msg.id} className="flex items-start gap-3.5">
                  <div className="mt-1 shrink-0">
                    <CyloneLogo size={26} active={isStreamingThis} />
                  </div>

                  <div className="min-w-0 flex-1">
                    {msg.error ? (
                      (() => {
                        const isDailyQuota = msg.errorCode === 'DAILY_QUOTA_EXHAUSTED';
                        const isRateLimited = msg.errorCode === 'RATE_LIMITED' || msg.errorCode === 'QUOTA_EXHAUSTED';
                        const isQuotaNotice = isDailyQuota || isRateLimited;
                        const heading = isDailyQuota
                          ? uiLanguage === 'si'
                            ? 'දෛනික භාවිත සීමාවට ළඟා වී ඇත'
                            : 'Daily limit reached'
                          : isRateLimited
                            ? uiLanguage === 'si'
                              ? 'මඳ වේලාවක් රැඳී සිටින්න'
                              : 'Rate limit reached'
                            : uiLanguage === 'si'
                              ? 'පිළිතුර සම්පූර්ණ කළ නොහැකි විය'
                              : 'Unable to complete response';

                        return (
                          <div
                            role="alert"
                            className={`rounded-xl border p-4 text-sm ${
                              isQuotaNotice
                                ? 'border-amber-500/30 bg-amber-500/10 text-amber-100'
                                : 'border-rose-500/30 bg-rose-500/10 text-rose-100'
                            }`}
                          >
                            <div className="flex items-start gap-2.5">
                              <AlertCircle
                                className={`mt-0.5 h-4 w-4 shrink-0 ${
                                  isQuotaNotice ? 'text-amber-400' : 'text-rose-400'
                                }`}
                              />
                              <div className="space-y-1">
                                <p
                                  className={`font-medium ${
                                    isQuotaNotice ? 'text-amber-200' : 'text-rose-200'
                                  }`}
                                >
                                  {heading}
                                </p>
                                <p
                                  className={`text-xs leading-relaxed ${
                                    isQuotaNotice ? 'text-amber-100/85' : 'text-rose-200/85'
                                  }`}
                                >
                                  {msg.content}
                                </p>
                              </div>
                            </div>
                            {!isDailyQuota && (
                              <div className="mt-3">
                                <button
                                  type="button"
                                  onClick={() => onRegenerate(msg.id)}
                                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                                    isQuotaNotice
                                      ? 'border-amber-400/30 bg-amber-500/15 text-amber-100 hover:bg-amber-500/25'
                                      : 'border-rose-400/30 bg-rose-500/15 text-rose-100 hover:bg-rose-500/25'
                                  }`}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  <span>{t.regenerate}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <>
                        {msg.content ? (
                          <MarkdownRenderer
                            content={msg.content}
                            copyLabel={t.copy}
                            copiedLabel={t.copied}
                          />
                        ) : (
                          isStreamingThis && (
                            <p className="py-1 text-sm text-slate-400">Thinking...</p>
                          )
                        )}

                        {!isStreamingThis && msg.content && (
                          <div className="mt-3 flex flex-wrap items-center gap-1">
                            <SpeechPlayer
                              text={msg.content}
                              uiLanguage={uiLanguage}
                              responseLanguage={responseLanguage}
                            />

                            <button
                              type="button"
                              onClick={() => handleCopyMessage(msg)}
                              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 cursor-pointer"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-cyan-400" />
                                  <span className="text-cyan-300">{t.copied}</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" />
                                  <span>{t.copy}</span>
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={isGenerating}
                              onClick={() => onRegenerate(msg.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-100 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 cursor-pointer"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>{t.regenerate}</span>
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Bottom Composer Dock */}
      <div className="relative z-10 bg-gradient-to-t from-[#040812] via-[#040812]/95 to-transparent px-4 pb-4 pt-2 sm:px-6">
        <div className="mx-auto w-full max-w-[820px]">
          {/* Mode-specific inline options */}
          {mode === 'writing' && (
            <div className="mb-2.5 flex flex-wrap items-center gap-3 text-xs text-slate-400">
              <label className="inline-flex items-center gap-2">
                <span>{t.writing.toneLabel}</span>
                <select
                  value={writingOptions.tone}
                  onChange={(e) =>
                    onWritingOptionsChange({ ...writingOptions, tone: e.target.value })
                  }
                  className="rounded-lg border border-slate-700/70 bg-[#081224] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-400/60 focus:outline-none cursor-pointer"
                >
                  {WRITING_TONES.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-2">
                <span>{t.writing.formatLabel}</span>
                <select
                  value={writingOptions.format}
                  onChange={(e) =>
                    onWritingOptionsChange({ ...writingOptions, format: e.target.value })
                  }
                  className="rounded-lg border border-slate-700/70 bg-[#081224] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-400/60 focus:outline-none cursor-pointer"
                >
                  {WRITING_FORMATS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {mode === 'coding' && (
            <div className="mb-2.5 flex flex-wrap items-center gap-3 text-xs text-slate-400">
              <label className="inline-flex items-center gap-2">
                <span>{t.coding.languageLabel}</span>
                <select
                  value={codingOptions.language}
                  onChange={(e) =>
                    onCodingOptionsChange({ ...codingOptions, language: e.target.value })
                  }
                  className="rounded-lg border border-slate-700/70 bg-[#081224] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-400/60 focus:outline-none cursor-pointer"
                >
                  {CODING_LANGUAGES.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-2">
                <span>{t.coding.actionLabel}</span>
                <select
                  value={codingOptions.action}
                  onChange={(e) =>
                    onCodingOptionsChange({ ...codingOptions, action: e.target.value })
                  }
                  className="rounded-lg border border-slate-700/70 bg-[#081224] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-400/60 focus:outline-none cursor-pointer"
                >
                  {CODING_ACTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {/* Error notices for attachment or voice */}
          {(attachmentError || voiceError) && (
            <div
              role="alert"
              className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-100"
            >
              <span className="flex items-center gap-2 min-w-0">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span className="truncate">{attachmentError || voiceError}</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  setAttachmentError(null);
                  setVoiceError(null);
                }}
                aria-label="Dismiss"
                className="shrink-0 text-amber-300 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Attachment Preview & Upload Progress Strip */}
          {(attachments.length > 0 || pendingUploads.length > 0) && (
            <div className="mb-2.5 flex flex-wrap gap-2">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="relative flex items-center gap-2 rounded-xl border border-slate-700/70 bg-[#091427] p-1.5 pr-2.5"
                >
                  {att.kind === 'image' && att.previewUrl ? (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="h-10 w-10 rounded-lg object-cover"
                    />
                  ) : (
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#0e1f3d]">
                      {att.kind === 'pdf' ? (
                        <FileType className="h-4.5 w-4.5 text-rose-300" />
                      ) : (
                        <FileText className="h-4.5 w-4.5 text-cyan-300" />
                      )}
                    </div>
                  )}
                  <div className="min-w-0 max-w-[140px]">
                    <p className="truncate text-xs font-medium text-slate-200">{att.name}</p>
                    <p className="font-mono-code text-[10px] text-slate-500">
                      {formatBytes(att.size)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeAttachment(att.id)}
                    aria-label={t.attachments.remove}
                    className="ml-1 rounded-md p-1 text-slate-400 transition-colors hover:bg-white/10 hover:text-rose-300 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}

              {pendingUploads.map((up) => (
                <div
                  key={up.tempId}
                  className="flex min-w-[160px] flex-col justify-center gap-1 rounded-xl border border-cyan-500/30 bg-[#08152b] px-3 py-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-cyan-200">
                    <span className="truncate max-w-[120px]">{up.name}</span>
                    <span className="font-mono-code text-[10px]">{up.progress}%</span>
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-150"
                      style={{ width: `${up.progress}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Glass input composer */}
          <div className="glass-input relative flex items-end gap-1.5 rounded-2xl p-2 transition-all">
            {/* + Attachment Button & Menu */}
            <div ref={menuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setAttachMenuOpen((v) => !v)}
                aria-label={t.attachments.addAttachment}
                disabled={isRecording || isTranscribing}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-300 transition-colors hover:bg-white/8 hover:text-cyan-300 disabled:opacity-40 cursor-pointer"
              >
                <Plus
                  className={`h-5 w-5 transition-transform duration-150 ${
                    attachMenuOpen ? 'rotate-45 text-cyan-300' : ''
                  }`}
                />
              </button>

              {attachMenuOpen && (
                <div
                  role="menu"
                  className="absolute bottom-12 left-0 z-30 w-56 overflow-hidden rounded-xl border border-slate-700/70 bg-[#071124]/95 p-1.5 shadow-2xl shadow-black/70 backdrop-blur-xl"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => photoInputRef.current?.click()}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/8 hover:text-cyan-200 cursor-pointer"
                  >
                    <ImageIcon className="h-4 w-4 text-cyan-400" />
                    <span>{t.attachments.uploadPhotos}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => docInputRef.current?.click()}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/8 hover:text-cyan-200 cursor-pointer"
                  >
                    <FileText className="h-4 w-4 text-blue-400" />
                    <span>{t.attachments.uploadDocuments}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => pdfInputRef.current?.click()}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/8 hover:text-cyan-200 cursor-pointer"
                  >
                    <FileType className="h-4 w-4 text-rose-400" />
                    <span>{t.attachments.uploadPdf}</span>
                  </button>
                  <div className="my-1 border-t border-slate-800/80" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => anyFileInputRef.current?.click()}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/8 hover:text-cyan-200 cursor-pointer"
                  >
                    <Paperclip className="h-4 w-4 text-slate-400" />
                    <span>{t.attachments.attachFiles}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAttachMenuOpen(false);
                      setLibraryPickerOpen(true);
                    }}
                    className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium text-cyan-200 transition-colors hover:bg-cyan-500/12 cursor-pointer"
                  >
                    <FolderOpen className="h-4 w-4 text-cyan-400" />
                    <span>{t.attachments.fromLibrary}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Active recording bar OR text input */}
            {isRecording ? (
              <div className="flex flex-1 items-center justify-between gap-3 px-2 py-2">
                <div className="flex items-center gap-2.5 text-sm text-cyan-200">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-500 animate-pulse" />
                  <span className="font-medium">{t.voice.recording}</span>
                  <span className="font-mono-code text-xs text-slate-400">
                    {formatTimer(recordSeconds)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={cancelRecording}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/8 cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={stopRecording}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500/25 border border-cyan-400/40 px-3 py-1.5 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-500/35 cursor-pointer"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Done</span>
                  </button>
                </div>
              </div>
            ) : isTranscribing ? (
              <div className="flex flex-1 items-center gap-2.5 px-2 py-2.5 text-sm text-cyan-200">
                <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                <span>{t.voice.transcribing}</span>
              </div>
            ) : (
              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={t.inputPlaceholder[mode]}
                className="cylone-scroll max-h-[180px] min-h-[28px] flex-1 resize-none bg-transparent py-2 text-[15px] leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none"
              />
            )}

            {/* Right controls: Mic Input, Live Voice Mode, Send/Stop */}
            {!isRecording && !isTranscribing && (
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void startRecording()}
                  disabled={isGenerating}
                  aria-label={t.voice.micInput}
                  title={t.voice.micInput}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-300 transition-colors hover:bg-white/8 hover:text-cyan-300 disabled:opacity-40 cursor-pointer"
                >
                  <Mic className="h-4.5 w-4.5" />
                </button>

                <button
                  type="button"
                  onClick={onOpenVoiceMode}
                  aria-label={t.voice.voiceMode}
                  title={t.voice.voiceMode}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-500/20 bg-blue-500/10 text-cyan-300 transition-colors hover:border-cyan-400/45 hover:bg-cyan-500/20 cursor-pointer"
                >
                  <AudioLines className="h-4.5 w-4.5" />
                </button>

                {isGenerating ? (
                  <button
                    type="button"
                    onClick={onStopGeneration}
                    aria-label={t.stop}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-400/35 bg-cyan-500/20 text-cyan-200 transition-colors hover:bg-cyan-500/30 cursor-pointer"
                  >
                    <Square className="h-4 w-4 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={!canSend}
                    aria-label={t.send}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-cyan-500 text-white transition-all hover:from-blue-500 hover:to-cyan-400 disabled:bg-slate-800 disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-500 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ArrowUp className="h-4.5 w-4.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          <p className="mt-2 text-center text-[11px] text-slate-500">{t.disclaimer}</p>
        </div>
      </div>

      {/* Inline image preview lightbox for chat attachments */}
      {previewImgUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreviewImgUrl(null)}
        >
          <div className="relative max-h-[90vh] max-w-4xl" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewImgUrl(null)}
              aria-label="Close preview"
              className="absolute -right-2 -top-10 rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={previewImgUrl}
              alt="Attached preview"
              className="max-h-[82vh] rounded-xl border border-slate-700/70 object-contain"
            />
          </div>
        </div>
      )}

      {/* Library File Picker Modal */}
      <LibraryPickerModal
        open={libraryPickerOpen}
        uiLanguage={uiLanguage}
        items={libraryItems}
        maxSelect={Math.max(1, MAX_ATTACHMENTS - attachments.length)}
        onClose={() => setLibraryPickerOpen(false)}
        onAttachSelected={handleAttachFromLibrary}
      />
    </div>
  );
}
