import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PanelLeftOpen, Menu } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { ChatWorkspace } from './components/ChatWorkspace';
import { ImageWorkspace } from './components/ImageWorkspace';
import { LibraryWorkspace } from './components/LibraryWorkspace';
import { AuthModal } from './components/AuthModal';
import { SettingsModal } from './components/SettingsModal';
import { VoiceModeModal } from './components/VoiceModeModal';
import {
  fetchLibraryAsAttachmentApi,
  fetchSyncedChatsApi,
  listLibraryApi,
  logoutUserApi,
  processAttachmentApi,
  saveToLibraryApi,
  streamChat,
  syncChatsApi,
} from './services/api';
import {
  getLocalLibraryAsAttachment,
  listLocalLibrary,
  saveLocalLibraryItem,
} from './services/libraryStore';
import { signOutGoogle } from './services/googleAuth';
import type {
  AuthUser,
  ChatAttachment,
  ChatMessage,
  ChatMode,
  ChatSession,
  CodingOptions,
  GeneratedImageItem,
  LibraryItem,
  ReasoningDepth,
  ResponseLanguage,
  UILanguage,
  WorkspaceMode,
  WritingOptions,
} from './types/cylone';
import { LOCALES } from './data/locales';

const STORAGE_SESSIONS_KEY = 'cylone_ai_sessions_v1';
const STORAGE_PREFS_KEY = 'cylone_ai_prefs_v1';

function loadSessions(): ChatSession[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChatSession[]) : [];
  } catch {
    return [];
  }
}

interface StoredPrefs {
  uiLanguage?: UILanguage;
  responseLanguage?: ResponseLanguage;
  reasoning?: ReasoningDepth;
}

function loadPrefs(): StoredPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as StoredPrefs;
  } catch {
    return {};
  }
}

function makeTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= 44) return clean;
  return `${clean.slice(0, 44).trim()}…`;
}

