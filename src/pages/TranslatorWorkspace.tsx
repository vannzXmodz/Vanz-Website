import {
  Captions,
  CheckCircle2,
  Download,
  FileText,
  Film,
  HardDrive,
  Languages,
  Loader2,
  RotateCcw,
  Sparkles,
  Upload,
  Video,
} from 'lucide-react';
import { PipelineControlPanel } from '../components/PipelineControlPanel';
import { SubtitleTimeline } from '../components/SubtitleTimeline';
import { UploadCard } from '../components/UploadCard';
import { VideoStudioPlayer } from '../components/VideoStudioPlayer';
import { useAuth } from '../context/AuthContext';
import type {
  AppRoutePath,
  DubbingJob,
  DubbingMode,
  GeminiVoiceName,
  ModelConfig,
  VoiceGender,
} from '../shared/types';
import { formatBytesMb } from '../shared/uploadUtils';
import {
  downloadSubtitleFile,
  type PreparedMp4Download,
  type UploadTransferProgress,
  type UrlImportProgress,
} from '../utils/apiClient';

interface TranslatorWorkspaceProps {
  activeSubRoute: Extract<
    AppRoutePath,
    '/translator' | '/upload' | '/editor/translation' | '/editor/subtitles' | '/preview' | '/export'
  >;
  job: DubbingJob | null;
  currentTime: number;
  onTimeUpdate: (t: number) => void;
  seekTarget: { time: number; seq: number } | null;
  onSeekTo: (t: number) => void;
  previewSource: 'source' | 'output';
  onChangePreviewSource: (src: 'source' | 'output') => void;
  isBusy: boolean;
  isSubmitting: boolean;
  // Upload props
  onFileSelected: (file: File) => void;
  onImportUrl: (url: string) => void;
  onLoadSample: () => void;
  onPauseUpload: () => void;
  onResumeUpload: () => void;
  onRetryUpload: () => void;
  onCancelUpload: () => void;
  onCancelUrlImport: () => void;
  isUploading: boolean;
  isUploadPaused: boolean;
  uploadTransfer: UploadTransferProgress | null;
  hasResumableFile: boolean;
  canResumeUpload: boolean;
  maxUploadBytes: number;
  isImportingUrl: boolean;
  urlImportProgress: UrlImportProgress | null;
  isLoadingSample: boolean;
  uploadError: string | null;
  lastAttemptedUrl: string | null;
  onClearUploadError: () => void;
  // Studio actions
  onResetToUpload: () => void;
  onSelectMode: (mode: DubbingMode) => void;
  onToggleDualSubVoice: (useKhmerVoice: boolean) => void;
  onUpdateVolumes: (orig: number, khmer: number) => void;
  onStartAnalyze: (forceRestart?: boolean) => void;
  onRetryNow: () => void;
  onRetryAllFailed: () => void;
  onCancelProcessing: () => void;
  onRenderMp4: () => void;
  onUpdateModels: (patch: Partial<ModelConfig>) => void;
  onDownloadClick: () => void;
  isDownloadingMp4?: boolean;
  mp4DownloadPercent?: number;
  preparedDownload?: PreparedMp4Download | null;
  mp4DownloadError?: string | null;
  onUpdateSegment: (
    segId: string,
    updates: Partial<{
      startTime: number;
      endTime: number;
      speaker: string;
      gender: VoiceGender;
      voiceName: GeminiVoiceName;
      chineseText: string;
      khmerText: string;
      speed: number;
    }>,
  ) => Promise<void>;
  onRegenerateVoice: (segId: string) => Promise<void>;
  onDeleteSegment: (segId: string) => Promise<void>;
  onAddSegment: (payload: {
    startTime: number;
    endTime: number;
    speaker: string;
    gender: VoiceGender;
    voiceName: GeminiVoiceName;
    chineseText: string;
    khmerText: string;
  }) => Promise<void>;
}

const STUDIO_TABS: Array<{
  path: Extract<
    AppRoutePath,
    '/upload' | '/translator' | '/editor/translation' | '/editor/subtitles' | '/preview' | '/export'
  >;
  labelEn: string;
  labelKm: string;
  icon: typeof Upload;
}> = [
  { path: '/upload', labelEn: 'Video Upload', labelKm: 'ផ្ទុកឡើងវីដេអូ', icon: Upload },
  { path: '/translator', labelEn: 'AI Translator', labelKm: 'ស្ទូឌីយោ AI', icon: Sparkles },
  { path: '/editor/translation', labelEn: 'Translation Editor', labelKm: 'កែការបកប្រែ', icon: Languages },
  { path: '/editor/subtitles', labelEn: 'Subtitle Editor', labelKm: 'កែអក្សររត់', icon: Captions },
  { path: '/preview', labelEn: 'Video Preview', labelKm: 'មើលជាមុន', icon: Film },
  { path: '/export', labelEn: 'Export & Download', labelKm: 'នាំចេញ MP4', icon: Download },
];

