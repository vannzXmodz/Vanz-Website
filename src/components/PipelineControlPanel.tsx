import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cpu,
  Download,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
  Video,
} from 'lucide-react';
import { useState } from 'react';
import {
  ALLOWED_ANALYSIS_MODELS,
  ALLOWED_TRANSCRIBE_MODELS,
  ALLOWED_TTS_MODELS,
  BUSY_FRIENDLY_MESSAGE,
  getTtsProviderDisplayLabel,
} from '../shared/pipelineUtils';
import type {
  DubbingJob,
  DubbingMode,
  ModelConfig,
  StepStatus,
} from '../shared/types';
import { formatBytesMb } from '../shared/uploadUtils';
import type { PreparedMp4Download } from '../utils/apiClient';

interface PipelineControlPanelProps {
  job: DubbingJob;
  isSubmitting?: boolean;
  onSelectMode: (mode: DubbingMode) => void;
  onToggleDualSubVoice: (useKhmerVoice: boolean) => void;
  onStartAnalyze: (forceRestart?: boolean) => void;
  onRetryNow: () => void;
  onRetryAllFailed?: () => void;
  onCancel: () => void;
  onRenderMp4: () => void;
  onUpdateModels: (patch: Partial<ModelConfig>) => void;
  onDownloadClick?: () => void;
  isDownloadingMp4?: boolean;
  mp4DownloadPercent?: number;
  preparedDownload?: PreparedMp4Download | null;
  mp4DownloadError?: string | null;
}

const DUBBING_MODES: Array<{
  id: DubbingMode;
  code: string;
  title: string;
  description: string;
}> = [
  {
    id: 'khmer_dub',
    code: 'Mode A',
    title: 'Khmer Voice Dubbing',
    description: 'Replace Chinese speech with AI Khmer voices while keeping background audio.',
  },
  {
    id: 'khmer_sub',
    code: 'Mode B',
    title: 'Khmer Subtitles',
    description: 'Keep original video audio and burn Cambodian Khmer subtitles.',
  },
  {
    id: 'khmer_dub_sub',
    code: 'Mode C',
    title: 'Khmer Voice + Subtitles',
    description: 'Synchronized Khmer AI dubbing combined with Cambodian Khmer subtitles.',
  },
  {
    id: 'dual_sub',
    code: 'Mode D',
    title: 'Dual Language',
    description: 'Display both Chinese and Khmer subtitles together.',
  },
];

const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  waiting: 'Waiting',
  processing: 'Processing',
  completed: 'Completed',
  failed: 'Failed',
};

function StepStatusIndicator({ status }: { status: StepStatus }) {
  if (status === 'completed') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{STEP_STATUS_LABEL[status]}</span>
      </span>
    );
  }
  if (status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-300">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
        <span>{STEP_STATUS_LABEL[status]}</span>
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-300">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{STEP_STATUS_LABEL[status]}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{STEP_STATUS_LABEL[status]}</span>
    </span>
  );
}

