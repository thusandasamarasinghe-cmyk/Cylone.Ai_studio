import { useState } from 'react';
import { X, Trash2, LogOut } from 'lucide-react';
import type { AuthUser, ReasoningDepth, ResponseLanguage, UILanguage } from '../types/cylone';
import { LOCALES } from '../data/locales';

interface SettingsModalProps {
  open: boolean;
  uiLanguage: UILanguage;
  responseLanguage: ResponseLanguage;
  reasoning: ReasoningDepth;
  user: AuthUser | null;
  chatCount: number;
  onClose: () => void;
  onResponseLanguageChange: (lang: ResponseLanguage) => void;
  onReasoningChange: (level: ReasoningDepth) => void;
  onClearHistory: () => void;
  onSignOut: () => void;
  onOpenAuth: () => void;
}

export function SettingsModal({
  open,
  uiLanguage,
  responseLanguage,
  reasoning,
  user,
  chatCount,
  onClose,
  onResponseLanguageChange,
  onReasoningChange,
  onClearHistory,
  onSignOut,
  onOpenAuth,
}: SettingsModalProps) {
  const t = LOCALES[uiLanguage];
  const [confirmClear, setConfirmClear] = useState(false);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#02050c]/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t.settings}
      onClick={() => {
        setConfirmClear(false);
        onClose();
      }}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-700/60 bg-[#081122] shadow-2xl shadow-black/60"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800/80 px-6 py-4">
          <h2 className="font-display text-lg font-semibold text-slate-50">{t.settings}</h2>
          <button
            type="button"
            onClick={() => {
              setConfirmClear(false);
              onClose();
            }}
            aria-label="Close"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-100 cursor-pointer"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="space-y-6 p-6">
          {/* AI Response Language */}
          <div>
            <p className="mb-2.5 text-xs font-medium text-slate-300">{t.responseLanguage}</p>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#040812] p-1 border border-slate-800/80">
              {(['auto', 'en', 'si'] as ResponseLanguage[]).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onResponseLanguageChange(opt)}
                  className={`rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap truncate cursor-pointer ${
                    responseLanguage === opt
                      ? 'bg-blue-600/30 text-cyan-200 border border-cyan-400/30'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {t.responseLanguageOptions[opt]}
                </button>
              ))}
            </div>
          </div>

          {/* Reasoning Depth */}
          <div>
            <p className="mb-2.5 text-xs font-medium text-slate-300">{t.reasoningDepth}</p>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[#040812] p-1 border border-slate-800/80">
              {(['low', 'medium', 'high'] as ReasoningDepth[]).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => onReasoningChange(level)}
                  className={`rounded-lg px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    reasoning === level
                      ? 'bg-blue-600/30 text-cyan-200 border border-cyan-400/30'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {t.reasoningOptions[level]}
                </button>
              ))}
            </div>
          </div>

          {/* Account */}
          <div className="border-t border-slate-800/80 pt-5">
            {user ? (
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-100">{user.name}</p>
                  <p className="truncate text-xs text-slate-400">{user.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSignOut();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-white/6 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>{t.signOut}</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-200">{t.guestMode}</p>
                  <p className="text-xs text-slate-400">
                    {chatCount} {chatCount === 1 ? 'conversation' : 'conversations'} saved locally
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAuth();
                  }}
                  className="rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-500 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {t.signIn}
                </button>
              </div>
            )}
          </div>

          {/* Clear History */}
          <div className="border-t border-slate-800/80 pt-5">
            {!confirmClear ? (
              <button
                type="button"
                disabled={chatCount === 0}
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-rose-300 transition-colors hover:bg-rose-500/10 disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t.clearAllHistory}</span>
              </button>
            ) : (
              <div className="space-y-3 rounded-xl border border-rose-500/25 bg-rose-500/8 p-3.5">
                <p className="text-xs text-rose-200">{t.clearHistoryConfirm}</p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/6 cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClearHistory();
                      setConfirmClear(false);
                      onClose();
                    }}
                    className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 cursor-pointer"
                  >
                    {t.confirm}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
