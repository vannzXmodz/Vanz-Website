import { getFreshIdToken } from '../lib/firebase';
import type {
  AdminOverviewResponse,
  DubbingJob,
  DubbingMode,
  GeminiVoiceName,
  ModelConfig,
  PlatformSettings,
  StorageOverviewResponse,
  SubtitleSegment,
  VoiceGender,
} from '../shared/types';
import {
  computeUploadSpeedAndEta,
  DEFAULT_UPLOAD_CHUNK_BYTES,
  mapUploadHttpError,
  MIN_UPLOAD_CHUNK_BYTES,
  UPLOAD_ERRORS,
} from '../shared/uploadUtils';

const RAW_ENV_API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/$/, '');

function resolveApiBase(): string {
  if (!RAW_ENV_API_BASE) return '';
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      /^ais-(dev|pre|mob)-/i.test(host) ||
      RAW_ENV_API_BASE === window.location.origin
    ) {
      return '';
    }
    try {
      const parsed = new URL(RAW_ENV_API_BASE);
      if (/\.workers\.dev$/i.test(parsed.hostname)) {
        return '';
      }
    } catch {
      return '';
    }
  }
  return RAW_ENV_API_BASE;
}

export const API_BASE = resolveApiBase();

export function apiUrl(path: string): string {
  if (!path) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}

function normalizeJobMediaUrls(job: DubbingJob): DubbingJob {
  if (!API_BASE) return job;
  return {
    ...job,
    videoUrl: apiUrl(job.videoUrl),
    outputVideoUrl: job.outputVideoUrl ? apiUrl(job.outputVideoUrl) : undefined,
    segments: job.segments.map((seg) => ({
      ...seg,
      audioUrl: seg.audioUrl ? apiUrl(seg.audioUrl) : undefined,
    })),
  };
}

function shouldSendStandardAuthorizationHeader(): boolean {
  if (API_BASE) return true;
  if (typeof window === 'undefined') return true;
  return !/\.run\.app$/i.test(window.location.hostname);
}