export function TranslatorWorkspace(props: TranslatorWorkspaceProps) {
  const { language, navigate } = useAuth();
  const {
    activeSubRoute,
    job,
    isBusy,
    isDownloadingMp4 = false,
    mp4DownloadPercent = 0,
    preparedDownload = null,
    mp4DownloadError = null,
  } = props;

  const canDownloadMp4 = Boolean(job?.outputVideoUrl);

  return (
    <div className="pb-20 md:pb-12">
      {/* Studio Sub-Navigation Bar */}
      <div className="border-b border-white/[0.06] bg-black/35">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 overflow-x-auto px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-1.5">
            {STUDIO_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeSubRoute === tab.path;
              const disabled = tab.path !== '/upload' && !job && tab.path !== '/translator';
              return (
                <button
                  key={tab.path}
                  type="button"
                  disabled={disabled}
                  onClick={() => navigate(tab.path)}
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    isActive
                      ? 'bg-gradient-to-r from-violet-600/80 to-sky-500/80 text-white shadow-sm'
                      : 'text-slate-300 hover:bg-white/[0.06] hover:text-white disabled:opacity-40'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className={language === 'km' ? 'font-khmer' : ''}>
                    {language === 'km' ? tab.labelKm : tab.labelEn}
                  </span>
                </button>
              );
            })}
          </div>

          {job && (
            <div className="hidden items-center gap-2 text-xs text-slate-400 lg:flex">
              <span className="max-w-[200px] truncate font-medium text-slate-200">
                {job.title || job.metadata.filename}
              </span>
              <span className="font-mono-tabular text-sky-300">{job.progress}%</span>
            </div>
          )}
        </div>
      </div>

      {/* /upload or no active job yet -> UploadCard */}
      {activeSubRoute === '/upload' || !job ? (
        <main>
          <UploadCard
            onFileSelected={props.onFileSelected}
            onImportUrl={props.onImportUrl}
            onLoadSample={props.onLoadSample}
            onPauseUpload={props.onPauseUpload}
            onResumeUpload={props.onResumeUpload}
            onRetryUpload={props.onRetryUpload}
            onCancelUpload={props.onCancelUpload}
            onCancelUrlImport={props.onCancelUrlImport}
            isUploading={props.isUploading}
            isUploadPaused={props.isUploadPaused}
            uploadTransfer={props.uploadTransfer}
            hasResumableFile={props.hasResumableFile}
            canResumeUpload={props.canResumeUpload}
            maxUploadBytes={props.maxUploadBytes}
            isImportingUrl={props.isImportingUrl}
            urlImportProgress={props.urlImportProgress}
            isLoadingSample={props.isLoadingSample}
            errorMessage={props.uploadError}
            lastAttemptedUrl={props.lastAttemptedUrl}
            onClearError={props.onClearUploadError}
          />
        </main>
      ) : (
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
          {/* Focused View Header for Sub-Editors */}
          {activeSubRoute === '/editor/translation' && (
            <div className="glass-surface mb-6 flex flex-col justify-between gap-3 rounded-2xl p-4 sm:flex-row sm:items-center">
              <div>
                <h1 className="text-lg font-semibold text-white">
                  Chinese ↔ Khmer Translation Editor
                </h1>
                <p className="text-xs text-slate-300">
                  Review Mandarin transcription, refine natural Cambodian Khmer dialogue, and regenerate individual voices.
                </p>
              </div>
              <button
                type="button"
                onClick={() => navigate('/export')}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0"
              >
                <span>Proceed to Export</span>
              </button>
            </div>
          )}

          {activeSubRoute === '/editor/subtitles' && (
            <div className="glass-surface mb-6 flex flex-col justify-between gap-3 rounded-2xl p-4 sm:flex-row sm:items-center">
              <div>
                <h1 className="text-lg font-semibold text-white">
                  Subtitle Timing &amp; Alignment Editor
                </h1>
                <p className="text-xs text-slate-300">
                  Adjust exact start/end timestamps, prevent overlaps, and download .SRT or .ASS files.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {job.jobId !== 'demo_preview' && (
                  <>
                    <button
                      type="button"
                      onClick={() => void downloadSubtitleFile(job.jobId, 'srt')}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-3.5 text-xs font-semibold text-white hover:bg-white/[0.12]"
                    >
                      <FileText className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                      <span>Download .SRT</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadSubtitleFile(job.jobId, 'ass')}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-3.5 text-xs font-semibold text-white hover:bg-white/[0.12]"
                    >
                      <Captions className="h-3.5 w-3.5 text-violet-300" aria-hidden="true" />
                      <span>Download .ASS</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {activeSubRoute === '/export' ? (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="flex flex-col gap-6 lg:col-span-7">
                <section className="glass-surface-elevated rounded-2xl p-6">
                  <h1 className="text-xl font-bold text-white">Export &amp; Download Center</h1>
                  <p className="mt-1 text-xs text-slate-300">
                    Render your synchronized Khmer voiceover and burned subtitles to MP4, or export standalone subtitle tracks.
                  </p>

                  <dl className="mt-5 grid grid-cols-2 gap-3 rounded-xl border border-white/10 bg-black/30 p-4 text-xs sm:grid-cols-4">
                    <div>
                      <dt className="text-slate-400">Source File</dt>
                      <dd className="mt-1 truncate font-medium text-white">{job.metadata.filename}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Resolution</dt>
                      <dd className="font-mono-tabular mt-1 font-medium text-white">
                        {job.metadata.width}×{job.metadata.height}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Segments</dt>
                      <dd className="font-mono-tabular mt-1 font-medium text-white">
                        {job.segments.length} clips
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">Storage</dt>
                      <dd className="mt-1 inline-flex items-center gap-1 font-medium text-sky-300">
                        <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {job.storageKeys?.provider === 'cloudflare_r2' ? 'Cloudflare R2' : 'Workspace'}
                        </span>
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-6 flex flex-col gap-3">
                    {job.jobId !== 'demo_preview' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={props.onRenderMp4}
                        className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 disabled:opacity-50"
                      >
                        {job.stage === 'rendering' ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <Video className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>
                          {job.stage === 'rendering'
                            ? 'Encoding Final MP4...'
                            : job.outputVideoUrl
                              ? 'Re-Render Final MP4'
                              : 'Render Final MP4'}
                        </span>
                      </button>
                    )}

                    {canDownloadMp4 && (
                      <div className="flex flex-col gap-2">
                        <button
                          type="button"
                          disabled={isDownloadingMp4}
                          onClick={props.onDownloadClick}
                          className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 hover:bg-emerald-400 disabled:opacity-75"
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
                              <span>Download Final Dubbed MP4</span>
                            </>
                          )}
                        </button>

                        {preparedDownload && (
                          <a
                            href={preparedDownload.blobUrl}
                            download={preparedDownload.filename}
                            className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-emerald-400/50 bg-emerald-500/15 px-4 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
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

                    {job.jobId !== 'demo_preview' && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() => void downloadSubtitleFile(job.jobId, 'srt')}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-4 text-xs font-semibold text-white hover:bg-white/[0.1]"
                        >
                          <FileText className="h-4 w-4 text-sky-300" aria-hidden="true" />
                          <span>Export Subtitles (.SRT)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void downloadSubtitleFile(job.jobId, 'ass')}
                          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.05] px-4 text-xs font-semibold text-white hover:bg-white/[0.1]"
                        >
                          <Captions className="h-4 w-4 text-violet-300" aria-hidden="true" />
                          <span>Export Styled Subtitles (.ASS)</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {job.storageKeys?.outputKey && (
                    <div className="mt-5 rounded-xl border border-emerald-500/30 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-100">
                      <div className="flex items-center gap-2 font-semibold">
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                        <span>Output Asset Stored ({formatBytesMb(job.metadata.sizeBytes)})</span>
                      </div>
                      <p className="font-mono-tabular mt-1 truncate text-[11px] text-emerald-200/80">
                        Key: {job.storageKeys.outputKey}
                      </p>
                    </div>
                  )}
                </section>

                <VideoStudioPlayer
                  job={job}
                  currentTime={props.currentTime}
                  onTimeUpdate={props.onTimeUpdate}
                  seekTarget={props.seekTarget}
                  previewSource={props.previewSource}
                  onChangePreviewSource={props.onChangePreviewSource}
                  onUpdateVolumes={props.onUpdateVolumes}
                />
              </div>

              <div className="lg:col-span-5">
                <PipelineControlPanel
                  job={job}
                  isSubmitting={props.isSubmitting}
                  onSelectMode={props.onSelectMode}
                  onToggleDualSubVoice={props.onToggleDualSubVoice}
                  onStartAnalyze={props.onStartAnalyze}
                  onRetryNow={props.onRetryNow}
                  onRetryAllFailed={props.onRetryAllFailed}
                  onCancel={props.onCancelProcessing}
                  onRenderMp4={props.onRenderMp4}
                  onUpdateModels={props.onUpdateModels}
                  onDownloadClick={props.onDownloadClick}
                  isDownloadingMp4={isDownloadingMp4}
                  mp4DownloadPercent={mp4DownloadPercent}
                  preparedDownload={preparedDownload}
                  mp4DownloadError={mp4DownloadError}
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
              <div className="flex flex-col gap-6 lg:col-span-8">
                {activeSubRoute !== '/editor/translation' && (
                  <VideoStudioPlayer
                    job={job}
                    currentTime={props.currentTime}
                    onTimeUpdate={props.onTimeUpdate}
                    seekTarget={props.seekTarget}
                    previewSource={props.previewSource}
                    onChangePreviewSource={props.onChangePreviewSource}
                    onUpdateVolumes={props.onUpdateVolumes}
                  />
                )}

                {activeSubRoute !== '/preview' && (
                  <SubtitleTimeline
                    segments={job.segments}
                    currentTime={props.currentTime}
                    videoDuration={job.metadata.duration}
                    isBusy={isBusy}
                    activeTtsProvider={job.modelConfig.ttsPrimary}
                    onSeekTo={props.onSeekTo}
                    onRetryAllFailed={props.onRetryAllFailed}
                    onUpdateSegment={props.onUpdateSegment}
                    onRegenerateVoice={props.onRegenerateVoice}
                    onDeleteSegment={props.onDeleteSegment}
                    onAddSegment={props.onAddSegment}
                  />
                )}
              </div>

              <div className="lg:sticky lg:top-20 lg:col-span-4">
                <PipelineControlPanel
                  job={job}
                  isSubmitting={props.isSubmitting}
                  onSelectMode={props.onSelectMode}
                  onToggleDualSubVoice={props.onToggleDualSubVoice}
                  onStartAnalyze={props.onStartAnalyze}
                  onRetryNow={props.onRetryNow}
                  onRetryAllFailed={props.onRetryAllFailed}
                  onCancel={props.onCancelProcessing}
                  onRenderMp4={props.onRenderMp4}
                  onUpdateModels={props.onUpdateModels}
                  onDownloadClick={props.onDownloadClick}
                  isDownloadingMp4={isDownloadingMp4}
                  mp4DownloadPercent={mp4DownloadPercent}
                  preparedDownload={preparedDownload}
                  mp4DownloadError={mp4DownloadError}
                />
              </div>
            </div>
          )}
        </main>
      )}

      {/* Compact Mobile Bottom Action Bar */}
      {job && activeSubRoute !== '/upload' && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-[#080710]/90 px-4 py-2.5 backdrop-blur-xl md:hidden">
          <div className="flex items-center gap-2">
            {job.retryState?.waitingForRetry ? (
              <>
                <button
                  type="button"
                  onClick={props.onRetryNow}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-amber-400 text-xs font-semibold text-slate-950"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Retry Now ({job.retryState.remainingSeconds}s)</span>
                </button>
                <button
                  type="button"
                  onClick={props.onCancelProcessing}
                  className="flex min-h-[44px] items-center justify-center rounded-xl border border-white/20 bg-white/10 px-4 text-xs font-semibold text-white"
                >
                  Cancel
                </button>
              </>
            ) : isBusy ? (
              <button
                type="button"
                onClick={props.onCancelProcessing}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-rose-400/40 bg-rose-500/20 text-xs font-semibold text-rose-100"
              >
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{job.progress}% · Cancel</span>
              </button>
            ) : job.stage === 'error' || job.stage === 'cancelled' ? (
              <button
                type="button"
                onClick={props.onRetryNow}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 text-xs font-semibold text-white"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
                <span>Retry Now (Resume)</span>
              </button>
            ) : canDownloadMp4 ? (
              preparedDownload ? (
                <a
                  href={preparedDownload.blobUrl}
                  download={preparedDownload.filename}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-3 text-xs font-semibold text-slate-950"
                >
                  <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    Tap to Save MP4 ({formatBytesMb(preparedDownload.sizeBytes)})
                  </span>
                </a>
              ) : (
                <button
                  type="button"
                  disabled={isDownloadingMp4}
                  onClick={props.onDownloadClick}
                  className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 text-xs font-semibold text-slate-950 disabled:opacity-75"
                >
                  {isDownloadingMp4 ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>
                        {mp4DownloadPercent > 0 ? `Preparing (${mp4DownloadPercent}%)...` : 'Preparing MP4...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>Download MP4</span>
                    </>
                  )}
                </button>
              )
            ) : job.segments.length > 0 ? (
              <button
                type="button"
                onClick={props.onRenderMp4}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 text-xs font-semibold text-white"
              >
                <Video className="h-4 w-4" aria-hidden="true" />
                <span>Render Final MP4</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => props.onStartAnalyze(false)}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 text-xs font-semibold text-white"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>Analyze &amp; Dub to Khmer</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
