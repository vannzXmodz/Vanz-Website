import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Shield,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import {
  listAllUsersFromFirestore,
  savePlatformConfigToFirestore,
} from '../lib/firestoreSync';
import { getTranslations, MODE_LABELS } from '../shared/i18n';
import type { AdminOverviewResponse, AdminUserSummary, DubbingMode } from '../shared/types';
import { formatBytesMb } from '../shared/uploadUtils';
import {
  fetchAdminOverview,
  fetchAuthMe,
  retryAdminJob,
  updateAdminSettings,
} from '../utils/apiClient';

export function AdminDashboardPage() {
  const { isAdmin, language, refreshPlatformSettings } = useAuth();
  const t = getTranslations(language);

  const [data, setData] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const [overview, firestoreUsers] = await Promise.all([
        fetchAdminOverview(),
        listAllUsersFromFirestore().catch(() => [] as AdminUserSummary[]),
      ]);
      const mergedByUid = new Map<string, AdminUserSummary>();
      for (const fu of firestoreUsers) {
        mergedByUid.set(fu.uid, fu);
      }
      for (const bu of overview.users) {
        const existing = mergedByUid.get(bu.uid);
        mergedByUid.set(bu.uid, {
          uid: bu.uid,
          email: bu.email || existing?.email || '',
          displayName: bu.displayName || existing?.displayName || 'Creator',
          projectCount: Math.max(bu.projectCount, existing?.projectCount ?? 0),
          storageBytes: Math.max(bu.storageBytes, existing?.storageBytes ?? 0),
          lastActiveAt: Math.max(bu.lastActiveAt, existing?.lastActiveAt ?? 0),
        });
      }
      const mergedUsers = Array.from(mergedByUid.values()).sort(
        (a, b) => b.lastActiveAt - a.lastActiveAt,
      );
      setData({ ...overview, users: mergedUsers });
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Unable to load admin console.';
      if (/403|access denied|permission/i.test(msg)) {
        try {
          const me = await fetchAuthMe();
          if (me.user && !me.user.isAdmin) {
            msg = `Access denied (HTTP 403): Signed in as ${me.user.email || 'unknown'} (verified: ${me.user.emailVerified ? 'yes' : 'no'}), which is not recognized as an administrator.`;
          }
        } catch {
          // Keep original error message
        }
      }
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!isAdmin) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-16 text-center">
        <div className="glass-surface rounded-2xl p-8">
          <Shield className="mx-auto h-10 w-10 text-amber-300" aria-hidden="true" />
          <h1 className="mt-3 text-xl font-bold text-white">Administrator Access Required</h1>
          <p className="mt-2 text-xs text-slate-300">
            This console is restricted to verified platform administrators.
          </p>
        </div>
      </main>
    );
  }

  const handleToggleMode = async (mode: DubbingMode) => {
    if (!data) return;
    const current = data.platformSettings.enabledModes;
    const exists = current.includes(mode);
    const nextModes = exists
      ? current.filter((m) => m !== mode)
      : [...current, mode];
    if (nextModes.length === 0) return;

    setSavingSettings(true);
    try {
      const updated = await updateAdminSettings({ enabledModes: nextModes });
      await savePlatformConfigToFirestore(updated).catch(() => {});
      setData((prev) => (prev ? { ...prev, platformSettings: updated } : prev));
      await refreshPlatformSettings();
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRetryJob = async (jobId: string) => {
    setRetryingJobId(jobId);
    try {
      await retryAdminJob(jobId);
      await loadData();
    } finally {
      setRetryingJobId(null);
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className={`text-2xl font-bold text-white sm:text-3xl ${language === 'km' ? 'font-khmer' : ''}`}>
            {t.adminHeadline}
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Monitor active workers, user projects, storage usage, failed jobs, and supported translation modes.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-4 text-xs font-semibold text-white hover:bg-white/[0.1]"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh Console</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-5 flex flex-col justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-xs text-rose-100 sm:flex-row sm:items-center"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex min-h-[34px] shrink-0 items-center justify-center rounded-lg border border-rose-300/40 bg-rose-500/20 px-3 text-xs font-semibold text-white hover:bg-rose-500/30"
          >
            Reload Page
          </button>
        </div>
      )}

      {/* System Summary Metrics */}
      <section className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Users</span>
            <Users className="h-4 w-4 text-violet-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-2xl font-bold text-white">
            {loading ? '—' : data?.users.length ?? 0}
          </div>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Worker Queue</span>
            <Cpu className="h-4 w-4 text-sky-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-2xl font-bold text-white">
            {loading ? '—' : `${data?.activeWorkers ?? 0} active / ${data?.queuedWorkers ?? 0} queued`}
          </div>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Total Storage</span>
            <HardDrive className="h-4 w-4 text-emerald-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-2xl font-bold text-white">
            {loading ? '—' : formatBytesMb(data?.storageTotalBytes ?? 0)}
          </div>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Pipeline Errors</span>
            <AlertCircle className="h-4 w-4 text-rose-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-2xl font-bold text-white">
            {loading ? '—' : data?.errors.length ?? 0}
          </div>
        </div>
      </section>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading platform telemetry...</span>
        </div>
      ) : data && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Supported Modes & Integrations Config */}
          <section className="glass-surface-elevated rounded-2xl p-5 lg:col-span-5">
            <h2 className="text-sm font-semibold text-white">Supported Translation Modes</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Enable or disable dubbing modes exposed to creators.
            </p>
            <div className="mt-4 space-y-2">
              {(Object.keys(MODE_LABELS) as DubbingMode[]).map((modeKey) => {
                const enabled = data.platformSettings.enabledModes.includes(modeKey);
                return (
                  <button
                    key={modeKey}
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void handleToggleMode(modeKey)}
                    className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                      enabled
                        ? 'border-sky-400/50 bg-sky-500/15 text-white'
                        : 'border-white/10 bg-black/25 text-slate-400'
                    }`}
                  >
                    <span>{MODE_LABELS[modeKey][language]}</span>
                    <span className="font-mono-tabular font-semibold">
                      {enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-5 space-y-2 border-t border-white/[0.08] pt-4 text-xs text-slate-300">
              <div className="flex items-center justify-between">
                <span>Cloudflare R2 Storage</span>
                <span className={data.r2Configured ? 'text-emerald-300' : 'text-amber-300'}>
                  {data.r2Configured ? 'Configured' : 'Local Fallback'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Supabase PostgreSQL Sync</span>
                <span className={data.supabaseConfigured ? 'text-emerald-300' : 'text-slate-400'}>
                  {data.supabaseConfigured ? 'Connected' : 'Firestore Active'}
                </span>
              </div>
            </div>
          </section>

          {/* Error Management */}
          <section className="glass-surface-elevated rounded-2xl p-5 lg:col-span-7">
            <h2 className="text-sm font-semibold text-white">Error Management &amp; Recovery</h2>
            {data.errors.length === 0 ? (
              <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-200">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                <span>All jobs are healthy with no unresolved pipeline failures.</span>
              </div>
            ) : (
              <div className="mt-4 space-y-2.5">
                {data.errors.map((errItem) => (
                  <div
                    key={errItem.jobId}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-950/25 p-3.5 text-xs sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-white">
                        {errItem.title} · <span className="text-rose-300">{errItem.failedStep}</span>
                      </div>
                      <div className="text-[11px] text-slate-300">{errItem.ownerEmail}</div>
                      <div className="mt-1 text-rose-200">{errItem.message}</div>
                    </div>
                    <button
                      type="button"
                      disabled={retryingJobId === errItem.jobId}
                      onClick={() => void handleRetryJob(errItem.jobId)}
                      className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-slate-950"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry Job</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Users Table */}
          <section className="glass-surface rounded-2xl p-5 lg:col-span-5">
            <h2 className="text-sm font-semibold text-white">Registered Creators</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-slate-400">
                    <th className="py-2 pr-3 font-medium">User</th>
                    <th className="py-2 pr-3 font-medium">Projects</th>
                    <th className="py-2 text-right font-medium">Storage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {data.users.map((u) => (
                    <tr key={u.uid}>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-white">{u.displayName}</div>
                        <div className="text-[11px] text-slate-400">{u.email}</div>
                      </td>
                      <td className="font-mono-tabular py-2.5 pr-3 text-slate-200">{u.projectCount}</td>
                      <td className="font-mono-tabular py-2.5 text-right text-slate-300">
                        {formatBytesMb(u.storageBytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Global Video Jobs Table */}
          <section className="glass-surface rounded-2xl p-5 lg:col-span-7">
            <h2 className="text-sm font-semibold text-white">All Platform Video Jobs</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-slate-400">
                    <th className="py-2 pr-3 font-medium">Project</th>
                    <th className="py-2 pr-3 font-medium">Owner</th>
                    <th className="py-2 pr-3 font-medium">Stage</th>
                    <th className="py-2 text-right font-medium">Progress</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {data.jobs.map((j) => (
                    <tr key={j.jobId}>
                      <td className="py-2.5 pr-3 font-medium text-white">
                        {j.title || j.metadata.filename}
                      </td>
                      <td className="py-2.5 pr-3 text-slate-300">{j.ownerEmail || j.ownerUid}</td>
                      <td className="font-mono-tabular py-2.5 pr-3 text-sky-300">{j.stage}</td>
                      <td className="font-mono-tabular py-2.5 text-right text-slate-200">
                        {j.progress}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