export class PreviewSessionExpiredError extends Error {
  isSessionExpired = true;
  constructor(
    message = 'Preview session refreshed on the server. Please reload the page once to reconnect.',
  ) {
    super(message);
    this.name = 'PreviewSessionExpiredError';
  }
}

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  let token = await getFreshIdToken();
  const buildHeaders = (tok: string | null) => {
    const headers = new Headers(init.headers);
    if (tok) {
      headers.set('X-Firebase-Auth', tok);
      if (shouldSendStandardAuthorizationHeader()) {
        headers.set('Authorization', `Bearer ${tok}`);
      }
    }
    return headers;
  };

  const isSameOriginProxy = !API_BASE;
  const maxAttempts = 3;
  let didTokenRefresh = false;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => window.setTimeout(r, 600 * attempt));
    }
    try {
      const res = await fetch(apiUrl(path), {
        ...init,
        headers: buildHeaders(token),
        credentials: isSameOriginProxy ? 'include' : init.credentials ?? 'same-origin',
        redirect: isSameOriginProxy ? 'manual' : init.redirect ?? 'follow',
      });

      if (res.type === 'opaqueredirect' || res.status === 0) {
        throw new PreviewSessionExpiredError();
      }

      if ((res.status === 401 || res.status === 403) && !didTokenRefresh) {
        didTokenRefresh = true;
        const refreshed = await getFreshIdToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          continue;
        }
      }

      const contentType = res.headers.get('content-type') || '';
      if ((res.status === 502 || res.status === 503 || res.status === 504) && contentType.includes('text/html')) {
        lastError = new Error('Server is warming up. Retrying...');
        continue;
      }

      return res;
    } catch (err) {
      if (err instanceof PreviewSessionExpiredError) {
        throw err;
      }
      lastError = err;
    }
  }

  if (lastError instanceof PreviewSessionExpiredError) {
    throw lastError;
  }
  const rawMsg = lastError instanceof Error ? lastError.message : '';
  if (/load failed|failed to fetch|networkerror/i.test(rawMsg)) {
    throw new PreviewSessionExpiredError(
      'Unable to reach the backend server (preview session may have restarted). Please reload the page and try again.',
    );
  }
  throw lastError instanceof Error ? lastError : new Error('Network request failed.');
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : await res.json().catch(() => ({}));

  if (!res.ok) {
    const msg =
      typeof (data as { error?: string }).error === 'string'
        ? (data as { error: string }).error
        : res.status === 401
          ? 'Please sign in to continue.'
          : res.status === 403
            ? 'Access denied (HTTP 403). Please refresh the page and confirm you are signed in with your authorized account.'
            : `Request failed (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export interface UploadConfigInfo {
  maxVideoSizeBytes: number;
  singleRequestLimitBytes: number;
  chunkSizeBytes: number;
  maxConcurrentUploads: number;
  resumableSupported: boolean;
  r2Configured?: boolean;
}

export interface UploadTransferProgress {
  phase: 'initializing' | 'uploading' | 'paused' | 'finalizing' | 'completed' | 'error' | 'cancelled';
  uploadId?: string;
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
  speedLabel: string;
  etaLabel: string;
  chunkSize: number;
  currentChunk: number;
  totalChunks: number;
  resumable: boolean;
}

export class ResumableUploadError extends Error {
  uploadId?: string;
  resumable: boolean;
  isPaused?: boolean;
  isCancelled?: boolean;

  constructor(
    message: string,
    options?: { uploadId?: string; resumable?: boolean; isPaused?: boolean; isCancelled?: boolean },
  ) {
    super(message);
    this.name = 'ResumableUploadError';
    this.uploadId = options?.uploadId;
    this.resumable = Boolean(options?.resumable);
    this.isPaused = options?.isPaused;
    this.isCancelled = options?.isCancelled;
  }
}

export async function fetchUploadConfig(): Promise<UploadConfigInfo> {
  const res = await fetch(apiUrl('/api/uploads/config'));
  return parseJsonResponse<UploadConfigInfo>(res);
}

export async function cancelUploadById(uploadId: string): Promise<void> {
  await authFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(
    () => {},
  );
}

export function createResumableUploader(
  file: File,
  onProgress: (progress: UploadTransferProgress) => void,
  initialUploadId?: string,
): {
  start: () => Promise<DubbingJob>;
  pause: () => void;
  cancel: () => Promise<void>;
  getUploadId: () => string | undefined;
} {
  let uploadId = initialUploadId;
  let chunkSize = DEFAULT_UPLOAD_CHUNK_BYTES;
  let activeXhr: XMLHttpRequest | null = null;
  let paused = false;
  let cancelled = false;
  let cachedToken: string | null = null;
  let cachedTokenAt = 0;

  const getSessionToken = async (forceRefresh = false): Promise<string | null> => {
    if (!forceRefresh && cachedToken && Date.now() - cachedTokenAt < 15 * 60 * 1000) {
      return cachedToken;
    }
    cachedToken = await getFreshIdToken(forceRefresh);
    cachedTokenAt = Date.now();
    return cachedToken;
  };

  const emitProgress = (patch: Partial<UploadTransferProgress> & { uploadedBytes: number }) => {
    const total = file.size;
    const totalChunks = Math.max(1, Math.ceil(total / chunkSize));
    const currentChunk = Math.min(totalChunks, Math.floor(patch.uploadedBytes / chunkSize) + 1);
    const percent =
      patch.phase === 'finalizing'
        ? 98
        : patch.phase === 'completed'
          ? 100
          : Math.min(96, Math.round((patch.uploadedBytes / Math.max(1, total)) * 96));

    onProgress({
      phase: patch.phase ?? 'uploading',
      uploadId,
      percent,
      uploadedBytes: patch.uploadedBytes,
      totalBytes: total,
      speedLabel: patch.speedLabel ?? 'Measuring...',
      etaLabel: patch.etaLabel ?? 'Calculating...',
      chunkSize,
      currentChunk,
      totalChunks,
      resumable: true,
    });
  };

  const sendChunk = async (
    targetUploadId: string,
    offset: number,
    blob: Blob,
    onChunkLoaded: (loadedInChunk: number) => void,
  ): Promise<{ uploadedBytes: number }> => {
    const token = await getSessionToken();
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      activeXhr = xhr;
      xhr.open('POST', apiUrl(`/api/uploads/${encodeURIComponent(targetUploadId)}/chunk`), true);
      xhr.withCredentials = !API_BASE;
      xhr.timeout = 90_000;
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-Chunk-Offset', String(offset));
      if (token) {
        xhr.setRequestHeader('X-Firebase-Auth', token);
        if (shouldSendStandardAuthorizationHeader()) {
          xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        }
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          onChunkLoaded(Math.min(blob.size, event.loaded));
        }
      };

      xhr.onload = () => {
        activeXhr = null;
        let parsed: { uploadedBytes?: number; error?: string; expectedOffset?: number } = {};
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {
          // Proxy HTML/text error
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({ uploadedBytes: parsed.uploadedBytes ?? offset + blob.size });
          return;
        }

        if (xhr.status === 409 && typeof parsed.expectedOffset === 'number') {
          resolve({ uploadedBytes: parsed.expectedOffset });
          return;
        }

        if (xhr.status === 401 || xhr.status === 403) {
          cachedToken = null;
        }

        const mapped = mapUploadHttpError(xhr.status, parsed.error);
        const err = new Error(mapped.message) as Error & {
          httpStatus: number;
          retryable: boolean;
          resumable: boolean;
          shouldShrinkChunk?: boolean;
        };
        err.httpStatus = xhr.status;
        err.retryable = xhr.status === 401 ? true : mapped.retryable;
        err.resumable = mapped.resumable;
        err.shouldShrinkChunk = mapped.shouldShrinkChunk;
        reject(err);
      };

      xhr.onerror = () => {
        activeXhr = null;
        const mapped = mapUploadHttpError(0);
        const err = new Error(mapped.message) as Error & {
          httpStatus: number;
          retryable: boolean;
          resumable: boolean;
        };
        err.httpStatus = 0;
        err.retryable = true;
        err.resumable = true;
        reject(err);
      };

      xhr.ontimeout = () => {
        activeXhr = null;
        const mapped = mapUploadHttpError(408);
        const err = new Error(mapped.message) as Error & {
          httpStatus: number;
          retryable: boolean;
          resumable: boolean;
        };
        err.httpStatus = 408;
        err.retryable = true;
        err.resumable = true;
        reject(err);
      };

      xhr.onabort = () => {
        activeXhr = null;
        if (cancelled) {
          reject(new ResumableUploadError(UPLOAD_ERRORS.CANCELLED, { isCancelled: true }));
        } else if (paused) {
          reject(new ResumableUploadError('Upload paused.', { uploadId, resumable: true, isPaused: true }));
        } else {
          reject(new ResumableUploadError(UPLOAD_ERRORS.NETWORK, { uploadId, resumable: true }));
        }
      };

      xhr.send(blob);
    });
  };

  const queryServerOffset = async (targetId: string): Promise<number | null> => {
    try {
      const res = await authFetch(`/api/uploads/${encodeURIComponent(targetId)}`);
      if (!res.ok) return null;
      const data = (await res.json()) as { uploadedBytes?: number };
      return typeof data.uploadedBytes === 'number' ? data.uploadedBytes : null;
    } catch {
      return null;
    }
  };

  const start = async (): Promise<DubbingJob> => {
    paused = false;
    cancelled = false;
    let offset = 0;

    emitProgress({ phase: 'initializing', uploadedBytes: 0 });

    if (uploadId) {
      const savedOffset = await queryServerOffset(uploadId);
      if (savedOffset !== null) {
        offset = savedOffset;
      } else {
        uploadId = undefined;
      }
    }

    if (!uploadId) {
      const initRes = await authFetch('/api/uploads/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          sizeBytes: file.size,
          mimeType: file.type,
          chunkSize,
        }),
      }).catch((err) => {
        if (err instanceof PreviewSessionExpiredError) {
          throw new ResumableUploadError(err.message, { resumable: false });
        }
        throw new ResumableUploadError(UPLOAD_ERRORS.NETWORK, { resumable: false });
      });

      const initData = (await initRes.json().catch(() => ({}))) as {
        uploadId?: string;
        chunkSize?: number;
        uploadedBytes?: number;
        error?: string;
      };

      if (!initRes.ok || !initData.uploadId) {
        const mapped = mapUploadHttpError(initRes.status, initData.error);
        throw new ResumableUploadError(mapped.message, { resumable: false });
      }

      uploadId = initData.uploadId;
      chunkSize = initData.chunkSize || DEFAULT_UPLOAD_CHUNK_BYTES;
      offset = initData.uploadedBytes ?? 0;
    }

    const sessionStartMs = Date.now();
    const sessionStartOffset = offset;
    emitProgress({ phase: 'uploading', uploadedBytes: offset });

    while (offset < file.size) {
      if (cancelled) {
        throw new ResumableUploadError(UPLOAD_ERRORS.CANCELLED, { isCancelled: true });
      }
      if (paused) {
        emitProgress({ phase: 'paused', uploadedBytes: offset, speedLabel: 'Paused', etaLabel: 'Paused' });
        throw new ResumableUploadError('Upload paused.', { uploadId, resumable: true, isPaused: true });
      }

      const end = Math.min(file.size, offset + chunkSize);
      const chunkBlob = file.slice(offset, end);

      let chunkDone = false;
      let lastErr: unknown;

      for (let attempt = 0; attempt < 3 && !chunkDone; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => window.setTimeout(r, 1000 * Math.pow(2, attempt - 1)));
          if (cancelled || paused) break;
          const serverOffset = await queryServerOffset(uploadId);
          if (serverOffset !== null && serverOffset > offset) {
            offset = serverOffset;
            chunkDone = true;
            break;
          }
        }

        try {
          const chunkStartOffset = offset;
          const res = await sendChunk(uploadId, chunkStartOffset, chunkBlob, (loadedInChunk) => {
            const liveBytes = Math.min(file.size, chunkStartOffset + loadedInChunk);
            const metrics = computeUploadSpeedAndEta(
              liveBytes - sessionStartOffset,
              file.size - sessionStartOffset,
              Date.now() - sessionStartMs,
            );
            emitProgress({
              phase: 'uploading',
              uploadedBytes: liveBytes,
              speedLabel: metrics.speedLabel,
              etaLabel: metrics.etaLabel,
            });
          });
          offset = res.uploadedBytes;
          chunkDone = true;

          const metrics = computeUploadSpeedAndEta(
            offset - sessionStartOffset,
            file.size - sessionStartOffset,
            Date.now() - sessionStartMs,
          );
          emitProgress({
            phase: 'uploading',
            uploadedBytes: offset,
            speedLabel: metrics.speedLabel,
            etaLabel: metrics.etaLabel,
          });
        } catch (err) {
          lastErr = err;
          if (err instanceof ResumableUploadError && (err.isPaused || err.isCancelled)) {
            throw err;
          }
          const typed = err as {
            retryable?: boolean;
            shouldShrinkChunk?: boolean;
          };
          if (typed.shouldShrinkChunk && chunkSize > MIN_UPLOAD_CHUNK_BYTES) {
            chunkSize = Math.max(MIN_UPLOAD_CHUNK_BYTES, Math.floor(chunkSize / 2));
            break;
          }
          if (!typed.retryable) {
            throw new ResumableUploadError(
              err instanceof Error ? err.message : UPLOAD_ERRORS.UNAVAILABLE,
              { uploadId, resumable: false },
            );
          }
        }
      }

      if (!chunkDone && !paused && !cancelled) {
        if (lastErr && (lastErr as { shouldShrinkChunk?: boolean }).shouldShrinkChunk && chunkSize >= MIN_UPLOAD_CHUNK_BYTES) {
          if (end - offset > chunkSize) {
            continue;
          }
        }
        const message = lastErr instanceof Error ? lastErr.message : UPLOAD_ERRORS.NETWORK;
        throw new ResumableUploadError(message, { uploadId, resumable: true });
      }
    }

    emitProgress({
      phase: 'finalizing',
      uploadedBytes: file.size,
      speedLabel: 'Finalizing...',
      etaLabel: 'Finalizing uploaded video...',
    });

    const completeRes = await authFetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
      method: 'POST',
    }).catch(() => {
      throw new ResumableUploadError(UPLOAD_ERRORS.NETWORK, { uploadId, resumable: true });
    });

    const completeData = (await completeRes.json().catch(() => ({}))) as DubbingJob & { error?: string };
    if (!completeRes.ok) {
      const mapped = mapUploadHttpError(completeRes.status, completeData.error);
      throw new ResumableUploadError(mapped.message, { uploadId, resumable: mapped.resumable });
    }

    emitProgress({
      phase: 'completed',
      uploadedBytes: file.size,
      speedLabel: 'Done',
      etaLabel: 'Ready',
    });

    return normalizeJobMediaUrls(completeData);
  };

  const pause = () => {
    paused = true;
    activeXhr?.abort();
  };

  const cancel = async () => {
    cancelled = true;
    activeXhr?.abort();
    if (uploadId) {
      const targetId = uploadId;
      uploadId = undefined;
      await cancelUploadById(targetId);
    }
  };

  return {
    start,
    pause,
    cancel,
    getUploadId: () => uploadId,
  };
}

export async function loadSampleVideoJob(): Promise<DubbingJob> {
  const res = await authFetch('/api/use-sample', { method: 'POST' });
  const job = await parseJsonResponse<DubbingJob>(res);
  return normalizeJobMediaUrls(job);
}

export interface UrlImportProgress {
  importId: string;
  url: string;
  status: 'validating' | 'resolving' | 'downloading' | 'probing' | 'completed' | 'error' | 'cancelled';
  stageLabel: string;
  progress: number;
  bytesDownloaded: number;
  totalBytes?: number;
  error?: string;
  errorCode?: string;
  isTikTokUnsupported?: boolean;
  job?: DubbingJob;
}

export async function importVideoFromUrl(url: string): Promise<DubbingJob> {
  const res = await authFetch('/api/import-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const job = await parseJsonResponse<DubbingJob>(res);
  return normalizeJobMediaUrls(job);
}

export async function startUrlImport(url: string): Promise<UrlImportProgress> {
  const res = await authFetch('/api/import-url/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseJsonResponse<UrlImportProgress>(res);
}

export async function fetchUrlImportStatus(importId: string): Promise<UrlImportProgress> {
  const res = await authFetch(`/api/import-url/${encodeURIComponent(importId)}`);
  const session = await parseJsonResponse<UrlImportProgress>(res);
  if (session.job) {
    session.job = normalizeJobMediaUrls(session.job);
  }
  return session;
}

export async function cancelUrlImport(importId: string): Promise<UrlImportProgress> {
  const res = await authFetch(`/api/import-url/${encodeURIComponent(importId)}/cancel`, {
    method: 'POST',
  });
  return parseJsonResponse<UrlImportProgress>(res);
}

export async function fetchUserJobs(): Promise<DubbingJob[]> {
  const res = await authFetch('/api/jobs');
  const data = await parseJsonResponse<{ jobs: DubbingJob[] }>(res);
  return (data.jobs || []).map(normalizeJobMediaUrls);
}

export async function deleteUserJob(jobId: string): Promise<void> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}

export async function fetchJobState(jobId: string): Promise<DubbingJob> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}`);
  const job = await parseJsonResponse<DubbingJob>(res);
  return normalizeJobMediaUrls(job);
}

