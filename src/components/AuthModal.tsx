import { useState, type FormEvent } from 'react';
import { X, Eye, EyeOff, AlertCircle, ArrowRight } from 'lucide-react';
import { CyloneLogo } from './CyloneLogo';
import { loginUserApi, loginWithGoogleApi, registerUserApi } from '../services/api';
import { signInWithGooglePopup } from '../services/googleAuth';
import type { AuthUser, UILanguage } from '../types/cylone';
import { LOCALES } from '../data/locales';

function GoogleGLogo() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className="h-4.5 w-4.5 shrink-0"
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

interface AuthModalProps {
  open: boolean;
  initialMode?: 'login' | 'register';
  uiLanguage: UILanguage;
  onClose: () => void;
  onAuthenticated: (user: AuthUser) => void;
}

const AUTH_ART_URL = '/src/assets/images/cylone_auth_art_1798611151041.jpg';

export function AuthModal({
  open,
  initialMode = 'login',
  uiLanguage,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const t = LOCALES[uiLanguage].auth;
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);

  if (!open) return null;

  const resetError = () => setError(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'register') {
        const { user } = await registerUserApi({ name, email, password });
        onAuthenticated(user);
      } else {
        const { user } = await loginUserApi({ email, password });
        onAuthenticated(user);
      }
      setName('');
      setPassword('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      const googleAccessToken = await signInWithGooglePopup();
      const { user } = await loginWithGoogleApi(googleAccessToken);
      onAuthenticated(user);
      onClose();
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Google sign-in was cancelled. You can try again anytime.');
      } else if (code === 'auth/popup-blocked') {
        setError('Sign-in popup was blocked by your browser. Please allow popups and try again.');
      } else {
        setError(
          err instanceof Error
            ? err.message
            : 'Google sign-in could not be completed. Please try again.'
        );
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  const toggleMode = () => {
    setMode((prev) => (prev === 'login' ? 'register' : 'login'));
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#02050c]/80 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'login' ? t.welcomeBack : t.createAccount}
      onClick={onClose}
    >
      <div
        className="relative grid w-full max-w-[880px] overflow-hidden rounded-2xl border border-slate-700/50 bg-[#081020] shadow-2xl shadow-black/70 md:grid-cols-12"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left editorial glass art panel */}
        <div className="relative hidden overflow-hidden md:col-span-5 md:flex md:flex-col md:justify-between md:p-8">
          {!imageError ? (
            <img
              src={AUTH_ART_URL}
              alt="Cylone.Ai abstract cyclone glass artwork"
              referrerPolicy="no-referrer"
              onError={() => setImageError(true)}
              className="absolute inset-0 h-full w-full object-cover object-center"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-[#061229] via-[#0b1f44] to-[#040812]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#040812] via-[#040812]/55 to-[#040812]/25" />

          <div className="relative z-10">
            <CyloneLogo size={30} showWordmark wordmarkClassName="text-lg" />
          </div>

          <div className="relative z-10 space-y-3">
            <h3 className="font-display text-2xl font-semibold leading-snug text-slate-50 text-balance">
              {t.artHeadline}
            </h3>
            <p className="text-sm leading-relaxed text-slate-300/90">
              {t.artSubtext}
            </p>
          </div>
        </div>

        {/* Right form panel */}
        <div className="relative flex flex-col justify-between p-6 sm:p-9 md:col-span-7">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/6 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>

          <div>
            <div className="mb-6 md:hidden">
              <CyloneLogo size={26} showWordmark wordmarkClassName="text-base" />
            </div>

            <h2 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
              {mode === 'login' ? t.welcomeBack : t.createAccount}
            </h2>
            <p className="mt-1.5 text-sm text-slate-400">
              {mode === 'login' ? t.subtitleLogin : t.subtitleRegister}
            </p>

            <form onSubmit={handleSubmit} className="mt-7 space-y-4">
              {mode === 'register' && (
                <div>
                  <label
                    htmlFor="auth-name"
                    className="mb-1.5 block text-xs font-medium text-slate-300"
                  >
                    {t.nameLabel}
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    required
                    minLength={2}
                    maxLength={60}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      resetError();
                    }}
                    placeholder={t.namePlaceholder}
                    className="w-full rounded-xl border border-slate-700/70 bg-[#050c1a] px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/20"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  {t.emailLabel}
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  maxLength={160}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    resetError();
                  }}
                  placeholder={t.emailPlaceholder}
                  autoComplete="email"
                  className="w-full rounded-xl border border-slate-700/70 bg-[#050c1a] px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/20"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="mb-1.5 block text-xs font-medium text-slate-300"
                >
                  {t.passwordLabel}
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'register' ? 8 : 1}
                    maxLength={128}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      resetError();
                    }}
                    placeholder={t.passwordPlaceholder}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    className="w-full rounded-xl border border-slate-700/70 bg-[#050c1a] py-3 pl-4 pr-11 text-sm text-slate-100 placeholder:text-slate-500 transition-colors focus:border-cyan-400/70 focus:outline-none focus:ring-2 focus:ring-cyan-400/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-400 transition-colors hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading || googleLoading}
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-3 text-sm font-semibold text-white transition-all hover:from-blue-500 hover:to-cyan-400 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 cursor-pointer"
              >
                <span>{loading ? '...' : mode === 'login' ? t.submitLogin : t.submitRegister}</span>
                {!loading && <ArrowRight className="h-4 w-4" />}
              </button>
            </form>

            {/* OR divider */}
            <div className="my-5 flex items-center gap-3" role="separator">
              <div className="h-px flex-1 bg-slate-800/90" />
              <span className="text-[11px] font-medium tracking-wider text-slate-500">
                {t.orDivider}
              </span>
              <div className="h-px flex-1 bg-slate-800/90" />
            </div>

            {/* Official Google Sign-In / Sign-Up button */}
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading || googleLoading}
              className="inline-flex w-full items-center justify-center gap-3 rounded-xl border border-slate-700/80 bg-[#0b1528]/90 px-5 py-3 text-sm font-medium text-slate-100 transition-all hover:border-cyan-400/45 hover:bg-[#101f3a] disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/50 cursor-pointer"
            >
              {googleLoading ? (
                <CyloneLogo size={18} active />
              ) : (
                <GoogleGLogo />
              )}
              <span className="whitespace-nowrap">
                {googleLoading ? '...' : t.continueWithGoogle}
              </span>
            </button>
          </div>

          <div className="mt-6 flex flex-col items-start gap-3 border-t border-slate-800/80 pt-5 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={toggleMode}
              className="text-sm font-medium text-cyan-300 transition-colors hover:text-cyan-200 cursor-pointer"
            >
              {mode === 'login' ? t.switchToRegister : t.switchToLogin}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="text-xs text-slate-400 transition-colors hover:text-slate-200 cursor-pointer"
            >
              {t.continueGuest}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
