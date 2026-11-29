import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { MAX_VIDEO_SIZE_BYTES } from '../shared/subtitles.ts';
import type { DubbingJob } from '../shared/types.ts';
import {
  classifyAndValidateVideoUrl,
  detectVideoContainerFromMagicBytes,
  IMPORT_ERRORS,
  isPrivateOrLoopbackIp,
  isSupportedVideoContentType,
  isTikTokHostname,
  isTikTokWebpageUrl,
  type ImportErrorCode,
  type UrlSourceKind,
} from '../shared/videoUrlUtils.ts';
import { MediaValidationError, validateMediaFileBeforeProbe } from './ffmpeg.ts';
import { createJobFromVideoFile } from './jobManager.ts';

const MAX_REDIRECT_HOPS = 5;
const REQUEST_TIMEOUT_MS = 45_000;
const OEMBED_TIMEOUT_MS = 6_000;
const SESSION_TTL_MS = 15 * 60 * 1000;

export type UrlImportStatus =
  | 'validating'
  | 'resolving'
  | 'downloading'
  | 'probing'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface UrlImportSessionState {
  importId: string;
  url: string;
  status: UrlImportStatus;
  stageLabel: string;
  progress: number;
  bytesDownloaded: number;
  totalBytes?: number;
  error?: string;
  errorCode?: ImportErrorCode;
  isTikTokUnsupported?: boolean;
  job?: DubbingJob;
}

export class UrlImportError extends Error {
  errorCode: ImportErrorCode;
  isTikTokUnsupported: boolean;
  httpStatus: number;

  constructor(
    message: string,
    errorCode: ImportErrorCode,
    options?: { isTikTokUnsupported?: boolean; httpStatus?: number },
  ) {
    super(message);
    this.name = 'UrlImportError';
    this.errorCode = errorCode;
    this.isTikTokUnsupported = Boolean(options?.isTikTokUnsupported);
    this.httpStatus = options?.httpStatus ?? 400;
  }
}

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export interface UrlImportDeps {
  fetchFn?: typeof fetch;
  lookupDns?: (hostname: string) => Promise<DnsLookupAddress[]>;
  createJob?: (
    tempPath: string,
    filename: string,
    opts?: { moveSource?: boolean; ownerUid?: string; ownerEmail?: string },
  ) => Promise<DubbingJob>;
  validateMediaFile?: typeof validateMediaFileBeforeProbe;
  uploadTempDir?: string;
  requestTimeoutMs?: number;
  ownerUid?: string;
  ownerEmail?: string;
}

interface InternalImportSession {
  state: UrlImportSessionState;
  abortController: AbortController;
  updatedAt: number;
}

const sessions = new Map<string, InternalImportSession>();

function pruneExpiredSessions(): void {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, session] of sessions.entries()) {
    if (
      session.updatedAt < cutoff &&
      (session.state.status === 'completed' ||
        session.state.status === 'error' ||
        session.state.status === 'cancelled')
    ) {
      sessions.delete(id);
    }
  }
}

async function defaultLookupDns(hostname: string): Promise<DnsLookupAddress[]> {
  const cleanHost = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(cleanHost)) {
    return [{ address: cleanHost, family: net.isIPv6(cleanHost) ? 6 : 4 }];
  }
  const results = await dns.lookup(cleanHost, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
}

export async function assertPublicDestination(
  rawUrl: string,
  lookupDns: (hostname: string) => Promise<DnsLookupAddress[]> = defaultLookupDns,
): Promise<{ normalizedUrl: string; sourceKind: UrlSourceKind; urlObj: URL }> {
  const checked = classifyAndValidateVideoUrl(rawUrl);
  if (!checked.valid || !checked.normalizedUrl || !checked.sourceKind) {
    throw new UrlImportError(
      checked.error || IMPORT_ERRORS.INVALID_URL,
      checked.errorCode || 'invalid_url',
    );
  }

  const urlObj = new URL(checked.normalizedUrl);
  let resolved: DnsLookupAddress[];
  try {
    resolved = await lookupDns(urlObj.hostname);
  } catch {
    throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
  }

  if (!resolved || resolved.length === 0) {
    throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
  }

  for (const entry of resolved) {
    if (isPrivateOrLoopbackIp(entry.address)) {
      throw new UrlImportError(IMPORT_ERRORS.SSRF_BLOCKED, 'ssrf_blocked');
    }
  }

  return {
    normalizedUrl: checked.normalizedUrl,
    sourceKind: checked.sourceKind,
    urlObj,
  };
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  const message = (err as { message?: string }).message;
  return name === 'AbortError' || message === 'Operation cancelled' || message === 'This operation was aborted';
}