export async function startAnalyzeJob(
  jobId: string,
  forceRestart = false,
): Promise<{ started: boolean; alreadyRunning?: boolean; job: DubbingJob }> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ forceRestart }),
  });
  const data = await parseJsonResponse<{ started: boolean; alreadyRunning?: boolean; job: DubbingJob }>(res);
  return { ...data, job: normalizeJobMediaUrls(data.job) };
}

export async function retryFailedTtsJob(
  jobId: string,
): Promise<{ started: boolean; alreadyRunning?: boolean; job: DubbingJob }> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/tts/retry-failed`, {
    method: 'POST',
  });
  const data = await parseJsonResponse<{ started: boolean; alreadyRunning?: boolean; job: DubbingJob }>(res);
  return { ...data, job: normalizeJobMediaUrls(data.job) };
}

export async function retryJobNow(jobId: string): Promise<DubbingJob> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/retry-now`, {
    method: 'POST',
  });
  return normalizeJobMediaUrls(await parseJsonResponse<DubbingJob>(res));
}

export async function cancelJob(jobId: string): Promise<DubbingJob> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  });
  return normalizeJobMediaUrls(await parseJsonResponse<DubbingJob>(res));
}

export async function updateJobModels(
  jobId: string,
  models: Partial<ModelConfig>,
): Promise<DubbingJob> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/models`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(models),
  });
  return normalizeJobMediaUrls(await parseJsonResponse<DubbingJob>(res));
}

export async function updateJobSettings(
  jobId: string,
  settings: Partial<{
    dubbingMode: DubbingMode;
    originalVolume: number;
    khmerVolume: number;
    dualSubUseKhmerVoice: boolean;
    title: string;
  }>,
): Promise<DubbingJob> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  return normalizeJobMediaUrls(await parseJsonResponse<DubbingJob>(res));
}

export async function patchSegment(
  jobId: string,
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
): Promise<{ segment: SubtitleSegment; segments: SubtitleSegment[] }> {
  const res = await authFetch(
    `/api/jobs/${encodeURIComponent(jobId)}/segments/${encodeURIComponent(segId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    },
  );
  const data = await parseJsonResponse<{ segment: SubtitleSegment; segments: SubtitleSegment[] }>(res);
  return {
    ...data,
    segments: data.segments.map((s) => ({ ...s, audioUrl: s.audioUrl ? apiUrl(s.audioUrl) : undefined })),
  };
}

