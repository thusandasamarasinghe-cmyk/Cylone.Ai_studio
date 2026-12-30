import { useMemo, useState, type FormEvent } from 'react';
import {
  Plus,
  MessageSquare,
  Feather,
  Code2,
  Image as ImageIcon,
  Search,
  Trash2,
  Pencil,
  Check,
  X,
  SlidersHorizontal,
  LogIn,
  PanelLeftClose,
  FolderOpen,
} from 'lucide-react';
import { CyloneLogo } from './CyloneLogo';
import type { AuthUser, ChatSession, UILanguage, WorkspaceMode } from '../types/cylone';
import { LOCALES } from '../data/locales';

interface SidebarProps {
  open: boolean;
  mobileOpen: boolean;
  mode: WorkspaceMode;
  uiLanguage: UILanguage;
  sessions: ChatSession[];
  activeSessionId: string | null;
  user: AuthUser | null;
  isGenerating: boolean;
  onCloseMobile: () => void;
  onCollapseDesktop: () => void;
  onSelectMode: (mode: WorkspaceMode) => void;
  onNewChat: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onOpenSettings: () => void;
  onOpenAuth: () => void;
}

function getGroupKey(timestamp: number): 'today' | 'yesterday' | 'previous7Days' | 'older' {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOf7Days = startOfToday - 7 * 24 * 60 * 60 * 1000;

  if (timestamp >= startOfToday) return 'today';
  if (timestamp >= startOfYesterday) return 'yesterday';
  if (timestamp >= startOf7Days) return 'previous7Days';
  return 'older';
}