export function PipelineControlPanel({
  job,
  isSubmitting = false,
  onSelectMode,
  onToggleDualSubVoice,
  onStartAnalyze,
  onRetryNow,
  onRetryAllFailed,
  onCancel,
  onRenderMp4,
  onUpdateModels,
  onDownloadClick,
  isDownloadingMp4 = false,
  mp4DownloadPercent = 0,
  preparedDownload = null,
  mp4DownloadError = null,
}: PipelineControlPanelProps) {
  const [showModelConfig, setShowModelConfig] = useState(false);

  const isAnalyzing =
    job.stage === 'extracting_audio' ||
    job.stage === 'transcribing' ||
    job.stage === 'translating' ||
    job.stage === 'synthesizing_tts' ||
    job.stage === 'syncing_audio';
  const isRendering = job.stage === 'rendering';
  const isBusy = isAnalyzing || isRendering || isSubmitting;

  const waitingForRetry = Boolean(job.retryState?.waitingForRetry);
  const readyVoiceCount = job.segments.filter((s) => s.audioStatus === 'ready').length;
  const failedOrPendingTtsCount = job.segments.filter(
    (s) => s.audioStatus === 'error' || s.audioStatus === 'pending',
  ).length;
  const hasSavedProgress =
    job.segments.length > 0 ||
    Boolean(job.chineseTranscript) ||
    job.steps.some((s) => s.key !== 'upload' && s.status === 'completed');

  const canDownloadMp4 = Boolean(job.outputVideoUrl);

  return (
    <aside className="flex flex-col gap-4">
      {/* Dubbing Mode Selector */}
      <section
        id="section-modes"
        aria-labelledby="modes-heading"
        className="glass-surface rounded-2xl p-4 sm:p-5"
      >
        <h2 id="modes-heading" className="text-sm font-semibold text-white sm:text-base">
          Video Dubbing Mode
        </h2>
        <p className="mt-0.5 text-xs text-slate-400">
          Choose how Khmer voice and subtitles are combined in preview and export.
        </p>

        <div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-1">
          {DUBBING_MODES.map((m) => {
            const active = job.dubbingMode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelectMode(m.id)}
                disabled={isBusy}
                className={`flex min-h-[56px] flex-col items-start rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                  active
                    ? 'border-sky-400/70 bg-gradient-to-r from-violet-600/25 to-sky-500/20 text-white shadow-sm shadow-sky-500/10'
                    : 'border-white/[0.08] bg-white/[0.02] text-slate-300 hover:border-white/20 hover:bg-white/[0.05]'
                } disabled:opacity-60`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white sm:text-sm">
                    {m.code} · {m.title}
                  </span>
                  {active && (
                    <span className="text-[11px] font-medium text-sky-300">Active</span>
                  )}
                </div>
                <span className="mt-1 text-xs leading-snug text-slate-400">
                  {m.description}
                </span>
              </button>
            );
          })}
        </div>

        {job.dubbingMode === 'dual_sub' && (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5">
            <span className="text-xs font-medium text-slate-200">
              Include Khmer AI Voice in Dual Mode
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={job.dualSubUseKhmerVoice}
              onClick={() => onToggleDualSubVoice(!job.dualSubUseKhmerVoice)}
              className={`min-h-[34px] shrink-0 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors ${
                job.dualSubUseKhmerVoice
                  ? 'bg-sky-500 text-white'
                  : 'bg-white/10 text-slate-300 hover:bg-white/15'
              }`}
            >
              {job.dualSubUseKhmerVoice ? 'Khmer Voice On' : 'Original Audio'}
            </button>
          </div>
        )}
      </section>

      {/* AI Processing Pipeline & Export Controls */}
      <section
        id="section-export"
        aria-labelledby="pipeline-heading"
        className="glass-surface-elevated rounded-2xl p-4 sm:p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="pipeline-heading" className="text-sm font-semibold text-white sm:text-base">
            AI Dubbing Pipeline
          </h2>
          {job.segments.length > 0 && (
            <span className="font-mono-tabular text-xs text-slate-400">
              {readyVoiceCount}/{job.segments.length} voices ready
            </span>
          )}
        </div>

        {/* 8-Step Real Pipeline Checklist */}
        <ol className="mt-3.5 flex flex-col gap-1.5" aria-label="8-step pipeline progress">
          {job.steps.map((step, index) => (
            <li
              key={step.key}
              className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition-colors ${
                step.status === 'completed'
                  ? 'border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-100'
                  : step.status === 'processing'
                    ? 'border-sky-400/50 bg-sky-500/10 text-white'
                    : step.status === 'failed'
                      ? 'border-rose-500/50 bg-rose-500/10 text-rose-100'
                      : 'border-white/[0.06] bg-white/[0.02] text-slate-400'
              }`}
            >
              <div className="min-w-0 flex items-center gap-2">
                <span className="font-mono-tabular w-4 shrink-0 text-[11px] text-slate-400">
                  {index + 1}.
                </span>
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">{step.label}</div>
                  {step.detail && (
                    <div className="truncate text-[10px] text-slate-400">{step.detail}</div>
                  )}
                </div>
              </div>
              <div className="shrink-0">
                <StepStatusIndicator status={step.status} />
              </div>
            </li>
          ))}
        </ol>

        {/* Real Progress Bar */}
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-slate-300">{job.statusMessage}</span>
            <span className="font-mono-tabular shrink-0 text-sky-300">{job.progress}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                job.stage === 'error'
                  ? 'bg-rose-500'
                  : job.stage === 'completed'
                    ? 'bg-emerald-400'
                    : 'bg-gradient-to-r from-violet-500 to-sky-400'
              }`}
              style={{ width: `${job.progress}%` }}
            />
          </div>
          {(job.activeModel || job.retryState?.fallbackActive) && (
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-400">
              <span className="truncate">
                Active model:{' '}
                <span className="font-mono-tabular text-slate-200">
                  {job.retryState?.activeModel || job.activeModel}
                </span>
              </span>
              {job.retryState?.fallbackActive && (
                <span className="shrink-0 font-medium text-amber-300">Fallback active</span>
              )}
            </div>
          )}
        </div>

        {/* Auto-Retry Countdown & Clean Error Box */}
        {(waitingForRetry || job.error) && (
          <div
            role="alert"
            className={`mt-3 rounded-xl border p-3 text-xs ${
              waitingForRetry
                ? 'border-amber-400/45 bg-amber-950/35 text-amber-100'
                : 'border-rose-500/45 bg-rose-950/45 text-rose-100'
            }`}
          >
            <div className="flex items-start gap-2">
              <AlertCircle
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  waitingForRetry ? 'text-amber-300' : 'text-rose-400'
                }`}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="leading-relaxed">
                  {job.error || BUSY_FRIENDLY_MESSAGE}
                </p>

                {waitingForRetry && job.retryState && (
                  <div className="font-mono-tabular text-[11px] text-amber-200/90">
                    Retrying in {job.retryState.remainingSeconds}s · Attempt{' '}
                    {job.retryState.attempt}/{job.retryState.maxAttempts} · Model{' '}
                    {job.retryState.activeModel}
                  </div>
                )}

                {waitingForRetry && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={onRetryNow}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-amber-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Retry Now</span>
                    </button>
                    <button
                      type="button"
                      onClick={onCancel}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/15"
                    >
                      <Square className="h-3 w-3" aria-hidden="true" />
                      <span>Cancel</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Primary Action Buttons */}
        <div className="mt-4 flex flex-col gap-2.5">
          {isBusy ? (
            !waitingForRetry && (
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-rose-400/40 bg-rose-500/20 px-4 py-2.5 text-sm font-semibold text-rose-100 transition-colors hover:bg-rose-500/30"
              >
                <Square className="h-4 w-4" aria-hidden="true" />
                <span>Cancel Processing</span>
              </button>
            )
          ) : (
            <>
              {(job.stage === 'error' || job.stage === 'cancelled') && (
                <button
                  type="button"
                  onClick={failedOrPendingTtsCount > 0 && onRetryAllFailed ? onRetryAllFailed : onRetryNow}
                  className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition-opacity hover:opacity-95"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {failedOrPendingTtsCount > 0
                      ? `Retry All Failed Clips (${failedOrPendingTtsCount})`
                      : 'Retry Now (Resume Saved Step)'}
                  </span>
                </button>
              )}

              {job.segments.length > 0 && job.stage !== 'error' && job.stage !== 'cancelled' && (
                <button
                  type="button"
                  onClick={onRenderMp4}
                  className={
                    job.outputVideoUrl
                      ? 'inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-violet-400/40 bg-violet-500/20 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-violet-500/30'
                      : 'inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition-opacity hover:opacity-95'
                  }
                >
                  <Video className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {job.outputVideoUrl ? 'Re-Render Final MP4' : 'Render Final MP4'}
                  </span>
                </button>
              )}

              {job.stage !== 'error' && job.stage !== 'cancelled' && (
                <button
                  type="button"
                  onClick={() => onStartAnalyze(false)}
                  className={
                    job.segments.length > 0
                      ? 'inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/[0.09] sm:text-sm'
                      : 'inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition-opacity hover:opacity-95'
                  }
                >
                  <Sparkles className="h-4 w-4 text-sky-300" aria-hidden="true" />
                  <span>
                    {job.segments.length > 0
                      ? 'Resume / Finish Remaining Voices'
                      : 'Analyze & Dub to Khmer'}
                  </span>
                </button>
              )}

              {hasSavedProgress && (
                <button
                  type="button"
                  onClick={() => onStartAnalyze(true)}
                  className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-transparent px-4 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-white/20 hover:bg-white/[0.04] hover:text-slate-200"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Restart Analysis from Beginning</span>
                </button>
              )}
            </>
          )}

          {canDownloadMp4 && !isRendering && (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={isDownloadingMp4}
                onClick={onDownloadClick}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition-colors hover:bg-emerald-400 disabled:opacity-75"
              >
                {isDownloadingMp4 ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>
                      {mp4DownloadPercent > 0
                        ? `Preparing MP4 (${mp4DownloadPercent}%)...`
                        : 'Preparing MP4...'}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>Download Video (MP4)</span>
                  </>
                )}
              </button>

              {preparedDownload && (
                <a
                  href={preparedDownload.blobUrl}
                  download={preparedDownload.filename}
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-400/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
                >
                  <Download className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Tap to Save {preparedDownload.filename} ({formatBytesMb(preparedDownload.sizeBytes)})
                  </span>
                </a>
              )}

              {mp4DownloadError && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                  {mp4DownloadError}
                </p>
              )}
            </div>
          )}

          {isRendering && (
            <div className="flex items-center justify-center gap-2 py-1 text-xs text-sky-300">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Encoding final MP4 with FFmpeg...</span>
            </div>
          )}

          {job.stage === 'completed' && job.outputVideoUrl && (
            <div className="flex items-center justify-center gap-1.5 text-xs text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {job.downloadedAt
                  ? 'Final MP4 downloaded and ready'
                  : 'Rendered MP4 ready for playback & download'}
              </span>
            </div>
          )}
        </div>

        {/* Collapsible Primary & Fallback AI Model Settings */}
        <div className="mt-4 border-t border-white/10 pt-3">
          <button
            type="button"
            aria-expanded={showModelConfig}
            onClick={() => setShowModelConfig((v) => !v)}
            className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-slate-300 hover:text-white"
          >
            <span className="inline-flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
              <span>AI Model Configuration (Primary &amp; Fallback)</span>
            </span>
            <ChevronDown
              className={`h-4 w-4 transition-transform ${showModelConfig ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>

          {showModelConfig && (
            <div className="mt-3 space-y-2.5 rounded-xl border border-white/10 bg-black/30 p-3 text-xs">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Translation Primary Model</span>
                  <select
                    disabled={isBusy}
                    value={job.modelConfig.analysisPrimary}
                    onChange={(e) => onUpdateModels({ analysisPrimary: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-[#0c0a17] px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-60"
                  >
                    {ALLOWED_ANALYSIS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Translation Fallback Model</span>
                  <select
                    disabled={isBusy}
                    value={job.modelConfig.analysisFallback}
                    onChange={(e) => onUpdateModels({ analysisFallback: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-[#0c0a17] px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-60"
                  >
                    {ALLOWED_ANALYSIS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Speech Transcription Primary</span>
                  <select
                    disabled={isBusy}
                    value={job.modelConfig.transcribePrimary}
                    onChange={(e) => onUpdateModels({ transcribePrimary: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-[#0c0a17] px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-60"
                  >
                    {ALLOWED_TRANSCRIBE_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Speech Transcription Fallback</span>
                  <select
                    disabled={isBusy}
                    value={job.modelConfig.transcribeFallback}
                    onChange={(e) => onUpdateModels({ transcribeFallback: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-[#0c0a17] px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-60"
                  >
                    {ALLOWED_TRANSCRIBE_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Khmer TTS Primary Provider</span>
                  <select
                    disabled={isBusy}
                    value={job.modelConfig.ttsPrimary}
                    onChange={(e) => onUpdateModels({ ttsPrimary: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-[#0c0a17] px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-60"
                  >
                    {ALLOWED_TTS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {getTtsProviderDisplayLabel(m)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Khmer TTS Fallback Provider</span>
                  <select
                    disabled={isBusy}
                    value={job.modelConfig.ttsFallback}
                    onChange={(e) => onUpdateModels({ ttsFallback: e.target.value })}
                    className="w-full rounded-lg border border-white/15 bg-[#0c0a17] px-2.5 py-1.5 text-xs text-white focus:border-sky-400 focus:outline-none disabled:opacity-60"
                  >
                    {ALLOWED_TTS_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {getTtsProviderDisplayLabel(m)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">
                If a primary model returns HTTP 503 or high-demand errors, the pipeline retries
                automatically and switches to the configured fallback model.
              </p>
            </div>
          )}
        </div>
      </section>
    </aside>
  );
}