export async function regenerateSegmentVoice(
  jobId: string,
  segId: string,
): Promise<{ segment: SubtitleSegment; segments: SubtitleSegment[]; job?: DubbingJob }> {
  const res = await authFetch(
    `/api/jobs/${encodeURIComponent(jobId)}/segments/${encodeURIComponent(segId)}/tts`,
    { method: 'POST' },
  );
  const data = await parseJsonResponse<{ segment: SubtitleSegment; segments: SubtitleSegment[]; job?: DubbingJob }>(res);
  return {
    ...data,
    segments: data.segments.map((s) => ({ ...s, audioUrl: s.audioUrl ? apiUrl(s.audioUrl) : undefined })),
    job: data.job ? normalizeJobMediaUrls(data.job) : undefined,
  };
}

export async function createManualSegment(
  jobId: string,
  payload: {
    startTime: number;
    endTime: number;
    speaker?: string;
    gender?: VoiceGender;
    voiceName?: GeminiVoiceName;
    chineseText?: string;
    khmerText: string;
  },
): Promise<{ segment: SubtitleSegment; segments: SubtitleSegment[] }> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/segments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonResponse<{ segment: SubtitleSegment; segments: SubtitleSegment[] }>(res);
  return {
    ...data,
    segments: data.segments.map((s) => ({ ...s, audioUrl: s.audioUrl ? apiUrl(s.audioUrl) : undefined })),
  };
}

