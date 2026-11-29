import { Cloud, Download, HardDrive, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { getTranslations } from '../shared/i18n';
import type { StorageAssetKind, StorageOverviewResponse } from '../shared/types';
import { formatBytesMb } from '../shared/uploadUtils';
import {
  deleteStorageAsset,
  downloadAssetViaAuthFetch,
  fetchStorageOverview,
  presignR2Download,
  triggerAnchorDownload,
} from '../utils/apiClient';

export function StoragePage() {
  const { language } = useAuth();
  const t = getTranslations(language);

  const [overview, setOverview] = useState<StorageOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterKind, setFilterKind] = useState<'all' | StorageAssetKind>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchStorageOverview();
      setOverview(data);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Unable to load storage inventory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const filteredAssets = useMemo(() => {
    const items = overview?.assets || [];
    if (filterKind === 'all') return items;
    return items.filter((a) => a.assetKind === filterKind);
  }, [overview, filterKind]);

  const handleDownloadAsset = async (asset: NonNullable<StorageOverviewResponse['assets']>[number]) => {
    setBusyId(asset.id);
    setMessage(null);
    try {
      if (overview?.r2Configured && asset.objectKey) {
        try {
          const signed = await presignR2Download(asset.jobId, asset.objectKey, asset.filename);
          triggerAnchorDownload(signed.downloadUrl, asset.filename);
          return;
        } catch {
          // Fall back cleanly to authenticated workspace stream if R2 object is not uploaded yet
        }
      }
      if (asset.downloadUrl) {
        const url = `${asset.downloadUrl}${asset.downloadUrl.includes('?') ? '&' : '?'}download=1`;
        await downloadAssetViaAuthFetch(url, asset.filename);
      } else {
        setMessage('Download link is available only for primary source, TTS clips, and final MP4 outputs.');
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Unable to download asset.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAsset = async (asset: NonNullable<StorageOverviewResponse['assets']>[number]) => {
    setBusyId(asset.id);
    setMessage(null);
    try {
      await deleteStorageAsset(asset.jobId, asset.filename, asset.objectKey);
      await loadOverview();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Unable to remove asset.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className={`text-2xl font-bold text-white sm:text-3xl ${language === 'km' ? 'font-khmer' : ''}`}>
            {t.storageHeadline}
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Manage source Chinese videos, extracted audio, Khmer voice tracks, and rendered MP4 exports.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadOverview()}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-4 text-xs font-semibold text-white hover:bg-white/[0.1]"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh Storage</span>
        </button>
      </div>

      <section className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Storage Backend</span>
            <Cloud className="h-4 w-4 text-sky-300" aria-hidden="true" />
          </div>
          <div className="mt-2 text-lg font-bold text-white">
            {overview?.r2Configured
              ? `Cloudflare R2 (${overview.bucketName})`
              : 'Workspace Object Store'}
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            {overview?.r2Configured
              ? 'Signed R2 upload & download URLs active.'
              : 'Configure R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY & R2_BUCKET_NAME for Cloudflare R2.'}
          </p>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Total Space Used</span>
            <HardDrive className="h-4 w-4 text-violet-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-bold text-white">
            {loading ? '—' : formatBytesMb(overview?.totalBytes ?? 0)}
          </div>
        </div>

        <div className="glass-surface rounded-2xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Stored Assets</span>
            <HardDrive className="h-4 w-4 text-emerald-300" aria-hidden="true" />
          </div>
          <div className="font-mono-tabular mt-2 text-3xl font-bold text-white">
            {loading ? '—' : overview?.assetCount ?? 0}
          </div>
        </div>
      </section>

      {message && (
        <div className="mt-5 rounded-xl border border-amber-400/35 bg-amber-950/35 px-4 py-3 text-xs text-amber-100">
          {message}
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {(['all', 'source', 'audio', 'tts_clip', 'output', 'subtitle'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            onClick={() => setFilterKind(kind)}
            className={`min-h-[36px] rounded-xl px-3.5 text-xs font-medium transition-colors ${
              filterKind === kind
                ? 'bg-violet-600 text-white'
                : 'border border-white/10 bg-white/[0.04] text-slate-300 hover:text-white'
            }`}
          >
            {kind === 'all' ? 'All Files' : kind.replace('_', ' ').toUpperCase()}
          </button>
        ))}
      </div>

      <section className="glass-surface-elevated mt-4 rounded-2xl p-5">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Scanning stored media objects...</span>
          </div>
        ) : filteredAssets.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">
            No stored media objects in this category yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Project</th>
                  <th className="py-2.5 pr-4 font-medium">Type</th>
                  <th className="py-2.5 pr-4 font-medium">Object Key / Filename</th>
                  <th className="py-2.5 pr-4 font-medium">Size</th>
                  <th className="py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredAssets.map((asset) => (
                  <tr key={asset.id} className="hover:bg-white/[0.03]">
                    <td className="py-3 pr-4 font-medium text-white">{asset.projectTitle}</td>
                    <td className="font-mono-tabular py-3 pr-4 text-sky-300">{asset.assetKind}</td>
                    <td className="font-mono-tabular max-w-[280px] truncate py-3 pr-4 text-slate-300">
                      {asset.objectKey}
                    </td>
                    <td className="font-mono-tabular py-3 pr-4 text-slate-300">
                      {formatBytesMb(asset.sizeBytes)}
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {(asset.downloadUrl || overview?.r2Configured) && (
                          <button
                            type="button"
                            disabled={busyId === asset.id}
                            onClick={() => void handleDownloadAsset(asset)}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 text-xs font-medium text-sky-100 hover:bg-sky-500/25"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Download</span>
                          </button>
                        )}
                        {!asset.filename.startsWith('source.') && (
                          <button
                            type="button"
                            disabled={busyId === asset.id}
                            onClick={() => void handleDeleteAsset(asset)}
                            aria-label={`Delete ${asset.filename}`}
                            className="inline-flex min-h-[32px] items-center justify-center rounded-lg border border-white/10 px-2 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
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
