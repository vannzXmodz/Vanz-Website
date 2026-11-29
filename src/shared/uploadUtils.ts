import { MAX_VIDEO_SIZE_BYTES } from './subtitles.ts';

export const DEFAULT_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB chunks (4x below 32 MB proxy limit; auto-shrinks on 413)
export const MIN_UPLOAD_CHUNK_BYTES = 512 * 1024; // 512 KB fallback floor
export const MAX_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB server ceiling per chunk
export const SINGLE_REQUEST_FALLBACK_MAX_BYTES = 25 * 1024 * 1024; // 25 MB single-POST cap
export const MAX_CONCURRENT_UPLOADS = 5;

export const UPLOAD_ERRORS = {
  PAYLOAD_TOO_LARGE:
    'Video is too large for this upload method. Try resumable upload or select a smaller video.',
  TIMEOUT: 'Upload timed out. You can resume or retry.',
  RATE_LIMITED: 'Upload service is busy. Please retry shortly.',
  UNAVAILABLE: 'Upload service temporarily unavailable.',
  NETWORK: 'Connection lost. Your upload can be resumed if supported.',
  CANCELLED: 'Upload cancelled.',
  EXCEEDS_MAX_SIZE: `Video exceeds the ${Math.round(MAX_VIDEO_SIZE_BYTES / (1024 * 1024))} MB limit. Please compress or trim the video first.`,
} as const;

export interface MappedUploadError {
  message: string;
  retryable: boolean;
  resumable: boolean;
  shouldShrinkChunk?: boolean;
}

export function mapUploadHttpError(status: number, serverMessage?: string): MappedUploadError {
  if (status === 413) {
    return {
      message: UPLOAD_ERRORS.PAYLOAD_TOO_LARGE,
      retryable: true,
      resumable: true,
      shouldShrinkChunk: true,
    };
  }
  if (status === 408 || status === 504) {
    return {
      message: UPLOAD_ERRORS.TIMEOUT,
      retryable: true,
      resumable: true,
    };
  }
  if (status === 429) {
    return {
      message: UPLOAD_ERRORS.RATE_LIMITED,
      retryable: true,
      resumable: true,
    };
  }
  if (status === 500 || status === 502 || status === 503) {
    return {
      message: UPLOAD_ERRORS.UNAVAILABLE,
      retryable: true,
      resumable: true,
    };
  }
  if (status === 0) {
    return {
      message: UPLOAD_ERRORS.NETWORK,
      retryable: true,
      resumable: true,
    };
  }
  const cleanServerMsg =
    serverMessage && !serverMessage.trim().startsWith('<') && !serverMessage.trim().startsWith('{')
      ? serverMessage.trim()
      : undefined;

  return {
    message: cleanServerMsg || `Upload could not be completed (HTTP ${status}).`,
    retryable: status >= 500,
    resumable: status >= 500,
  };
}

export function computeUploadChunkPlan(
  totalBytes: number,
  requestedChunkBytes = DEFAULT_UPLOAD_CHUNK_BYTES,
): { chunkSize: number; totalChunks: number } {
  const safeTotal = Math.max(1, Math.floor(totalBytes));
  const clampedChunk = Math.max(
    MIN_UPLOAD_CHUNK_BYTES,
    Math.min(MAX_UPLOAD_CHUNK_BYTES, Math.floor(requestedChunkBytes)),
  );
  return {
    chunkSize: clampedChunk,
    totalChunks: Math.ceil(safeTotal / clampedChunk),
  };
}

export function formatBytesMb(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
}

export function formatUploadSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0.0 MB/s';
  const mbPerSec = bytesPerSec / (1024 * 1024);
  if (mbPerSec >= 0.1) {
    return `${mbPerSec.toFixed(1)} MB/s`;
  }
  const kbPerSec = bytesPerSec / 1024;
  return `${Math.max(1, Math.round(kbPerSec))} KB/s`;
}

export function formatRemainingTime(etaSeconds: number | null): string {
  if (etaSeconds === null || !Number.isFinite(etaSeconds) || etaSeconds < 0) {
    return 'Calculating...';
  }
  const rounded = Math.ceil(etaSeconds);
  if (rounded < 60) {
    return `~${rounded}s left`;
  }
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `~${mins}m ${secs}s left`;
}

export function computeUploadSpeedAndEta(
  uploadedBytes: number,
  totalBytes: number,
  elapsedMs: number,
): {
  bytesPerSec: number;
  speedLabel: string;
  etaSeconds: number | null;
  etaLabel: string;
} {
  if (elapsedMs < 250 || uploadedBytes <= 0) {
    return {
      bytesPerSec: 0,
      speedLabel: 'Measuring...',
      etaSeconds: null,
      etaLabel: 'Calculating...',
    };
  }
  const bytesPerSec = uploadedBytes / (elapsedMs / 1000);
  const remainingBytes = Math.max(0, totalBytes - uploadedBytes);
  const etaSeconds = bytesPerSec > 0 ? remainingBytes / bytesPerSec : null;
  return {
    bytesPerSec,
    speedLabel: formatUploadSpeed(bytesPerSec),
    etaSeconds,
    etaLabel: formatRemainingTime(etaSeconds),
  };
}

export function sanitizeUploadFilename(rawFilename: string): string {
  const base = rawFilename.split(/[/\\]/).pop() || 'uploaded_video.mp4';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.slice(0, 120) || 'uploaded_video.mp4';
}