function buildSafeHeaders(): Record<string, string> {
  return {
    'User-Agent': 'ChineseVideoKhmerDubbing/1.0 (+media-importer)',
    Accept: 'video/mp4,video/quicktime,video/webm,application/octet-stream,*/*;q=0.5',
  };
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchFn(url, {
      method: 'GET',
      headers: buildSafeHeaders(),
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new UrlImportError('Import cancelled.', 'cancelled');
    }
    if (timedOut || isAbortError(err)) {
      throw new UrlImportError(IMPORT_ERRORS.NETWORK_ERROR, 'network_error');
    }
    throw new UrlImportError(IMPORT_ERRORS.NETWORK_ERROR, 'network_error');
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

async function fetchFollowingSafeRedirects(
  initialUrl: string,
  deps: {
    fetchFn: typeof fetch;
    lookupDns: (hostname: string) => Promise<DnsLookupAddress[]>;
    signal?: AbortSignal;
    timeoutMs: number;
  },
): Promise<{ response: Response; finalUrl: string; finalUrlObj: URL }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (deps.signal?.aborted) {
      throw new UrlImportError('Import cancelled.', 'cancelled');
    }

    const verified = await assertPublicDestination(currentUrl, deps.lookupDns);
    const response = await fetchWithTimeout(
      deps.fetchFn,
      verified.normalizedUrl,
      deps.signal,
      deps.timeoutMs,
    );

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) {
        throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, verified.normalizedUrl).toString();
      } catch {
        throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
      }
      currentUrl = nextUrl;
      continue;
    }

    return {
      response,
      finalUrl: verified.normalizedUrl,
      finalUrlObj: verified.urlObj,
    };
  }

  throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
}

async function checkTikTokOfficialOEmbed(
  tikTokUrl: string,
  fetchFn: typeof fetch,
  lookupDns: (hostname: string) => Promise<DnsLookupAddress[]>,
  signal?: AbortSignal,
): Promise<'public_webpage' | 'private_or_unavailable' | 'unreachable'> {
  try {
    const oembedUrl = `https://www.tiktok.com/oembed?url=${encodeURIComponent(tikTokUrl)}`;
    await assertPublicDestination(oembedUrl, lookupDns);
    const res = await fetchWithTimeout(fetchFn, oembedUrl, signal, OEMBED_TIMEOUT_MS);
    await res.body?.cancel().catch(() => {});

    if (res.status === 401 || res.status === 403) {
      return 'private_or_unavailable';
    }
    if (res.ok) {
      return 'public_webpage';
    }
    return 'public_webpage';
  } catch (err) {
    if (err instanceof UrlImportError && err.errorCode === 'cancelled') {
      throw err;
    }
    return 'unreachable';
  }
}

function classifyHttpErrorStatus(status: number): UrlImportError {
  if (status === 401 || status === 403) {
    return new UrlImportError(IMPORT_ERRORS.PRIVATE_OR_INACCESSIBLE, 'private_video');
  }
  return new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
}

function deriveSafeFilename(urlObj: URL, detectedExt: '.mp4' | '.mov' | '.webm'): string {
  const rawBase = path.basename(urlObj.pathname).replace(/[^a-zA-Z0-9._-]/g, '_');
  const parsed = path.parse(rawBase || 'imported_video');
  const stem = (parsed.name || 'imported_video').slice(0, 64);
  return `${stem}${detectedExt}`;
}