export async function removeSegment(
  jobId: string,
  segId: string,
): Promise<{ segments: SubtitleSegment[] }> {
  const res = await authFetch(
    `/api/jobs/${encodeURIComponent(jobId)}/segments/${encodeURIComponent(segId)}`,
    { method: 'DELETE' },
  );
  const data = await parseJsonResponse<{ segments: SubtitleSegment[] }>(res);
  return {
    segments: data.segments.map((s) => ({ ...s, audioUrl: s.audioUrl ? apiUrl(s.audioUrl) : undefined })),
  };
}

export async function renderFinalMp4(jobId: string): Promise<DubbingJob> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/render`, {
    method: 'POST',
  });
  return normalizeJobMediaUrls(await parseJsonResponse<DubbingJob>(res));
}

export async function downloadSubtitleFile(jobId: string, fmt: 'srt' | 'ass'): Promise<void> {
  const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/subtitles/${fmt}`);
  if (!res.ok) {
    throw new Error('Failed to export subtitle file.');
  }
  const text = await res.text();
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = `khmer-subtitles-${jobId}.${fmt}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
}

export interface PreparedMp4Download {
  jobId: string;
  blobUrl: string;
  filename: string;
  sizeBytes: number;
}

export function buildDubbedMp4Filename(sourceFilename?: string): string {
  const raw = (sourceFilename || 'video').trim();
  const base = raw.replace(/\.[^.]+$/, '').replace(/["\\/:*?<>|\r\n]+/g, '_').trim() || 'video';
  return `khmer-dubbed-${base}.mp4`;
}

export function triggerAnchorDownload(href: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

export async function markJobDownloadedApi(jobId: string): Promise<DubbingJob | null> {
  try {
    const res = await authFetch(`/api/jobs/${encodeURIComponent(jobId)}/mark-downloaded`, {
      method: 'POST',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { job?: DubbingJob };
    return data.job ? normalizeJobMediaUrls(data.job) : null;
  } catch {
    return null;
  }
}

async function fetchStreamToBlob(
  url: string,
  expectedMimePrefix: string,
  fallbackTotalBytes: number,
  onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void,
): Promise<Blob> {
  const res = await authFetch(url);
  if (!res.ok) {
    let message = `Download failed (HTTP ${res.status}).`;
    try {
      const json = (await res.clone().json()) as { error?: string };
      if (json?.error) message = json.error;
    } catch {
      // Ignore JSON parse errors
    }
    throw new Error(message);
  }

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json')) {
    throw new Error('Server returned an unexpected web page instead of the video file. Please refresh and try again.');
  }

  const headerLen = Number(res.headers.get('content-length') || 0);
  const totalBytes = headerLen > 0 ? headerLen : fallbackTotalBytes;

  if (!res.body) {
    const blob = await res.blob();
    if (blob.size < 256) {
      throw new Error('Downloaded file was empty (0 KB). Please re-render the video and try again.');
    }
    onProgress?.({ percent: 100, loadedBytes: blob.size, totalBytes: blob.size });
    return new Blob([blob], { type: ct || `${expectedMimePrefix}/mp4` });
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loadedBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      const copy = new Uint8Array(value.byteLength);
      copy.set(value);
      chunks.push(copy);
      loadedBytes += value.byteLength;
      if (totalBytes > 0) {
        const percent = Math.min(99, Math.round((loadedBytes / totalBytes) * 100));
        onProgress?.({ percent, loadedBytes, totalBytes });
      } else {
        onProgress?.({ percent: 50, loadedBytes, totalBytes: 0 });
      }
    }
  }

  if (loadedBytes < 256) {
    throw new Error('Downloaded file was empty (0 KB). Please re-render the video and try again.');
  }

  onProgress?.({ percent: 100, loadedBytes, totalBytes: loadedBytes });
  return new Blob(chunks, {
    type: ct.startsWith(expectedMimePrefix) ? ct : 'video/mp4',
  });
}

export async function prepareAndDownloadJobMp4(params: {
  job: DubbingJob;
  onProgress?: (info: { percent: number; loadedBytes: number; totalBytes: number }) => void;
}): Promise<{
  prepared?: PreparedMp4Download;
  directUrl?: string;
  filename: string;
  updatedJob?: DubbingJob | null;
}> {
  const { job, onProgress } = params;
  const fallbackFilename = buildDubbedMp4Filename(job.metadata.filename);

  const targetRes = await authFetch(`/api/jobs/${encodeURIComponent(job.jobId)}/download-target`);
  const target = await parseJsonResponse<{
    filename: string;
    sizeBytes: number;
    r2Url?: string;
    apiPath: string;
  }>(targetRes);

  const filename = target.filename || fallbackFilename;

  // Use direct Cloudflare R2 presigned URL for very large renders (>180 MB) to avoid mobile RAM pressure
  if (target.r2Url && target.sizeBytes > 180 * 1024 * 1024) {
    triggerAnchorDownload(target.r2Url, filename);
    const updatedJob = await markJobDownloadedApi(job.jobId);
    return { directUrl: target.r2Url, filename, updatedJob };
  }

  // Stream through authenticated iframe fetch -> local video/mp4 Blob URL so iOS Safari never hits unauthenticated proxy redirects (output.html Zero KB)
  const blob = await fetchStreamToBlob(
    target.apiPath || `/api/jobs/${encodeURIComponent(job.jobId)}/media/output.mp4?download=1`,
    'video',
    target.sizeBytes,
    onProgress,
  );
  const blobUrl = URL.createObjectURL(blob);
  triggerAnchorDownload(blobUrl, filename);
  const updatedJob = await markJobDownloadedApi(job.jobId);

  return {
    prepared: {
      jobId: job.jobId,
      blobUrl,
      filename,
      sizeBytes: blob.size,
    },
    filename,
    updatedJob,
  };
}

export async function downloadAssetViaAuthFetch(
  url: string,
  filename: string,
): Promise<{ blobUrl: string; sizeBytes: number }> {
  const res = await authFetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${filename} (HTTP ${res.status}).`);
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) {
    throw new Error('Unexpected HTML response while downloading asset. Please refresh and try again.');
  }
  const blob = await res.blob();
  if (blob.size <= 0) {
    throw new Error(`Downloaded ${filename} was empty (0 KB).`);
  }
  const blobUrl = URL.createObjectURL(blob);
  triggerAnchorDownload(blobUrl, filename);
  return { blobUrl, sizeBytes: blob.size };
}