export function Sidebar({
  open,
  mobileOpen,
  mode,
  uiLanguage,
  sessions,
  activeSessionId,
  user,
  isGenerating,
  onCloseMobile,
  onCollapseDesktop,
  onSelectMode,
  onNewChat,
  onSelectSession,
  onDeleteSession,
  onRenameSession,
  onOpenSettings,
  onOpenAuth,
}: SidebarProps) {
  const t = LOCALES[uiLanguage];
  const [searchQuery, setSearchQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const groupedSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = sessions
      .filter((s) =>
        q
          ? s.title.toLowerCase().includes(q) ||
            s.messages.some((m) => m.content.toLowerCase().includes(q))
          : true
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const groups: Record<'today' | 'yesterday' | 'previous7Days' | 'older', ChatSession[]> = {
      today: [],
      yesterday: [],
      previous7Days: [],
      older: [],
    };
    for (const s of filtered) {
      groups[getGroupKey(s.updatedAt)].push(s);
    }
    return groups;
  }, [sessions, searchQuery]);

  const hasAnySessions =
    groupedSessions.today.length +
      groupedSessions.yesterday.length +
      groupedSessions.previous7Days.length +
      groupedSessions.older.length >
    0;

  const modeItems: Array<{ id: WorkspaceMode; label: string; icon: typeof MessageSquare }> = [
    { id: 'chat', label: t.modes.chat, icon: MessageSquare },
    { id: 'writing', label: t.modes.writing, icon: Feather },
    { id: 'coding', label: t.modes.coding, icon: Code2 },
    { id: 'image', label: t.modes.image, icon: ImageIcon },
  ];

  const commitRename = (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (editingId && editingTitle.trim()) {
      onRenameSession(editingId, editingTitle.trim().slice(0, 80));
    }
    setEditingId(null);
    setEditingTitle('');
  };

  const renderGroup = (label: string, items: ChatSession[]) => {
    if (items.length === 0) return null;
    return (
      <div className="mb-4">
        <p className="px-3 pb-1.5 text-[11px] font-medium text-slate-500">{label}</p>
        <ul className="space-y-0.5">
          {items.map((session) => {
            const isActive = session.id === activeSessionId && mode !== 'image' && mode !== 'library';
            const isEditing = editingId === session.id;
            const ModeIcon =
              session.mode === 'writing'
                ? Feather
                : session.mode === 'coding'
                  ? Code2
                  : MessageSquare;

            return (
              <li key={session.id} className="group relative">
                {isEditing ? (
                  <form
                    onSubmit={commitRename}
                    className="flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-[#0c182f] px-2 py-1.5"
                  >
                    <input
                      autoFocus
                      type="text"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setEditingId(null);
                          setEditingTitle('');
                        }
                      }}
                      className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 focus:outline-none"
                    />
                    <button
                      type="submit"
                      aria-label="Save title"
                      className="rounded p-1 text-cyan-300 hover:bg-white/10 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setEditingTitle('');
                      }}
                      aria-label="Cancel rename"
                      className="rounded p-1 text-slate-400 hover:bg-white/10 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </form>
                ) : (
                  <div
                    className={`flex items-center gap-2 rounded-lg px-2.5 py-2 transition-colors ${
                      isActive
                        ? 'bg-blue-500/16 text-slate-50 border border-cyan-400/20'
                        : 'text-slate-300 border border-transparent hover:bg-white/5 hover:text-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSession(session.id);
                        onCloseMobile();
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left cursor-pointer"
                    >
                      <ModeIcon
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isActive ? 'text-cyan-300' : 'text-slate-500'
                        }`}
                      />
                      <span className="truncate text-[13px]">{session.title}</span>
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(session.id);
                          setEditingTitle(session.title);
                        }}
                        aria-label={t.renameChat}
                        className="rounded p-1 text-slate-400 transition-colors hover:bg-white/10 hover:text-slate-100 cursor-pointer"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteSession(session.id)}
                        aria-label={t.deleteChat}
                        className="rounded p-1 text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const sidebarContent = (
    <aside className="flex h-full w-[272px] flex-col border-r border-slate-800/80 bg-[#050b17]/95 backdrop-blur-xl">
      {/* Brand header */}
      <div className="flex items-center justify-between px-4 py-4">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 rounded-lg cursor-pointer"
        >
          <CyloneLogo size={28} active={isGenerating} showWordmark wordmarkClassName="text-[17px]" />
        </button>

        <button
          type="button"
          onClick={() => {
            if (mobileOpen) onCloseMobile();
            else onCollapseDesktop();
          }}
          aria-label="Collapse sidebar"
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-100 cursor-pointer"
        >
          {mobileOpen ? <X className="h-4.5 w-4.5" /> : <PanelLeftClose className="h-4.5 w-4.5" />}
        </button>
      </div>

      {/* Primary New Chat action */}
      <div className="px-3 pb-3">
        <button
          type="button"
          onClick={() => {
            onNewChat();
            onCloseMobile();
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-cyan-400/25 bg-gradient-to-r from-blue-600/25 to-cyan-500/20 px-4 py-2.5 text-sm font-medium text-slate-50 transition-all hover:border-cyan-400/45 hover:from-blue-600/35 hover:to-cyan-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 cursor-pointer"
        >
          <Plus className="h-4 w-4 text-cyan-300" />
          <span className="whitespace-nowrap">{t.newChat}</span>
        </button>
      </div>

      {/* Workspace Mode navigation */}
      <nav aria-label="Workspace modes" className="grid grid-cols-2 gap-1 px-3 pb-3">
        {modeItems.map((item) => {
          const Icon = item.icon;
          const active = mode === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectMode(item.id);
                onCloseMobile();
              }}
              className={`flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap truncate cursor-pointer ${
                active
                  ? 'bg-white/10 text-cyan-200 border border-cyan-400/25'
                  : 'text-slate-400 border border-transparent hover:bg-white/5 hover:text-slate-200'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-cyan-300' : 'text-slate-500'}`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Library section button */}
      <div className="px-3 pb-3">
        <button
          type="button"
          onClick={() => {
            onSelectMode('library');
            onCloseMobile();
          }}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
            mode === 'library'
              ? 'bg-white/10 text-cyan-200 border border-cyan-400/25'
              : 'text-slate-300 border border-transparent hover:bg-white/5 hover:text-slate-100'
          }`}
        >
          <FolderOpen
            className={`h-3.5 w-3.5 shrink-0 ${
              mode === 'library' ? 'text-cyan-300' : 'text-slate-500'
            }`}
          />
          <span>{t.modes.library}</span>
        </button>
      </div>

      {/* Search History */}
      <div className="px-3 pb-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t.searchHistory}
            className="w-full rounded-lg border border-slate-800/90 bg-[#081122]/80 py-2 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 transition-colors focus:border-cyan-500/40 focus:outline-none"
          />
        </div>
      </div>

      {/* Chat History List */}
      <div className="cylone-scroll flex-1 overflow-y-auto px-2 pb-4">
        {hasAnySessions ? (
          <>
            {renderGroup(t.today, groupedSessions.today)}
            {renderGroup(t.yesterday, groupedSessions.yesterday)}
            {renderGroup(t.previous7Days, groupedSessions.previous7Days)}
            {renderGroup(t.older, groupedSessions.older)}
          </>
        ) : (
          <p className="px-3 py-8 text-center text-xs text-slate-500">
            {searchQuery.trim() ? t.noMatchingChats : t.noChatsYet}
          </p>
        )}
      </div>

      {/* Footer: Preferences & Account */}
      <div className="border-t border-slate-800/80 p-3 space-y-1">
        <button
          type="button"
          onClick={() => {
            onOpenSettings();
            onCloseMobile();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/5 hover:text-slate-100 cursor-pointer"
        >
          <SlidersHorizontal className="h-4 w-4 text-slate-400" />
          <span>{t.settings}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            if (user) onOpenSettings();
            else onOpenAuth();
            onCloseMobile();
          }}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/5 cursor-pointer"
        >
          {user ? (
            <>
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 shrink-0 rounded-full border border-cyan-400/30 object-cover"
                />
              ) : (
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-cyan-500 text-xs font-semibold text-white">
                  {user.name.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium text-slate-100">
                  {user.name}
                </span>
                <span className="block truncate text-[11px] text-slate-500">{user.email}</span>
              </span>
            </>
          ) : (
            <>
              <LogIn className="h-4 w-4 text-cyan-400" />
              <span className="text-xs font-medium text-slate-200">{t.signIn}</span>
            </>
          )}
        </button>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <div
        className={`hidden h-full shrink-0 transition-transform duration-200 md:block ${
          open ? 'w-[272px]' : 'w-0 overflow-hidden'
        }`}
      >
        {sidebarContent}
      </div>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation sidebar"
        >
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}
    </>
  );
}
