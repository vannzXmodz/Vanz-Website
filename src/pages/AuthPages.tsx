import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Database,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { getTranslations } from '../shared/i18n';
import type { AppLanguage } from '../shared/types';

export function AuthPages({ mode }: { mode: 'login' | 'register' }) {
  const {
    user,
    language,
    navigate,
    signInWithGoogle,
    signInWithEmail,
    registerWithEmail,
  } = useAuth();
  const t = getTranslations(language);

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [preferredLang, setPreferredLang] = useState<AppLanguage>(language);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      navigate('/dashboard');
    }
  }, [user, navigate]);

  const handleGoogle = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await signInWithGoogle();
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Please enter your email address and password.');
      return;
    }
    if (mode === 'register' && !displayName.trim()) {
      setError('Please enter your full name.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        await signInWithEmail(email, password);
      } else {
        await registerWithEmail({
          displayName,
          email,
          password,
          language: preferredLang,
        });
      }
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto flex max-w-md flex-col justify-center px-4 py-12 sm:py-16">
      <section className="glass-surface-elevated rounded-3xl p-6 shadow-2xl shadow-violet-950/40 sm:p-8">
        <div className="text-center">
          <h1 className={`text-2xl font-bold text-white ${language === 'km' ? 'font-khmer' : ''}`}>
            {mode === 'login' ? t.authLoginTitle : t.authRegisterTitle}
          </h1>
          <p className={`mt-2 text-xs leading-relaxed text-slate-300 ${language === 'km' ? 'font-khmer' : ''}`}>
            {mode === 'login' ? t.authLoginSubtitle : t.authRegisterSubtitle}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-950/50 px-3.5 py-3 text-xs text-rose-100"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {/* Primary Google Login Card */}
        <div className="mt-6 rounded-2xl border border-violet-400/25 bg-gradient-to-b from-violet-950/40 to-black/30 p-4">
          <button
            type="button"
            onClick={() => void handleGoogle()}
            disabled={submitting}
            className="flex min-h-[48px] w-full items-center justify-center gap-3 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 shadow-lg shadow-violet-950/30 transition-transform hover:bg-slate-100 active:scale-[0.99] disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin text-slate-700" aria-hidden="true" />
            ) : (
              <svg className="h-5 w-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.7 14.8 1 12 1 7.4 1 3.5 3.6 1.6 7.4l3.7 2.8C6.2 7.2 8.9 5 12 5z"
                />
                <path
                  fill="#4285F4"
                  d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.6l3.7 2.9c2.2-2 3.7-5 3.7-8.7z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.3 14.8c-.2-.8-.4-1.6-.4-2.5s.2-1.7.4-2.5L1.6 7C.6 9 0 10.6 0 12.3s.6 3.3 1.6 5.3l3.7-2.8z"
                />
                <path
                  fill="#34A853"
                  d="M12 23.5c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3.1 0-5.8-2.1-6.7-5l-3.7 2.8C3.5 20.9 7.4 23.5 12 23.5z"
                />
              </svg>
            )}
            <span>{t.authGoogleBtn}</span>
          </button>

          <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1">
              <Database className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
              <span>Instant Cloud Database Sync</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
              <span>Verified Google Account</span>
            </span>
          </div>
        </div>

        {/* Collapsible Secondary Email & Password Auth */}
        <div className="mt-5">
          <button
            type="button"
            onClick={() => setShowEmailForm((prev) => !prev)}
            className="flex w-full items-center justify-center gap-1.5 py-2 text-xs font-medium text-slate-400 transition-colors hover:text-slate-200"
          >
            <span>Or use Email &amp; Password</span>
            {showEmailForm ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          {showEmailForm && (
            <form onSubmit={handleSubmit} className="mt-3 space-y-4 border-t border-white/10 pt-4">
              {mode === 'register' && (
                <div>
                  <label htmlFor="auth-name" className="mb-1.5 block text-xs font-medium text-slate-300">
                    {t.authNameLabel}
                  </label>
                  <div className="relative">
                    <UserIcon
                      className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                      aria-hidden="true"
                    />
                    <input
                      id="auth-name"
                      type="text"
                      required
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Sokha Dara"
                      className="min-h-[44px] w-full rounded-xl border border-white/10 bg-black/40 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="mb-1.5 block text-xs font-medium text-slate-300">
                  {t.authEmailLabel}
                </label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="creator@example.com"
                    className="min-h-[44px] w-full rounded-xl border border-white/10 bg-black/40 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="auth-password" className="mb-1.5 block text-xs font-medium text-slate-300">
                  {t.authPasswordLabel}
                </label>
                <div className="relative">
                  <Lock
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                    aria-hidden="true"
                  />
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="min-h-[44px] w-full rounded-xl border border-white/10 bg-black/40 pl-10 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                </div>
              </div>

              {mode === 'register' && (
                <div>
                  <label htmlFor="auth-lang" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Interface Language
                  </label>
                  <select
                    id="auth-lang"
                    value={preferredLang}
                    onChange={(e) => setPreferredLang(e.target.value as AppLanguage)}
                    className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#121022] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
                  >
                    <option value="en">English</option>
                    <option value="km">ភាសាខ្មែរ (Cambodian Khmer)</option>
                  </select>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition-opacity hover:opacity-95 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <>
                    <span>{mode === 'login' ? t.ctaSignIn : 'Create Account'}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          )}
        </div>

        <div className="mt-6 text-center text-xs text-slate-400">
          {mode === 'login' ? (
            <>
              New to the platform?{' '}
              <button
                type="button"
                onClick={() => navigate('/register')}
                className="font-semibold text-sky-300 hover:text-sky-200"
              >
                Create an account
              </button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="font-semibold text-sky-300 hover:text-sky-200"
              >
                Sign in
              </button>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