export async function fetchStorageOverview(): Promise<StorageOverviewResponse> {
  const res = await authFetch('/api/storage/overview');
  const data = await parseJsonResponse<StorageOverviewResponse>(res);
  return {
    ...data,
    assets: data.assets.map((asset) => ({
      ...asset,
      downloadUrl: asset.downloadUrl ? apiUrl(asset.downloadUrl) : undefined,
    })),
  };
}

export async function presignR2Download(
  jobId: string,
  objectKey: string,
  filename?: string,
): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
  const res = await authFetch('/api/storage/presign-download', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId, objectKey, filename }),
  });
  return parseJsonResponse<{ downloadUrl: string; expiresInSeconds: number }>(res);
}

export async function deleteStorageAsset(
  jobId: string,
  filename: string,
  objectKey: string,
): Promise<void> {
  const res = await authFetch('/api/storage/object', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId, filename, objectKey }),
  });
  await parseJsonResponse<{ ok: boolean }>(res);
}

export async function fetchAdminOverview(): Promise<AdminOverviewResponse> {
  const res = await authFetch('/api/admin/overview');
  const data = await parseJsonResponse<AdminOverviewResponse>(res);
  return {
    ...data,
    jobs: data.jobs.map(normalizeJobMediaUrls),
  };
}

export async function updateAdminSettings(
  patch: Partial<PlatformSettings>,
): Promise<PlatformSettings> {
  const res = await authFetch('/api/admin/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJsonResponse<PlatformSettings>(res);
}

export async function retryAdminJob(jobId: string): Promise<DubbingJob> {
  const res = await authFetch(`/api/admin/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: 'POST',
  });
  return normalizeJobMediaUrls(await parseJsonResponse<DubbingJob>(res));
}

export async function fetchAuthMe(): Promise<{
  user?: {
    uid: string;
    email: string;
    emailVerified: boolean;
    displayName: string;
    isAdmin: boolean;
  };
}> {
  const res = await authFetch('/api/auth/me');
  return parseJsonResponse(res);
}

export async function syncAuthSession(payload: {
  displayName?: string;
  preferredLanguage?: 'en' | 'km';
  defaultMode?: DubbingMode;
  provider?: string;
}): Promise<void> {
  const res = await authFetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  await parseJsonResponse<{ ok?: boolean; user?: unknown; isAdmin?: boolean }>(res);
}
