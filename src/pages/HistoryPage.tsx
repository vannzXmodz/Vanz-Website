import {
  Download,
  ExternalLink,
  Loader2,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { deleteProjectFromFirestore } from '../lib/firestoreSync';
import { getTranslations, MODE_LABELS } from '../shared/i18n';
import type { DubbingJob } from '../shared/types';
import { formatBytesMb } from '../shared/uploadUtils';
import {
  deleteUserJob,
  fetchUserJobs,
  prepareAndDownloadJobMp4,
  type PreparedMp4Download,
} from '../utils/apiClient';

interface HistoryPageProps {
  onOpenJob: (job: DubbingJob) => void;
}

export function HistoryPage({ onOpenJob }: HistoryPageProps) {
  const { language, navigate } = useAuth();
  const t = getTranslations(language);

  const [jobs, setJobs] = useState<DubbingJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'active' | 'error'>('all');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [preparedByJob, setPreparedByJob] = useState<Record<string, PreparedMp4Download>>({});

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchUserJobs()
      .then((list) => {
        if (active) setJobs(list);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleDownloadJobMp4 = async (item: DubbingJob) => {
    if (downloadingId) return;
    setDownloadingId(item.jobId);
    try {
      const res = await prepareAndDownloadJobMp4({ job: item });
      if (res.prepared) {
        const prepared = res.prepared;
        setPreparedByJob((prev) => ({ ...prev, [item.jobId]: prepared }));
      }
      if (res.updatedJob) {
        const updated = res.updatedJob;
        setJobs((prev) => prev.map((j) => (j.jobId === item.jobId ? updated : j)));
      }
    } catch {
      // Non-fatal
    } finally {
      setDownloadingId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((j) => {
      if (statusFilter === 'completed' && j.stage !== 'completed') return false;
      if (statusFilter === 'error' && j.stage !== 'error' && j.stage !== 'cancelled') return false;
      if (
        statusFilter === 'active' &&
        (j.stage === 'completed' || j.stage === 'error' || j.stage === 'cancelled')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (j.title || '').toLowerCase().includes(q) ||
        j.metadata.filename.toLowerCase().includes(q) ||
        j.jobId.toLowerCase().includes(q)
      );
    });
  }, [jobs, search, statusFilter]);

  const handleDelete = async (jobId: string) => {
    setDeletingId(jobId);
    try {
      await deleteUserJob(jobId);
      await deleteProjectFromFirestore(jobId).catch(() => {});
      setJobs((prev) => prev.filter((j) => j.jobId !== jobId));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className={`text-2xl font-bold text-white sm:text-3xl ${language === 'km' ? 'font-khmer' : ''}`}>
            {t.historyHeadline}
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Open any past video to edit Khmer translations, switch dubbing modes, or export MP4.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate('/upload')}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-4 py-2 text-xs font-semibold text-white"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New Project</span>
        </button>
      </div>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by project title or filename..."
            className="min-h-[42px] w-full rounded-xl border border-white/10 bg-black/40 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          aria-label="Filter history by status"
          className="min-h-[42px] rounded-xl border border-white/10 bg-[#121022] px-3 text-sm text-white focus:border-sky-400 focus:outline-none"
        >
          <option value="all">All Projects ({jobs.length})</option>
          <option value="completed">Completed</option>
          <option value="active">Ready / In Progress</option>
          <option value="error">Failed / Cancelled</option>
        </select>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading translation history...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="glass-surface mt-6 rounded-2xl p-10 text-center">
          <p className="text-sm font-medium text-white">No matching translation projects found.</p>
          <p className="mt-1 text-xs text-slate-400">
            Upload a new Chinese video or adjust your search filter.
          </p>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((item) => (
            <article
              key={item.jobId}
              className="glass-surface flex flex-col justify-between rounded-2xl p-5"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="line-clamp-1 text-sm font-semibold text-white">
                    {item.title || item.metadata.filename}
                  </h2>
                  <span
                    className={`font-mono-tabular shrink-0 text-[11px] font-medium ${
                      item.stage === 'completed'
                        ? 'text-emerald-300'
                        : item.stage === 'error'
                          ? 'text-rose-300'
                          : 'text-sky-300'
                    }`}
                  >
                    {item.progress}%
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {MODE_LABELS[item.dubbingMode]?.[language] ?? item.dubbingMode}
                </p>
                <p className="font-mono-tabular mt-2 text-[11px] text-slate-400">
                  {formatBytesMb(item.metadata.sizeBytes)} · {item.segments.length} segments · {item.stage}
                </p>
                {item.error && (
                  <p className="mt-2 line-clamp-2 text-xs text-rose-300">{item.error}</p>
                )}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.08] pt-3">
                <button
                  type="button"
                  onClick={() => {
                    onOpenJob(item);
                    navigate('/translator');
                  }}
                  className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-violet-600/25 px-3 text-xs font-semibold text-white hover:bg-violet-600/40"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Open Studio</span>
                </button>

                {item.outputVideoUrl &&
                  (preparedByJob[item.jobId] ? (
                    <a
                      href={preparedByJob[item.jobId].blobUrl}
                      download={preparedByJob[item.jobId].filename}
                      aria-label="Save rendered MP4"
                      className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Save</span>
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={downloadingId === item.jobId}
                      onClick={() => void handleDownloadJobMp4(item)}
                      aria-label="Download rendered MP4"
                      className="inline-flex min-h-[36px] items-center justify-center rounded-lg bg-emerald-500/20 px-3 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-60"
                    >
                      {downloadingId === item.jobId ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  ))}

                <button
                  type="button"
                  disabled={deletingId === item.jobId}
                  onClick={() => void handleDelete(item.jobId)}
                  aria-label="Delete project"
                  className="inline-flex min-h-[36px] items-center justify-center rounded-lg border border-white/10 px-2.5 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