export async function importVideoFromExternalUrl(
  rawUrl: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (update: Partial<UrlImportSessionState>) => void;
    deps?: UrlImportDeps;
  } = {},
): Promise<DubbingJob> {
  const fetchFn = options.deps?.fetchFn ?? fetch;
  const lookupDns = options.deps?.lookupDns ?? defaultLookupDns;
  const createJob = options.deps?.createJob ?? createJobFromVideoFile;
  const validateMediaFile = options.deps?.validateMediaFile ?? validateMediaFileBeforeProbe;
  const uploadTempDir =
    options.deps?.uploadTempDir ?? path.resolve('/tmp', 'khmerdub-jobs', '_incoming');
  const timeoutMs = options.deps?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  const notify = options.onProgress;

  notify?.({
    status: 'validating',
    stageLabel: 'Validating URL...',
    progress: 5,
  });

  const initial = await assertPublicDestination(rawUrl, lookupDns);

  notify?.({
    status: 'resolving',
    stageLabel:
      initial.sourceKind === 'tiktok'
        ? 'Checking TikTok link and permitted redirects...'
        : 'Resolving link and checking media format...',
    progress: 12,
  });

  let response: Response;
  let finalUrl: string;
  let finalUrlObj: URL;

  try {
    const resolved = await fetchFollowingSafeRedirects(initial.normalizedUrl, {
      fetchFn,
      lookupDns,
      signal: options.signal,
      timeoutMs,
    });
    response = resolved.response;
    finalUrl = resolved.finalUrl;
    finalUrlObj = resolved.finalUrlObj;
  } catch (err) {
    // If initial URL was a TikTok link and direct resolution failed on network/block, still give clear TikTok guidance
    if (
      initial.sourceKind === 'tiktok' &&
      err instanceof UrlImportError &&
      err.errorCode !== 'cancelled' &&
      err.errorCode !== 'ssrf_blocked'
    ) {
      throw new UrlImportError(IMPORT_ERRORS.TIKTOK_UNSUPPORTED, 'tiktok_unsupported', {
        isTikTokUnsupported: true,
      });
    }
    throw err;
  }

  const isTikTokTarget =
    initial.sourceKind === 'tiktok' || isTikTokHostname(finalUrlObj.hostname) || isTikTokWebpageUrl(finalUrlObj);

  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) {
      throw new UrlImportError(IMPORT_ERRORS.PRIVATE_OR_INACCESSIBLE, 'private_video');
    }
    if (isTikTokTarget) {
      const oembedStatus = await checkTikTokOfficialOEmbed(finalUrl, fetchFn, lookupDns, options.signal);
      if (oembedStatus === 'private_or_unavailable') {
        throw new UrlImportError(IMPORT_ERRORS.PRIVATE_OR_INACCESSIBLE, 'private_video');
      }
      throw new UrlImportError(IMPORT_ERRORS.TIKTOK_UNSUPPORTED, 'tiktok_unsupported', {
        isTikTokUnsupported: true,
      });
    }
    throw classifyHttpErrorStatus(response.status);
  }

  const contentType = response.headers.get('content-type');
  if (!isSupportedVideoContentType(contentType)) {
    await response.body.cancel().catch(() => {});
    if (isTikTokTarget) {
      const oembedStatus = await checkTikTokOfficialOEmbed(finalUrl, fetchFn, lookupDns, options.signal);
      if (oembedStatus === 'private_or_unavailable') {
        throw new UrlImportError(IMPORT_ERRORS.PRIVATE_OR_INACCESSIBLE, 'private_video');
      }
      throw new UrlImportError(IMPORT_ERRORS.TIKTOK_UNSUPPORTED, 'tiktok_unsupported', {
        isTikTokUnsupported: true,
      });
    }
    throw new UrlImportError(IMPORT_ERRORS.UNSUPPORTED_FORMAT, 'unsupported_format');
  }

  // Even if Content-Type was missing/generic, never assume a TikTok webpage URL is a direct video stream
  // unless an explicit video/* MIME header was returned
  if (isTikTokTarget && (!contentType || !contentType.toLowerCase().startsWith('video/'))) {
    // Peek first chunk safely or handle TikTok webpage immediately
    if (isTikTokWebpageUrl(finalUrlObj)) {
      await response.body.cancel().catch(() => {});
      const oembedStatus = await checkTikTokOfficialOEmbed(finalUrl, fetchFn, lookupDns, options.signal);
      if (oembedStatus === 'private_or_unavailable') {
        throw new UrlImportError(IMPORT_ERRORS.PRIVATE_OR_INACCESSIBLE, 'private_video');
      }
      throw new UrlImportError(IMPORT_ERRORS.TIKTOK_UNSUPPORTED, 'tiktok_unsupported', {
        isTikTokUnsupported: true,
      });
    }
  }

  const contentLengthHeader = Number(response.headers.get('content-length') || 0);
  const totalBytes = Number.isFinite(contentLengthHeader) && contentLengthHeader > 0 ? contentLengthHeader : undefined;
  if (totalBytes && totalBytes > MAX_VIDEO_SIZE_BYTES) {
    await response.body.cancel().catch(() => {});
    throw new UrlImportError(IMPORT_ERRORS.FILE_TOO_LARGE, 'file_too_large');
  }

  await fsp.mkdir(uploadTempDir, { recursive: true });
  const tempPath = path.join(
    uploadTempDir,
    `url_${Date.now()}_${crypto.randomUUID().slice(0, 8)}.part`,
  );

  let detectedExt: '.mp4' | '.mov' | '.webm' = '.mp4';
  let downloaded = 0;
  let headerValidated = false;
  let initialBuffer = Buffer.alloc(0);
  const fileStream = fs.createWriteStream(tempPath, { mode: 0o644 });
  const reader = response.body.getReader();

  try {
    notify?.({
      status: 'downloading',
      stageLabel: 'Downloading media...',
      progress: 18,
      bytesDownloaded: 0,
      totalBytes,
    });

    while (true) {
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new UrlImportError('Import cancelled.', 'cancelled');
      }

      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const chunk = Buffer.from(value);
      downloaded += chunk.byteLength;

      if (downloaded > MAX_VIDEO_SIZE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new UrlImportError(IMPORT_ERRORS.FILE_TOO_LARGE, 'file_too_large');
      }

      if (!headerValidated) {
        initialBuffer = Buffer.concat([initialBuffer, chunk]);
        if (initialBuffer.length >= 64) {
          const magic = detectVideoContainerFromMagicBytes(initialBuffer);
          if (!magic.valid || !magic.ext) {
            await reader.cancel().catch(() => {});
            if (isTikTokTarget) {
              throw new UrlImportError(IMPORT_ERRORS.TIKTOK_UNSUPPORTED, 'tiktok_unsupported', {
                isTikTokUnsupported: true,
              });
            }
            throw new UrlImportError(IMPORT_ERRORS.UNSUPPORTED_FORMAT, 'unsupported_format');
          }
          detectedExt = magic.ext;
          headerValidated = true;
        }
      }

      await new Promise<void>((resolve, reject) => {
        const canContinue = fileStream.write(chunk, (writeErr) => {
          if (writeErr) reject(writeErr);
        });
        if (canContinue) resolve();
        else fileStream.once('drain', resolve);
      });

      const dlPercent = totalBytes
        ? Math.min(88, 18 + Math.round((downloaded / totalBytes) * 70))
        : Math.min(85, 22 + Math.round(Math.log10(1 + downloaded / (1024 * 1024)) * 35));

      notify?.({
        status: 'downloading',
        stageLabel: 'Downloading video...',
        progress: dlPercent,
        bytesDownloaded: downloaded,
        totalBytes,
      });
    }

    await new Promise<void>((resolve, reject) => {
      fileStream.end(() => resolve());
      fileStream.on('error', reject);
    });

    if (downloaded === 0) {
      throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
    }

    if (!headerValidated) {
      const magic = detectVideoContainerFromMagicBytes(initialBuffer);
      if (!magic.valid || !magic.ext) {
        if (isTikTokTarget) {
          throw new UrlImportError(IMPORT_ERRORS.TIKTOK_UNSUPPORTED, 'tiktok_unsupported', {
            isTikTokUnsupported: true,
          });
        }
        throw new UrlImportError(IMPORT_ERRORS.UNSUPPORTED_FORMAT, 'unsupported_format');
      }
      detectedExt = magic.ext;
    }

    notify?.({
      status: 'probing',
      stageLabel: 'Validating file and reading video metadata...',
      progress: 92,
      bytesDownloaded: downloaded,
      totalBytes: totalBytes ?? downloaded,
    });

    const preCheck = await validateMediaFile(tempPath);
    detectedExt = preCheck.detectedExt;

    const finalTempPath = tempPath.replace(/\.part$/, detectedExt);
    await fsp.rename(tempPath, finalTempPath);
    await fsp.chmod(finalTempPath, 0o644).catch(() => {});

    try {
      const filename = deriveSafeFilename(finalUrlObj, detectedExt);
      const job = await createJob(finalTempPath, filename, {
        ownerUid: options.deps?.ownerUid,
        ownerEmail: options.deps?.ownerEmail,
      });
      notify?.({
        status: 'completed',
        stageLabel: 'Video imported and ready.',
        progress: 100,
        bytesDownloaded: downloaded,
        totalBytes: downloaded,
        job,
      });
      return job;
    } finally {
      await fsp.unlink(finalTempPath).catch(() => {});
    }
  } catch (err) {
    fileStream.destroy();
    if (err instanceof UrlImportError) {
      throw err;
    }
    if (err instanceof MediaValidationError) {
      throw new UrlImportError(err.message, err.errorCode);
    }
    if (isAbortError(err) || options.signal?.aborted) {
      throw new UrlImportError('Import cancelled.', 'cancelled');
    }
    console.error('[url-import] Unexpected error:', err instanceof Error ? err.message : err);
    throw new UrlImportError(IMPORT_ERRORS.DOWNLOAD_FAILED, 'download_failed');
  } finally {
    await fsp.unlink(tempPath).catch(() => {});
  }
}