export default function App() {
  const initialPrefs = useMemo(() => loadPrefs(), []);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [mode, setMode] = useState<WorkspaceMode>('chat');
  const [uiLanguage, setUiLanguage] = useState<UILanguage>(
    initialPrefs.uiLanguage === 'si' ? 'si' : 'en'
  );
  const [responseLanguage, setResponseLanguage] = useState<ResponseLanguage>(
    initialPrefs.responseLanguage === 'en' || initialPrefs.responseLanguage === 'si'
      ? initialPrefs.responseLanguage
      : 'auto'
  );
  const [reasoning, setReasoning] = useState<ReasoningDepth>(
    initialPrefs.reasoning === 'low' || initialPrefs.reasoning === 'high'
      ? initialPrefs.reasoning
      : 'medium'
  );

  const [writingOptions, setWritingOptions] = useState<WritingOptions>({
    tone: 'auto',
    format: 'auto',
  });
  const [codingOptions, setCodingOptions] = useState<CodingOptions>({
    language: 'auto',
    action: 'auto',
  });

  const [sessions, setSessions] = useState<ChatSession[]>(() => loadSessions());
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [images, setImages] = useState<GeneratedImageItem[]>([]);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [queuedAttachments, setQueuedAttachments] = useState<ChatAttachment[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [voiceModeOpen, setVoiceModeOpen] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const syncTimerRef = useRef<number | null>(null);

  const t = LOCALES[uiLanguage];

  // Persist sessions locally — prune heavy binary payloads (images/PDFs) so history never exceeds localStorage limits
  useEffect(() => {
    try {
      const compactSessions = sessions.slice(0, 60).map((s) => ({
        ...s,
        messages: s.messages.map((m) => ({
          ...m,
          ...(m.attachments
            ? {
                attachments: m.attachments.map((att) => {
                  const keepPreview =
                    att.kind === 'image' && att.previewUrl && att.previewUrl.length <= 160_000;
                  return {
                    id: att.id,
                    name: att.name,
                    mimeType: att.mimeType,
                    kind: att.kind,
                    size: att.size,
                    ...(att.extractedText
                      ? { extractedText: att.extractedText.slice(0, 40_000) }
                      : {}),
                    ...(keepPreview ? { previewUrl: att.previewUrl } : {}),
                    ...(att.data && !att.extractedText ? { persistedSummaryOnly: true } : {}),
                  };
                }),
              }
            : {}),
        })),
      }));
      window.localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(compactSessions));
    } catch {
      // ignore storage quota errors
    }

    // Debounced sync to server when signed in
    if (user) {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(() => {
        syncChatsApi(sessions.slice(0, 60));
      }, 900);
    }

    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    };
  }, [sessions, user]);

  // Persist lightweight UI preferences
  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_PREFS_KEY,
        JSON.stringify({ uiLanguage, responseLanguage, reasoning })
      );
    } catch {
      // ignore
    }
  }, [uiLanguage, responseLanguage, reasoning]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId]
  );

  const activeChatMode: ChatMode = mode === 'image' || mode === 'library' ? 'chat' : mode;

  // Load Library from isolated server storage when signed in, or IndexedDB when guest
  const refreshLibrary = useCallback(async (activeUser: AuthUser | null) => {
    setLibraryLoading(true);
    try {
      const loaded = activeUser
        ? await listLibraryApi({ sort: 'newest' })
        : await listLocalLibrary();
      setLibraryItems(loaded);
    } catch {
      setLibraryItems([]);
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshLibrary(user);
  }, [user, refreshLibrary]);

  const saveAttachmentToLibrary = useCallback(
    async (att: ChatAttachment) => {
      try {
        let dataBase64 = att.data ?? '';
        if (!dataBase64 && att.extractedText) {
          // Encode UTF-8 text safely for TXT library storage
          const bytes = new TextEncoder().encode(att.extractedText);
          let binary = '';
          for (let i = 0; i < bytes.byteLength; i += 1) {
            binary += String.fromCharCode(bytes[i]);
          }
          dataBase64 = btoa(binary);
        }
        if (!dataBase64) return;

        const saved = user
          ? await saveToLibraryApi({
              name: att.name,
              mimeType: att.mimeType,
              data: dataBase64,
              source: 'uploaded',
              ...(att.extractedText !== undefined ? { extractedText: att.extractedText } : {}),
            })
          : await saveLocalLibraryItem({
              id: att.id,
              name: att.name,
              kind: att.kind,
              source: 'uploaded',
              mimeType: att.mimeType,
              size: att.size,
              data: dataBase64,
              ...(att.extractedText !== undefined ? { extractedText: att.extractedText } : {}),
            });

        setLibraryItems((prev) => [
          {
            ...saved,
            ...(att.previewUrl ? { previewUrl: att.previewUrl } : {}),
          },
          ...prev.filter((i) => i.id !== saved.id),
        ]);
      } catch {
        // Non-fatal: keep chat attachment working even if library persistence fails
      }
    },
    [user]
  );

  const handleImageGenerated = useCallback(
    (item: GeneratedImageItem) => {
      setImages((prev) => [item, ...prev]);

      // Persist generated image to Library automatically
      void (async () => {
        try {
          const commaIdx = item.imageUrl.indexOf(',');
          const header = commaIdx >= 0 ? item.imageUrl.slice(0, commaIdx) : '';
          const mimeMatch = header.match(/data:([^;]+);/i);
          const mimeType = mimeMatch?.[1] || 'image/png';
          const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png';
          const rawBase64 = commaIdx >= 0 ? item.imageUrl.slice(commaIdx + 1) : item.imageUrl;
          const approxBytes = Math.floor((rawBase64.length * 3) / 4);
          const fileName = `cylone-gen-${item.id.slice(0, 8)}.${ext}`;

          const saved = user
            ? await saveToLibraryApi({
                name: fileName,
                mimeType,
                data: rawBase64,
                source: 'generated',
                prompt: item.prompt,
                aspectRatio: item.aspectRatio,
                style: item.style,
                sourceMode: item.sourceMode,
              })
            : await saveLocalLibraryItem({
                id: item.id,
                name: fileName,
                kind: 'image',
                source: 'generated',
                mimeType,
                size: approxBytes,
                data: rawBase64,
                prompt: item.prompt,
                aspectRatio: item.aspectRatio,
                style: item.style,
                sourceMode: item.sourceMode,
              });

          setLibraryItems((prev) => [
            { ...saved, previewUrl: item.imageUrl },
            ...prev.filter((i) => i.id !== saved.id),
          ]);
        } catch {
          // Non-fatal
        }
      })();
    },
    [user]
  );

  const handleUploadToLibrary = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        const processed = await processAttachmentApi(file);
        await saveAttachmentToLibrary(processed);
      }
    },
    [saveAttachmentToLibrary]
  );

  const handleUseLibraryItemInChat = useCallback(async (item: LibraryItem) => {
    const att =
      item.storage === 'server'
        ? await fetchLibraryAsAttachmentApi(item)
        : await getLocalLibraryAsAttachment(item.id);
    if (!att) throw new Error('Could not load file from library.');
    setQueuedAttachments([att]);
    setMode('chat');
  }, []);

  const stopGeneration = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsGenerating(false);
  }, []);

  const handleNewChat = useCallback(() => {
    stopGeneration();
    setActiveSessionId(null);
    if (mode === 'image' || mode === 'library') {
      setMode('chat');
    }
  }, [mode, stopGeneration]);

  const handleSelectMode = useCallback(
    (nextMode: WorkspaceMode) => {
      stopGeneration();
      setMode(nextMode);
      if (nextMode !== 'image' && nextMode !== 'library' && activeSession && activeSession.mode !== nextMode) {
        setActiveSessionId(null);
      }
    },
    [activeSession, stopGeneration]
  );

  const handleSelectSession = useCallback(
    (id: string) => {
      stopGeneration();
      const target = sessions.find((s) => s.id === id);
      if (target) {
        setActiveSessionId(id);
        setMode(target.mode);
      }
    },
    [sessions, stopGeneration]
  );

  const handleDeleteSession = useCallback(
    (id: string) => {
      setSessions((prev) => prev.filter((s) => s.id !== id));
      if (activeSessionId === id) {
        stopGeneration();
        setActiveSessionId(null);
      }
    },
    [activeSessionId, stopGeneration]
  );

  const handleRenameSession = useCallback((id: string, title: string) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...s, title, updatedAt: Date.now() } : s))
    );
  }, []);

  const handleClearHistory = useCallback(() => {
    stopGeneration();
    setSessions([]);
    setActiveSessionId(null);
  }, [stopGeneration]);

  const runStreamForSession = useCallback(
    async (
      sessionId: string,
      chatMode: ChatMode,
      conversationHistory: Array<{
        role: 'user' | 'assistant';
        content: string;
        attachments?: ChatAttachment[];
      }>,
      assistantMessageId: string
    ) => {
      stopGeneration();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsGenerating(true);

      let accumulated = '';

      try {
        await streamChat({
          mode: chatMode,
          responseLanguage,
          reasoning,
          writing: chatMode === 'writing' ? writingOptions : undefined,
          coding: chatMode === 'coding' ? codingOptions : undefined,
          messages: conversationHistory,
          signal: controller.signal,
          onDelta: (chunk) => {
            accumulated += chunk;
            const snapshot = accumulated;
            setSessions((prev) =>
              prev.map((s) =>
                s.id === sessionId
                  ? {
                      ...s,
                      updatedAt: Date.now(),
                      messages: s.messages.map((m) =>
                        m.id === assistantMessageId ? { ...m, content: snapshot, error: false } : m
                      ),
                    }
                  : s
              )
            );
          },
        });
      } catch (err) {
        if (controller.signal.aborted) {
          // User stopped generation; keep whatever text arrived so far
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Unable to reach the AI service right now.';
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : undefined;
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  updatedAt: Date.now(),
                  messages: s.messages.map((m) =>
                    m.id === assistantMessageId
                      ? {
                          ...m,
                          content: message,
                          error: true,
                          errorCode: code,
                        }
                      : m
                  ),
                }
              : s
          )
        );
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          setIsGenerating(false);
        }
      }
    },
    [codingOptions, reasoning, responseLanguage, stopGeneration, writingOptions]
  );

  const handleSendMessage = useCallback(
    (content: string, attachments?: ChatAttachment[]) => {
      const now = Date.now();
      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        createdAt: now,
      };
      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '',
        createdAt: now + 1,
      };

      const targetMode: ChatMode = activeChatMode;
      const fallbackTitle = content || attachments?.[0]?.name || 'New chat';

      if (activeSession) {
        const sessionId = activeSession.id;
        const historyForApi = [
          ...activeSession.messages
            .filter(
              (m) =>
                !m.error &&
                (m.content.trim().length > 0 || (m.attachments && m.attachments.length > 0))
            )
            .map((m) => ({
              role: m.role,
              content: m.content,
              ...(m.attachments ? { attachments: m.attachments } : {}),
            })),
          {
            role: 'user' as const,
            content,
            ...(attachments && attachments.length > 0 ? { attachments } : {}),
          },
        ];

        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  updatedAt: now,
                  messages: [...s.messages, userMsg, assistantMsg],
                }
              : s
          )
        );

        void runStreamForSession(sessionId, targetMode, historyForApi, assistantMsg.id);
      } else {
        const newSessionId = crypto.randomUUID();
        const newSession: ChatSession = {
          id: newSessionId,
          title: makeTitle(fallbackTitle),
          mode: targetMode,
          messages: [userMsg, assistantMsg],
          createdAt: now,
          updatedAt: now,
        };
        setSessions((prev) => [newSession, ...prev]);
        setActiveSessionId(newSessionId);

        void runStreamForSession(
          newSessionId,
          targetMode,
          [
            {
              role: 'user',
              content,
              ...(attachments && attachments.length > 0 ? { attachments } : {}),
            },
          ],
          assistantMsg.id
        );
      }
    },
    [activeChatMode, activeSession, runStreamForSession]
  );

  const handleRegenerate = useCallback(
    (assistantMessageId?: string) => {
      if (!activeSession || isGenerating) return;
      const msgs = activeSession.messages;
      const targetIndex = assistantMessageId
        ? msgs.findIndex((m) => m.id === assistantMessageId)
        : msgs.length - 1;
      if (targetIndex < 0) return;

      const preceding = msgs.slice(0, targetIndex);
      if (preceding.length === 0 || preceding[preceding.length - 1].role !== 'user') return;

      const freshAssistant: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
      };

      const historyForApi = preceding
        .filter(
          (m) =>
            !m.error &&
            (m.content.trim().length > 0 || (m.attachments && m.attachments.length > 0))
        )
        .map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.attachments ? { attachments: m.attachments } : {}),
        }));

      setSessions((prev) =>
        prev.map((s) =>
          s.id === activeSession.id
            ? {
                ...s,
                updatedAt: Date.now(),
                messages: [...preceding, freshAssistant],
              }
            : s
        )
      );

      void runStreamForSession(
        activeSession.id,
        activeSession.mode,
        historyForApi,
        freshAssistant.id
      );
    },
    [activeSession, isGenerating, runStreamForSession]
  );

  const handleAuthenticated = useCallback(
    async (authedUser: AuthUser) => {
      setUser(authedUser);
      const serverSessions = await fetchSyncedChatsApi();
      if (serverSessions && serverSessions.length > 0) {
        // Merge local and server chats by id (prefer newer updatedAt)
        const merged = new Map<string, ChatSession>();
        for (const s of sessions) merged.set(s.id, s);
        for (const s of serverSessions) {
          const existing = merged.get(s.id);
          if (!existing || s.updatedAt > existing.updatedAt) {
            merged.set(s.id, s);
          }
        }
        const sorted = Array.from(merged.values()).sort((a, b) => b.updatedAt - a.updatedAt);
        setSessions(sorted);
      } else if (sessions.length > 0) {
        await syncChatsApi(sessions);
      }
    },
    [sessions]
  );

  const handleSignOut = useCallback(async () => {
    await Promise.all([logoutUserApi(), signOutGoogle()]);
    setUser(null);
    setImages([]);
    // Immediately clear private server files before loading guest local library
    setLibraryItems([]);
    setQueuedAttachments([]);
  }, []);

  const headerTitle =
    mode === 'image'
      ? t.modes.image
      : mode === 'library'
        ? t.modes.library
        : activeSession?.title || t.modes[activeChatMode];

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#040812] text-slate-100">
      <Sidebar
        open={sidebarOpen}
        mobileOpen={mobileSidebarOpen}
        mode={mode}
        uiLanguage={uiLanguage}
        sessions={sessions}
        activeSessionId={activeSessionId}
        user={user}
        isGenerating={isGenerating}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onCollapseDesktop={() => setSidebarOpen(false)}
        onSelectMode={handleSelectMode}
        onNewChat={handleNewChat}
        onSelectSession={handleSelectSession}
        onDeleteSession={handleDeleteSession}
        onRenameSession={handleRenameSession}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenAuth={() => setAuthModalOpen(true)}
      />

      {/* Main workspace column */}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-gradient-to-b from-[#060d1c] via-[#040812] to-[#040812]">
        {/* Minimal single-row top bar */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-slate-800/70 bg-[#050b18]/80 px-3 backdrop-blur-md sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open menu"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-300 transition-colors hover:bg-white/6 md:hidden cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>

            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open sidebar"
                className="hidden h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-100 md:inline-flex cursor-pointer"
              >
                <PanelLeftOpen className="h-4.5 w-4.5" />
              </button>
            )}

            <h2 className="truncate font-display text-[15px] font-medium text-slate-100">
              {headerTitle}
            </h2>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Compact Bilingual EN | සිං Toggle */}
            <div
              role="group"
              aria-label="Interface language"
              className="inline-flex items-center rounded-lg border border-slate-800/90 bg-[#071022] p-0.5"
            >
              <button
                type="button"
                onClick={() => setUiLanguage('en')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  uiLanguage === 'en'
                    ? 'bg-blue-600/30 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setUiLanguage('si')}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  uiLanguage === 'si'
                    ? 'bg-blue-600/30 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                සිං
              </button>
            </div>

            {user ? (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="Account"
                className="inline-flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-blue-600 to-cyan-500 text-xs font-semibold text-white transition-opacity hover:opacity-90 shrink-0 cursor-pointer"
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.name}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  user.name.slice(0, 1).toUpperCase()
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rounded-lg border border-cyan-400/30 bg-blue-600/18 px-3.5 py-2 text-xs font-medium text-cyan-100 transition-colors hover:bg-blue-600/30 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {t.signIn}
              </button>
            )}
          </div>
        </header>

        {/* Active workspace */}
        {mode === 'image' ? (
          <ImageWorkspace
            uiLanguage={uiLanguage}
            images={images}
            onImageGenerated={handleImageGenerated}
            onDeleteImage={(id) => setImages((prev) => prev.filter((img) => img.id !== id))}
          />
        ) : mode === 'library' ? (
          <LibraryWorkspace
            uiLanguage={uiLanguage}
            user={user}
            items={libraryItems}
            loading={libraryLoading}
            onUploadFiles={handleUploadToLibrary}
            onItemDeleted={(id) => setLibraryItems((prev) => prev.filter((i) => i.id !== id))}
            onUseInChat={handleUseLibraryItemInChat}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        ) : (
          <ChatWorkspace
            mode={activeChatMode}
            uiLanguage={uiLanguage}
            responseLanguage={responseLanguage}
            messages={activeSession?.messages ?? []}
            isGenerating={isGenerating}
            writingOptions={writingOptions}
            codingOptions={codingOptions}
            libraryItems={libraryItems}
            queuedAttachments={queuedAttachments}
            onClearQueuedAttachments={() => setQueuedAttachments([])}
            onAttachmentSaved={(att) => void saveAttachmentToLibrary(att)}
            onWritingOptionsChange={setWritingOptions}
            onCodingOptionsChange={setCodingOptions}
            onSendMessage={handleSendMessage}
            onStopGeneration={stopGeneration}
            onRegenerate={handleRegenerate}
            onOpenVoiceMode={() => setVoiceModeOpen(true)}
          />
        )}
      </main>

      <AuthModal
        open={authModalOpen}
        uiLanguage={uiLanguage}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      <SettingsModal
        open={settingsOpen}
        uiLanguage={uiLanguage}
        responseLanguage={responseLanguage}
        reasoning={reasoning}
        user={user}
        chatCount={sessions.length}
        onClose={() => setSettingsOpen(false)}
        onResponseLanguageChange={setResponseLanguage}
        onReasoningChange={setReasoning}
        onClearHistory={handleClearHistory}
        onSignOut={handleSignOut}
        onOpenAuth={() => setAuthModalOpen(true)}
      />

      <VoiceModeModal
        open={voiceModeOpen}
        uiLanguage={uiLanguage}
        responseLanguage={responseLanguage}
        onClose={() => setVoiceModeOpen(false)}
      />
    </div>
  );
}
