import {
  AlertCircle,
  CheckCircle2,
  Film,
  FolderOpen,
  HardDrive,
  History,
  Loader2,
  MailCheck,
  Plus,
  Sparkles,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { syncUserStatsToFirestore } from '../lib/firestoreSync';
import { getTranslations, MODE_LABELS } from '../shared/i18n';
import type { DubbingJob, StorageOverviewResponse } from '../shared/types';
import { formatBytesMb } from '../shared/uploadUtils';
import { fetchStorageOverview, fetchUserJobs } from '../utils/apiClient';

interface DashboardPageProps {
  onOpenJob: (job: DubbingJob) => void;
}

export function DashboardPage({ onOpenJob }: DashboardPageProps) {
  const { user, profile, language, navigate, resendVerificationEmail } = useAuth();
  const t = getTranslations(language);

  const [jobs, setJobs] = useState<DubbingJob[]>([]);
  const [storage, setStorage] = useState<StorageOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [verificationSent, setVerificationSent] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      fetchUserJobs().catch(() => [] as DubbingJob[]),
      fetchStorageOverview().catch(() => null),
    ])
      .then(([jobList, storageOverview]) => {
        if (!active) return;
        setJobs(jobList);
        setStorage(storageOverview);
        if (user?.emailVerified) {
          const computedTotalBytes =
            storageOverview?.totalBytes ??
            jobList.reduce((acc, j) => acc + (j.metadata.sizeBytes || 0), 0);
          void syncUserStatsToFirestore(user.uid, jobList.length, computedTotalBytes).catch(
            () => {},
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.uid, user?.emailVerified]);

  const completedCount = jobs.filter((j) => j.stage === 'completed' || Boolean(j.outputVideoUrl)).length;
  const totalBytes = storage?.totalBytes ?? jobs.reduce((acc, j) => acc + (j.metadata.sizeBytes || 0), 0);

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className={`text-2xl font-bold text-white sm:text-3xl ${language === 'km' ? 'font-khmer' : ''}`}>
            {t.dashboardWelcome}
          </h1>
          <p className="mt-1 text-sm text-slate-300">
            {profile?.displayName || user?.email || 'Creator'} · {user?.email}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => navigate('/upload')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2 text-sm font-semibold text-white shadow-md shadow-violet-600/25"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t.dashboardNewProject}</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/translator')}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2 text-sm font-semibold text-white hover:bg-white/[0.1]"
          >
            <Sparkles className="h-4 w-4 text-sky-300" aria-hidden="true" />
            <span>{t.navTranslator}</span>
          </button>
        </div>
      </div>

      {user && !user.emailVerified && (
        <div
          role="status"
          className="mt-6 flex flex-col justify-between gap-3 rounded-2xl border border-amber-400/40 bg-amber-950/35 px-4 py-3 text-xs text-amber-100 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              Your email address is not verified yet. Verify your email to enable Firestore cloud profile sync.
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              void resendVerificationEmail().then(() => setVerificationSent(true)).catch(() => {});
            }}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950"
          >
            <MailCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{verificationSent ? 'Verification Sent' : 'Resend Verification'}</span>
          </button>
        </div>
      )}

      {/* Real Workspace Metrics */}
      <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t.dashboardTotalProjects}</span>
            <Film className="h-4 w-4 text-violet-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-bold text-white">
            {loading ? '—' : jobs.length}
          </div>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t.dashboardCompletedVideos}</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-bold text-white">
            {loading ? '—' : completedCount}
          </div>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>{t.dashboardStorageUsed}</span>
            <HardDrive className="h-4 w-4 text-sky-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-bold text-white">
            {loading ? '—' : formatBytesMb(totalBytes)}
          </div>
        </div>
      </section>

      {/* Quick Workspace Routes */}
      <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <button
          type="button"
          onClick={() => navigate('/history')}
          className="glass-surface flex items-center gap-3.5 rounded-2xl p-4 text-left transition-colors hover:border-violet-400/40"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/20 text-violet-300">
            <History className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <div className="text-sm font-semibold text-white">{t.navHistory}</div>
            <div className="text-xs text-slate-400">Resume or export past projects</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/storage')}
          className="glass-surface flex items-center gap-3.5 rounded-2xl p-4 text-left transition-colors hover:border-sky-400/40"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/20 text-sky-300">
            <FolderOpen className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <div className="text-sm font-semibold text-white">{t.navStorage}</div>
            <div className="text-xs text-slate-400">
              {storage?.r2Configured ? 'Cloudflare R2 Active' : 'Workspace Object Storage'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/editor/subtitles')}
          className="glass-surface flex items-center gap-3.5 rounded-2xl p-4 text-left transition-colors hover:border-violet-400/40"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <div className="text-sm font-semibold text-white">Subtitle &amp; Voice Studio</div>
            <div className="text-xs text-slate-400">Edit Khmer timelines &amp; render MP4</div>
          </div>
        </button>
      </section>

      {/* Recent Video Projects Table */}
      <section className="glass-surface-elevated mt-8 rounded-2xl p-5 sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-white">Recent Translation Projects</h2>
          <button
            type="button"
            onClick={() => navigate('/history')}
            className="text-xs font-medium text-sky-300 hover:text-sky-200"
          >
            View all history →
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading projects...</span>
          </div>
        ) : jobs.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-white/10 bg-black/25 px-5 py-10 text-center">
            <p className="text-sm font-medium text-slate-200">No video projects yet</p>
            <p className="mt-1 text-xs text-slate-400">
              Upload a Chinese MP4, MOV, or WEBM clip or load the sample video to begin dubbing.
            </p>
            <button
              type="button"
              onClick={() => navigate('/upload')}
              className="mt-4 inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2 text-xs font-semibold text-white"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Upload First Video</span>
            </button>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Project</th>
                  <th className="py-2.5 pr-4 font-medium">Mode</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Progress</th>
                  <th className="py-2.5 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {jobs.slice(0, 6).map((item) => (
                  <tr key={item.jobId} className="hover:bg-white/[0.03]">
                    <td className="py-3 pr-4">
                      <div className="font-medium text-white">
                        {item.title || item.metadata.filename}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-slate-400">
                        {formatBytesMb(item.metadata.sizeBytes)} · {item.segments.length} segments
                      </div>
                    </td>
                    <td className="py-3 pr-4 text-slate-300">
                      {MODE_LABELS[item.dubbingMode]?.[language] ?? item.dubbingMode}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={`font-mono-tabular font-medium ${
                          item.stage === 'completed'
                            ? 'text-emerald-300'
                            : item.stage === 'error'
                              ? 'text-rose-300'
                              : 'text-sky-300'
                        }`}
                      >
                        {item.stage}
                      </span>
                    </td>
                    <td className="font-mono-tabular py-3 pr-4 text-slate-200">{item.progress}%</td>
                    <td className="py-3 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          onOpenJob(item);
                          navigate('/translator');
                        }}
                        className="inline-flex min-h-[34px] items-center rounded-lg border border-violet-400/35 bg-violet-500/15 px-3 py-1 text-xs font-semibold text-white hover:bg-violet-500/25"
                      >
                        Open Studio
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
