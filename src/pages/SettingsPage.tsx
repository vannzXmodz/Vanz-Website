import { CheckCircle2, LogOut, Save } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { getTranslations, MODE_LABELS } from '../shared/i18n';
import type { AppLanguage, DubbingMode } from '../shared/types';

export function SettingsPage() {
  const { user, profile, language, updatePreferences, signOutUser } = useAuth();
  const t = getTranslations(language);

  const [displayName, setDisplayName] = useState(profile?.displayName || user?.displayName || '');
  const [preferredLanguage, setPreferredLanguage] = useState<AppLanguage>(language);
  const [defaultMode, setDefaultMode] = useState<DubbingMode>(
    profile?.defaultMode || 'khmer_dub_sub',
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      await updatePreferences({
        displayName: displayName.trim() || 'Creator',
        preferredLanguage,
        defaultMode,
      });
      setSaved(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <h1 className={`text-2xl font-bold text-white sm:text-3xl ${language === 'km' ? 'font-khmer' : ''}`}>
        {t.settingsHeadline}
      </h1>
      <p className="mt-1 text-xs text-slate-400">
        Configure your creator profile, bilingual English/Khmer interface preference, and default dubbing output mode.
      </p>

      <form onSubmit={handleSave} className="glass-surface-elevated mt-6 space-y-5 rounded-2xl p-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="settings-name" className="mb-1.5 block text-xs font-medium text-slate-300">
              Display Name
            </label>
            <input
              id="settings-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="min-h-[42px] w-full rounded-xl border border-white/10 bg-black/40 px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="settings-email" className="mb-1.5 block text-xs font-medium text-slate-300">
              Account Email
            </label>
            <input
              id="settings-email"
              type="email"
              disabled
              value={user?.email || ''}
              className="min-h-[42px] w-full rounded-xl border border-white/10 bg-black/25 px-3 text-sm text-slate-400"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="settings-lang" className="mb-1.5 block text-xs font-medium text-slate-300">
              Interface Language
            </label>
            <select
              id="settings-lang"
              value={preferredLanguage}
              onChange={(e) => setPreferredLanguage(e.target.value as AppLanguage)}
              className="min-h-[42px] w-full rounded-xl border border-white/10 bg-[#121022] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
            >
              <option value="en">English</option>
              <option value="km">ភាសាខ្មែរ (Cambodian Khmer)</option>
            </select>
          </div>

          <div>
            <label htmlFor="settings-mode" className="mb-1.5 block text-xs font-medium text-slate-300">
              Default Dubbing Mode
            </label>
            <select
              id="settings-mode"
              value={defaultMode}
              onChange={(e) => setDefaultMode(e.target.value as DubbingMode)}
              className="min-h-[42px] w-full rounded-xl border border-white/10 bg-[#121022] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
            >
              {(Object.keys(MODE_LABELS) as DubbingMode[]).map((modeKey) => (
                <option key={modeKey} value={modeKey}>
                  {MODE_LABELS[modeKey][preferredLanguage]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] pt-4">
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/15 px-4 text-xs font-semibold text-rose-100 hover:bg-rose-500/25"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span>Sign Out</span>
          </button>

          <div className="flex items-center gap-3">
            {saved && (
              <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                <span>Preferences saved</span>
              </span>
            )}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 text-xs font-semibold text-white"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Saving...' : 'Save Preferences'}</span>
            </button>
          </div>
        </div>
      </form>
    </main>
  );
}