export function startUrlImportSession(
  rawUrl: string,
  deps?: UrlImportDeps,
): UrlImportSessionState {
  pruneExpiredSessions();

  const importId = `imp_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const abortController = new AbortController();

  const session: InternalImportSession = {
    state: {
      importId,
      url: rawUrl.trim(),
      status: 'validating',
      stageLabel: 'Validating URL...',
      progress: 4,
      bytesDownloaded: 0,
    },
    abortController,
    updatedAt: Date.now(),
  };

  sessions.set(importId, session);

  void importVideoFromExternalUrl(rawUrl, {
    signal: abortController.signal,
    deps,
    onProgress: (patch) => {
      const current = sessions.get(importId);
      if (!current || current.state.status === 'cancelled') return;
      current.state = { ...current.state, ...patch };
      current.updatedAt = Date.now();
    },
  })
    .then((job) => {
      const current = sessions.get(importId);
      if (!current || current.state.status === 'cancelled') return;
      current.state = {
        ...current.state,
        status: 'completed',
        stageLabel: 'Video imported and ready.',
        progress: 100,
        job,
      };
      current.updatedAt = Date.now();
    })
    .catch((err) => {
      const current = sessions.get(importId);
      if (!current) return;
      if (
        current.state.status === 'cancelled' ||
        (err instanceof UrlImportError && err.errorCode === 'cancelled')
      ) {
        current.state = {
          ...current.state,
          status: 'cancelled',
          stageLabel: 'Import cancelled.',
          errorCode: 'cancelled',
          error: 'Import cancelled.',
        };
      } else if (err instanceof UrlImportError) {
        current.state = {
          ...current.state,
          status: 'error',
          stageLabel: 'Import failed.',
          error: err.message,
          errorCode: err.errorCode,
          isTikTokUnsupported: err.isTikTokUnsupported,
        };
      } else {
        current.state = {
          ...current.state,
          status: 'error',
          stageLabel: 'Import failed.',
          error: IMPORT_ERRORS.DOWNLOAD_FAILED,
          errorCode: 'download_failed',
        };
      }
      current.updatedAt = Date.now();
    });

  return { ...session.state };
}

export function getUrlImportSession(importId: string): UrlImportSessionState | null {
  pruneExpiredSessions();
  const session = sessions.get(importId);
  return session ? { ...session.state } : null;
}

export function cancelUrlImportSession(importId: string): UrlImportSessionState | null {
  const session = sessions.get(importId);
  if (!session) return null;
  if (
    session.state.status === 'completed' ||
    session.state.status === 'error' ||
    session.state.status === 'cancelled'
  ) {
    return { ...session.state };
  }
  session.state = {
    ...session.state,
    status: 'cancelled',
    stageLabel: 'Import cancelled.',
    errorCode: 'cancelled',
    error: 'Import cancelled.',
  };
  session.updatedAt = Date.now();
  session.abortController.abort();
  return { ...session.state };
}
