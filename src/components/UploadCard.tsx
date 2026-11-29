import {
  AlertCircle,
  Film,
  Link2,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { MAX_VIDEO_SIZE_BYTES, validateVideoUpload } from '../shared/subtitles';
import { formatBytesMb } from '../shared/uploadUtils';
import { classifyAndValidateVideoUrl, IMPORT_ERRORS } from '../shared/videoUrlUtils';
import type { UploadTransferProgress, UrlImportProgress } from '../utils/apiClient';

interface UploadCardProps {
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
  maxUploadBytes?: number;
  isImportingUrl: boolean;
  urlImportProgress: UrlImportProgress | null;
  isLoadingSample: boolean;
  errorMessage: string | null;
  lastAttemptedUrl: string | null;
  onClearError: () => void;
}

export function UploadCard({
  onFileSelected,
  onImportUrl,
  onLoadSample,
  onPauseUpload,
  onResumeUpload,
  onRetryUpload,
  onCancelUpload,
  onCancelUrlImport,
  isUploading,
  isUploadPaused,
  uploadTransfer,
  hasResumableFile,
  canResumeUpload,
  maxUploadBytes = MAX_VIDEO_SIZE_BYTES,
  isImportingUrl,
  urlImportProgress,
  isLoadingSample,
  errorMessage,
  lastAttemptedUrl,
  onClearError,
}: UploadCardProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [videoUrl, setVideoUrl] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const activeError = localError || errorMessage;
  const busy = isUploading || isImportingUrl || isLoadingSample;
  const showUrlFallbackActions = Boolean(activeError && (lastAttemptedUrl || videoUrl.trim()) && !hasResumableFile);
  const showUploadRetryActions = Boolean(activeError && hasResumableFile);
  const maxSizeMb = Math.round(maxUploadBytes / (1024 * 1024));

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    setLocalError(null);
    onClearError();

    const check = validateVideoUpload(file.name, file.size, file.type);
    if (!check.valid) {
      setLocalError(check.error || IMPORT_ERRORS.UNSUPPORTED_FORMAT);
      return;
    }
    onFileSelected(file);
  };

  const triggerUrlImport = (rawInput: string) => {
    setLocalError(null);
    onClearError();
    const check = classifyAndValidateVideoUrl(rawInput);
    if (!check.valid || !check.normalizedUrl) {
      setLocalError(check.error || IMPORT_ERRORS.INVALID_URL);
      return;
    }
    setVideoUrl(check.normalizedUrl);
    onImportUrl(check.normalizedUrl);
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    triggerUrlImport(videoUrl);
  };

  const handleClearUrl = () => {
    setVideoUrl('');
    setLocalError(null);
    onClearError();
  };

  const showUploadProgressPanel = isUploading || isUploadPaused;
  const uploadPercent = uploadTransfer?.percent ?? 0;

  return (
    <section
      aria-labelledby="upload-hero-heading"
      className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12"
    >
      <div className="mb-8 text-center">
        <h1
          id="upload-hero-heading"
          className="mx-auto max-w-3xl text-3xl font-bold tracking-tight text-white [text-wrap:balance] sm:text-5xl"
        >
          Translate &amp; Dub Chinese Videos into Natural Cambodian Khmer
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-slate-300 sm:text-base">
          Upload any Mandarin Chinese drama, reel, or tutorial. Gemini extracts dialogue and speakers,
          translates into natural Khmer, synthesizes native Khmer voices, and exports a synchronized MP4
          while keeping your background music intact.
        </p>
      </div>

      {activeError && (
        <div
          role="alert"
          className="mb-6 rounded-2xl border border-rose-500/40 bg-rose-950/50 px-4 py-3.5 text-sm text-rose-100"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
              <span>{activeError}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss error"
              onClick={() => {
                setLocalError(null);
                onClearError();
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-rose-200 hover:bg-rose-500/20"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {showUploadRetryActions && !busy && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5 pl-6">
              {canResumeUpload && (
                <button
                  type="button"
                  onClick={onResumeUpload}
                  className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-transform active:scale-[0.99]"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Resume Upload</span>
                </button>
              )}
              <button
                type="button"
                onClick={onRetryUpload}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-rose-300/35 bg-white/[0.06] px-4 py-2 text-xs font-semibold text-rose-100 transition-colors hover:bg-white/[0.12]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry Upload</span>
              </button>
              <button
                type="button"
                onClick={onCancelUpload}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-white/15 px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/10"
              >
                <span>Cancel</span>
              </button>
            </div>
          )}

          {showUrlFallbackActions && !busy && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5 pl-6">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-4 py-2 text-xs font-semibold text-white shadow-md shadow-violet-600/25 transition-transform active:scale-[0.99]"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Upload Video</span>
              </button>
              <button
                type="button"
                onClick={() => triggerUrlImport(lastAttemptedUrl || videoUrl)}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-rose-300/35 bg-white/[0.06] px-4 py-2 text-xs font-semibold text-rose-100 transition-colors hover:bg-white/[0.12]"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          )}
        </div>
      )}

      <div id="upload-dropzone" className="glass-surface-elevated rounded-3xl p-5 shadow-2xl shadow-violet-950/40 sm:p-8">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy && !isUploadPaused) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (!busy && !isUploadPaused) handleFiles(e.dataTransfer.files);
          }}
          className={`relative flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-5 py-10 text-center transition-colors sm:py-14 ${
            isDragging
              ? 'border-sky-400 bg-sky-500/10'
              : 'border-violet-400/30 bg-black/25 hover:border-violet-400/55'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
            aria-label="Choose Chinese video file"
            onChange={(e) => {
              handleFiles(e.target.files);
              // Reset input value so selecting the same file again triggers onChange
              e.target.value = '';
            }}
            disabled={busy}
            className="sr-only"
          />

          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/25 to-sky-500/25 border border-violet-400/30 text-sky-300">
            {busy ? (
              <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
            ) : (
              <Upload className="h-7 w-7" aria-hidden="true" />
            )}
          </div>

          <h2 className="text-lg font-semibold text-white sm:text-xl">
            {isUploadPaused
              ? 'Upload Paused'
              : isUploading
                ? uploadTransfer?.phase === 'finalizing'
                  ? 'Validating Video & Extracting Audio...'
                  : 'Uploading Chinese Video (Resumable)...'
                : isLoadingSample
                  ? 'Loading Sample Chinese Video...'
                  : isImportingUrl
                    ? urlImportProgress?.stageLabel || 'Importing Video from URL...'
                    : 'Drag and drop your Chinese video here'}
          </h2>
          <p className="mt-1.5 text-xs text-slate-400 sm:text-sm">
            MP4, MOV, WEBM · Up to {maxSizeMb} MB (resumable chunked upload) · Desktop, iPhone Photos/Files &amp; Android supported
          </p>

          {showUploadProgressPanel && (
            <div className="mt-5 w-full max-w-md">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-slate-300 font-mono-tabular">
                <span>
                  {uploadTransfer
                    ? `${formatBytesMb(uploadTransfer.uploadedBytes)} / ${formatBytesMb(uploadTransfer.totalBytes)}`
                    : 'Preparing upload...'}
                </span>
                <span>{uploadPercent}%</span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-violet-500 to-sky-400 transition-[width] duration-150"
                  style={{ width: `${Math.max(2, uploadPercent)}%` }}
                />
              </div>
              {uploadTransfer && (
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-mono-tabular">
                  <span>
                    {uploadTransfer.speedLabel} · Chunk {uploadTransfer.currentChunk}/{uploadTransfer.totalChunks}
                  </span>
                  <span>{uploadTransfer.etaLabel}</span>
                </div>
              )}

              <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2.5">
                {isUploadPaused ? (
                  <button
                    type="button"
                    onClick={onResumeUpload}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-4 py-1.5 text-xs font-semibold text-white"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Resume Upload</span>
                  </button>
                ) : (
                  uploadTransfer?.phase === 'uploading' && (
                    <button
                      type="button"
                      onClick={onPauseUpload}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.06] px-4 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                    >
                      <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Pause</span>
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={onCancelUpload}
                  className="min-h-[42px] rounded-xl border border-white/15 px-4 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                >
                  Cancel Upload
                </button>
              </div>
            </div>
          )}

          {isImportingUrl && (
            <div className="mt-5 w-full max-w-md">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-slate-300 font-mono-tabular">
                <span className="truncate">{urlImportProgress?.stageLabel || 'Importing video...'}</span>
                <span className="shrink-0">
                  {urlImportProgress?.bytesDownloaded
                    ? urlImportProgress.totalBytes
                      ? `${formatBytesMb(urlImportProgress.bytesDownloaded)} / ${formatBytesMb(urlImportProgress.totalBytes)} · `
                      : `${formatBytesMb(urlImportProgress.bytesDownloaded)} · `
                    : ''}
                  {urlImportProgress?.progress ?? 8}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-violet-500 to-sky-400 transition-[width] duration-200"
                  style={{ width: `${Math.max(6, urlImportProgress?.progress ?? 8)}%` }}
                />
              </div>
              <button
                type="button"
                onClick={onCancelUrlImport}
                className="mt-3 min-h-[42px] rounded-xl border border-white/15 px-4 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
              >
                Cancel Import
              </button>
            </div>
          )}

          {!busy && !isUploadPaused && (
            <div className="mt-6 flex flex-col items-center gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-violet-600 to-sky-500 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-violet-600/25 transition-transform active:scale-[0.99] sm:w-auto"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Select Video File</span>
              </button>

              <button
                type="button"
                onClick={onLoadSample}
                className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-violet-400/35 bg-violet-500/15 px-5 py-2.5 text-sm font-semibold text-violet-100 transition-colors hover:bg-violet-500/25 sm:w-auto"
              >
                <Film className="h-4 w-4 text-sky-300" aria-hidden="true" />
                <span>Load Sample Chinese Video</span>
              </button>
            </div>
          )}
        </div>

        <form noValidate onSubmit={handleUrlSubmit} className="mt-6 border-t border-white/[0.08] pt-5">
          <label
            htmlFor="video-url-input"
            className="mb-2 block text-xs font-medium text-slate-300 sm:text-sm"
          >
            Or import from a direct video URL (MP4, MOV, WEBM) or TikTok link
          </label>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <div className="relative flex-1">
              <Link2
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="video-url-input"
                type="url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
                disabled={busy}
                placeholder="https://example.com/chinese-clip.mp4 or TikTok link"
                className="min-h-[48px] w-full rounded-xl border border-white/10 bg-black/40 pl-10 pr-12 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              {videoUrl.length > 0 && !busy && (
                <button
                  type="button"
                  aria-label="Clear URL"
                  onClick={handleClearUrl}
                  className="absolute right-1.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.06] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/[0.12] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isImportingUrl ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Importing...</span>
                </>
              ) : (
                <span>Import Video</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}


