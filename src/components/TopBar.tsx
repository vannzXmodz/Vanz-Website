import { Film, Globe, LogOut, Plus, Shield } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getTranslations } from '../shared/i18n';
import type { AppRoutePath } from '../shared/types';

interface TopBarProps {
  hasActiveJob: boolean;
  isBusy: boolean;
  onNewUpload: () => void;
}

export function TopBar({ hasActiveJob, isBusy, onNewUpload }: TopBarProps) {
  const { user, isAdmin, language, setLanguage, route, navigate, signOutUser } = useAuth();
  const t = getTranslations(language);

  const isPublicPage = route === '/' || route === '/login' || route === '/register';

  const handleLinkClick = (target: AppRoutePath) => {
    navigate(target);
  };

  return (
    <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#07060d]/90 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:gap-6 sm:px-6 md:gap-8">
        {/* Zone 1: Brand Wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate(user ? '/dashboard' : '/');
          }}
          className="flex min-w-0 items-center gap-2.5 text-sm font-semibold tracking-tight text-white sm:text-base"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-sky-500 text-white shadow-sm shadow-violet-500/30">
            <Film className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="truncate">{t.brandName}</span>
        </a>

        {/* Zone 2: 4-5 Concise Single-Line Links */}
        {!user || isPublicPage ? (
          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-6 text-sm font-medium text-slate-300 md:flex"
          >
            <button
              type="button"
              onClick={() => {
                if (route !== '/') {
                  navigate('/');
                  window.setTimeout(() => {
                    document.getElementById('landing-workflow')?.scrollIntoView({ behavior: 'smooth' });
                  }, 120);
                } else {
                  document.getElementById('landing-workflow')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className="whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors hover:text-sky-300"
            >
              {t.navFeatures}
            </button>
            <button
              type="button"
              onClick={() => {
                if (route !== '/') {
                  navigate('/');
                  window.setTimeout(() => {
                    document.getElementById('landing-modes')?.scrollIntoView({ behavior: 'smooth' });
                  }, 120);
                } else {
                  document.getElementById('landing-modes')?.scrollIntoView({ behavior: 'smooth' });
                }
              }}
              className="whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors hover:text-sky-300"
            >
              {t.navModes}
            </button>
            <button
              type="button"
              onClick={() => setLanguage(language === 'en' ? 'km' : 'en')}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded px-1 py-1 text-slate-300 transition-colors hover:text-sky-300"
            >
              <Globe className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
              <span>{t.languageLabel}</span>
            </button>
            {user ? (
              <button
                type="button"
                onClick={() => handleLinkClick('/dashboard')}
                className="whitespace-nowrap shrink-0 rounded px-1 py-1 text-sky-300 transition-colors hover:text-white"
              >
                {t.navDashboard}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleLinkClick('/login')}
                className="whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors hover:text-sky-300"
              >
                {t.ctaSignIn}
              </button>
            )}
          </nav>
        ) : (
          <nav
            aria-label="Workspace navigation"
            className="hidden items-center gap-5 text-sm font-medium text-slate-300 md:flex"
          >
            <button
              type="button"
              onClick={() => handleLinkClick('/dashboard')}
              className={`whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors ${
                route === '/dashboard' ? 'text-sky-300' : 'hover:text-sky-300'
              }`}
            >
              {t.navDashboard}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/translator')}
              className={`whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors ${
                route === '/translator' ||
                route === '/upload' ||
                route === '/editor/translation' ||
                route === '/editor/subtitles' ||
                route === '/preview' ||
                route === '/export'
                  ? 'text-sky-300'
                  : 'hover:text-sky-300'
              }`}
            >
              {t.navTranslator}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/history')}
              className={`whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors ${
                route === '/history' ? 'text-sky-300' : 'hover:text-sky-300'
              }`}
            >
              {t.navHistory}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/storage')}
              className={`whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors ${
                route === '/storage' ? 'text-sky-300' : 'hover:text-sky-300'
              }`}
            >
              {t.navStorage}
            </button>
            {isAdmin ? (
              <button
                type="button"
                onClick={() => handleLinkClick('/admin')}
                className={`inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors ${
                  route === '/admin' ? 'text-amber-300' : 'text-amber-200/80 hover:text-amber-300'
                }`}
              >
                <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.navAdmin}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => handleLinkClick('/settings')}
                className={`whitespace-nowrap shrink-0 rounded px-1 py-1 transition-colors ${
                  route === '/settings' ? 'text-sky-300' : 'hover:text-sky-300'
                }`}
              >
                {t.navSettings}
              </button>
            )}
          </nav>
        )}

        {/* Zone 3: Single Primary Action CTA + compact mobile language switch */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            aria-label="Switch UI language"
            onClick={() => setLanguage(language === 'en' ? 'km' : 'en')}
            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 hover:bg-white/[0.1] md:hidden"
          >
            <Globe className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
            <span>{language === 'en' ? 'ខ្មែរ' : 'EN'}</span>
          </button>

          {user ? (
            hasActiveJob ? (
              <button
                type="button"
                onClick={onNewUpload}
                disabled={isBusy}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 shadow-md shadow-violet-600/25 transition-opacity hover:opacity-95 disabled:opacity-50 sm:px-4 sm:text-sm"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{language === 'km' ? 'វីដេអូថ្មី' : 'New Video'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigate('/upload')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 shadow-md shadow-violet-600/25 transition-opacity hover:opacity-95 sm:px-4 sm:text-sm"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t.ctaGetStarted}</span>
              </button>
            )
          ) : (
            <button
              type="button"
              onClick={() => navigate('/register')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 shadow-md shadow-violet-600/25 transition-opacity hover:opacity-95 sm:px-4 sm:text-sm"
            >
              <span>{t.ctaGetStarted}</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact Mobile Workspace Bar when logged in */}
      {user && !isPublicPage && (
        <div className="border-t border-white/[0.06] bg-black/30 md:hidden">
          <div className="mx-auto flex max-w-7xl items-center gap-2 overflow-x-auto px-4 py-2 text-xs font-medium text-slate-300">
            <button
              type="button"
              onClick={() => handleLinkClick('/dashboard')}
              className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 ${
                route === '/dashboard' ? 'bg-violet-600/30 text-white' : 'hover:text-white'
              }`}
            >
              {t.navDashboard}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/translator')}
              className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 ${
                route === '/translator' || route === '/upload'
                  ? 'bg-violet-600/30 text-white'
                  : 'hover:text-white'
              }`}
            >
              {t.navTranslator}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/history')}
              className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 ${
                route === '/history' ? 'bg-violet-600/30 text-white' : 'hover:text-white'
              }`}
            >
              {t.navHistory}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/storage')}
              className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 ${
                route === '/storage' ? 'bg-violet-600/30 text-white' : 'hover:text-white'
              }`}
            >
              {t.navStorage}
            </button>
            <button
              type="button"
              onClick={() => handleLinkClick('/settings')}
              className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 ${
                route === '/settings' ? 'bg-violet-600/30 text-white' : 'hover:text-white'
              }`}
            >
              {t.navSettings}
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => handleLinkClick('/admin')}
                className={`whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 ${
                  route === '/admin' ? 'bg-amber-500/25 text-amber-200' : 'text-amber-300'
                }`}
              >
                {t.navAdmin}
              </button>
            )}
            <button
              type="button"
              onClick={() => void signOutUser()}
              aria-label="Sign out"
              className="ml-auto inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-lg px-2.5 py-1.5 text-slate-400 hover:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
