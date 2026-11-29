import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { MAX_VIDEO_SIZE_BYTES, validateVideoUpload } from '../shared/subtitles.ts';
import type { DubbingJob } from '../shared/types.ts';
import {
  computeUploadChunkPlan,
  DEFAULT_UPLOAD_CHUNK_BYTES,
  MAX_CONCURRENT_UPLOADS,
  MAX_UPLOAD_CHUNK_BYTES,
  sanitizeUploadFilename,
  UPLOAD_ERRORS,
} from '../shared/uploadUtils.ts';
import { detectVideoContainerFromMagicBytes, IMPORT_ERRORS } from '../shared/videoUrlUtils.ts';
import { MediaValidationError, validateMediaFileBeforeProbe } from './ffmpeg.ts';
import { createJobFromVideoFile, isValidId, JOBS_ROOT, resolveInsideDir } from './jobManager.ts';

const UPLOAD_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours for pause/resume

export type UploadSessionStatus = 'uploading' | 'completing' | 'completed' | 'cancelled' | 'error';

export interface UploadSessionInfo {
  uploadId: string;
  ownerUid?: string;
  ownerEmail?: string;
  filename: string;
  mimeType: string;
  totalBytes: number;
  uploadedBytes: number;
  chunkSize: number;
  totalChunks: number;
  status: UploadSessionStatus;
  maxFileSizeBytes: number;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export class ChunkUploadError extends Error {
  httpStatus: number;
  expectedOffset?: number;

  constructor(message: string, httpStatus = 400, expectedOffset?: number) {
    super(message);
    this.name = 'ChunkUploadError';
    this.httpStatus = httpStatus;
    this.expectedOffset = expectedOffset;
  }
}

export interface ChunkUploadDeps {
  uploadsRoot?: string;
  createJob?: (
    tempPath: string,
    filename: string,
    opts?: { moveSource?: boolean; ownerUid?: string; ownerEmail?: string },
  ) => Promise<DubbingJob>;
  validateMediaFile?: typeof validateMediaFileBeforeProbe;
  maxConcurrentUploads?: number;
}

const activeSessionLocks = new Set<string>();
const memorySessions = new Map<string, UploadSessionInfo>();

function getUploadsRoot(deps?: ChunkUploadDeps): string {
  return deps?.uploadsRoot ?? resolveInsideDir(JOBS_ROOT, '_uploads');
}

function getSessionDir(uploadsRoot: string, uploadId: string): string {
  if (!isValidId(uploadId)) {
    throw new ChunkUploadError('Invalid upload session ID.', 400);
  }
  return resolveInsideDir(uploadsRoot, uploadId);
}

async function persistSessionMeta(uploadsRoot: string, info: UploadSessionInfo): Promise<void> {
  const dir = getSessionDir(uploadsRoot, info.uploadId);
  const metaPath = resolveInsideDir(dir, 'meta.json');
  const tmpPath = resolveInsideDir(dir, 'meta.json.tmp');
  await fs.writeFile(tmpPath, JSON.stringify(info, null, 2), 'utf8');
  await fs.rename(tmpPath, metaPath);
  memorySessions.set(info.uploadId, info);
}

async function loadSessionMeta(uploadsRoot: string, uploadId: string): Promise<UploadSessionInfo> {
  const cached = memorySessions.get(uploadId);
  if (cached) return cached;

  const dir = getSessionDir(uploadsRoot, uploadId);
  const metaPath = resolveInsideDir(dir, 'meta.json');
  try {
    const raw = await fs.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as UploadSessionInfo;
    if (!parsed?.uploadId || !isValidId(parsed.uploadId)) {
      throw new Error('Corrupt session');
    }
    const partPath = resolveInsideDir(dir, 'upload.part');
    const stat = await fs.stat(partPath).catch(() => null);
    if (stat && stat.isFile()) {
      parsed.uploadedBytes = Math.min(parsed.totalBytes, stat.size);
    }
    memorySessions.set(uploadId, parsed);
    return parsed;
  } catch {
    throw new ChunkUploadError('Upload session not found or expired.', 404);
  }
}

async function cleanupSessionDir(uploadsRoot: string, uploadId: string): Promise<void> {
  memorySessions.delete(uploadId);
  activeSessionLocks.delete(uploadId);
  try {
    const dir = getSessionDir(uploadsRoot, uploadId);
    await fs.rm(dir, { recursive: true, force: true });
  } catch {
    // Non-fatal cleanup
  }
}

export async function purgeExpiredUploadSessions(deps?: ChunkUploadDeps): Promise<void> {
  const uploadsRoot = getUploadsRoot(deps);
  try {
    await fs.mkdir(uploadsRoot, { recursive: true });
    const entries = await fs.readdir(uploadsRoot, { withFileTypes: true });
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidId(entry.name)) continue;
      const dir = resolveInsideDir(uploadsRoot, entry.name);
      const metaPath = resolveInsideDir(dir, 'meta.json');
      try {
        const raw = await fs.readFile(metaPath, 'utf8');
        const meta = JSON.parse(raw) as UploadSessionInfo;
        if (!meta.expiresAt || meta.expiresAt < now || meta.status === 'completed' || meta.status === 'cancelled') {
          await fs.rm(dir, { recursive: true, force: true });
        }
      } catch {
        const stat = await fs.stat(dir).catch(() => null);
        if (stat && now - stat.mtimeMs > UPLOAD_SESSION_TTL_MS) {
          await fs.rm(dir, { recursive: true, force: true });
        }
      }
    }
  } catch {
    // Ignore startup cleanup error
  }
}

export async function initChunkUploadSession(
  params: {
    filename: string;
    sizeBytes: number;
    mimeType?: string;
    requestedChunkSize?: number;
    ownerUid?: string;
    ownerEmail?: string;
  },
  deps?: ChunkUploadDeps,
): Promise<UploadSessionInfo> {
  const uploadsRoot = getUploadsRoot(deps);
  await fs.mkdir(uploadsRoot, { recursive: true });

  const safeFilename = sanitizeUploadFilename(params.filename || 'uploaded_video.mp4');
  const sizeBytes = Number(params.sizeBytes);
  const mimeType = typeof params.mimeType === 'string' ? params.mimeType : '';

  const check = validateVideoUpload(safeFilename, sizeBytes, mimeType || undefined);
  if (!check.valid) {
    const isTooBig = Number.isFinite(sizeBytes) && sizeBytes > MAX_VIDEO_SIZE_BYTES;
    throw new ChunkUploadError(check.error || UPLOAD_ERRORS.EXCEEDS_MAX_SIZE, isTooBig ? 413 : 400);
  }

  // Enforce concurrent active upload limit to protect RAM, disk I/O, and CPU
  const maxConcurrent = deps?.maxConcurrentUploads ?? MAX_CONCURRENT_UPLOADS;
  const now = Date.now();
  let activeCount = 0;
  for (const s of memorySessions.values()) {
    if (s.status === 'uploading' || s.status === 'completing') {
      if (s.expiresAt > now) activeCount++;
    }
  }
  if (activeCount >= maxConcurrent) {
    throw new ChunkUploadError(UPLOAD_ERRORS.RATE_LIMITED, 429);
  }

  // Check available filesystem headroom before allocating session
  try {
    const statFs = await fs.statfs(uploadsRoot);
    const availableBytes = Number(statFs.bavail) * Number(statFs.bsize);
    const neededBytes = sizeBytes + 64 * 1024 * 1024;
    if (Number.isFinite(availableBytes) && availableBytes > 0 && availableBytes < neededBytes) {
      throw new ChunkUploadError(UPLOAD_ERRORS.UNAVAILABLE, 503);
    }
  } catch (err) {
    if (err instanceof ChunkUploadError) throw err;
  }

  const uploadId = `upl_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const sessionDir = getSessionDir(uploadsRoot, uploadId);
  await fs.mkdir(sessionDir, { recursive: true });

  const partPath = resolveInsideDir(sessionDir, 'upload.part');
  await fs.writeFile(partPath, Buffer.alloc(0), { mode: 0o644 });

  const plan = computeUploadChunkPlan(sizeBytes, params.requestedChunkSize ?? DEFAULT_UPLOAD_CHUNK_BYTES);
  const info: UploadSessionInfo = {
    uploadId,
    ownerUid: params.ownerUid,
    ownerEmail: params.ownerEmail,
    filename: safeFilename,
    mimeType: mimeType || 'video/mp4',
    totalBytes: sizeBytes,
    uploadedBytes: 0,
    chunkSize: plan.chunkSize,
    totalChunks: plan.totalChunks,
    status: 'uploading',
    maxFileSizeBytes: MAX_VIDEO_SIZE_BYTES,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + UPLOAD_SESSION_TTL_MS,
  };

  await persistSessionMeta(uploadsRoot, info);
  return { ...info };
}

export async function getChunkUploadStatus(
  uploadId: string,
  deps?: ChunkUploadDeps,
): Promise<UploadSessionInfo> {
  const uploadsRoot = getUploadsRoot(deps);
  const session = await loadSessionMeta(uploadsRoot, uploadId);
  return { ...session };
}

export async function writeUploadChunkStream(
  params: {
    uploadId: string;
    offset: number;
    stream: Readable;
    declaredLength?: number;
  },
  deps?: ChunkUploadDeps,
): Promise<UploadSessionInfo> {
  const { uploadId, offset, stream, declaredLength } = params;
  const uploadsRoot = getUploadsRoot(deps);

  if (!Number.isInteger(offset) || offset < 0) {
    throw new ChunkUploadError('Invalid chunk offset.', 400);
  }

  if (declaredLength !== undefined && declaredLength > MAX_UPLOAD_CHUNK_BYTES) {
    throw new ChunkUploadError(UPLOAD_ERRORS.PAYLOAD_TOO_LARGE, 413);
  }

  const session = await loadSessionMeta(uploadsRoot, uploadId);
  if (session.status === 'cancelled') {
    throw new ChunkUploadError(UPLOAD_ERRORS.CANCELLED, 400);
  }
  if (session.status === 'completed') {
    return { ...session };
  }
  if (activeSessionLocks.has(uploadId)) {
    throw new ChunkUploadError('Another chunk for this upload is currently in progress.', 409, session.uploadedBytes);
  }

  if (offset > session.uploadedBytes) {
    throw new ChunkUploadError(
      'Upload chunk offset is out of sequence.',
      409,
      session.uploadedBytes,
    );
  }

  const remainingTotal = session.totalBytes - offset;
  if (remainingTotal <= 0) {
    return { ...session };
  }

  activeSessionLocks.add(uploadId);
  const sessionDir = getSessionDir(uploadsRoot, uploadId);
  const partPath = resolveInsideDir(sessionDir, 'upload.part');
  const handle = await fs.open(partPath, 'r+');

  const WRITE_BUFFER_THRESHOLD = 512 * 1024;
  let receivedChunkBytes = 0;
  let currentFilePos = offset;
  let headSample = Buffer.alloc(0);
  let pendingBuffers: Buffer[] = [];
  let pendingLength = 0;
  let pendingWriteOffset = offset;

  const flushPending = async () => {
    if (pendingLength === 0) return;
    const combined =
      pendingBuffers.length === 1 ? pendingBuffers[0] : Buffer.concat(pendingBuffers, pendingLength);
    await handle.write(combined, 0, combined.length, pendingWriteOffset);
    session.uploadedBytes = pendingWriteOffset + combined.length;
    pendingBuffers = [];
    pendingLength = 0;
  };

  try {
    for await (const rawPart of stream) {
      const buf = Buffer.isBuffer(rawPart) ? rawPart : Buffer.from(rawPart);
      if (buf.length === 0) continue;

      receivedChunkBytes += buf.length;
      if (receivedChunkBytes > MAX_UPLOAD_CHUNK_BYTES) {
        throw new ChunkUploadError(UPLOAD_ERRORS.PAYLOAD_TOO_LARGE, 413);
      }
      if (offset + receivedChunkBytes > session.totalBytes) {
        throw new ChunkUploadError('Uploaded bytes exceed declared file size.', 400);
      }

      if (offset === 0 && headSample.length < 96) {
        headSample = Buffer.concat([headSample, buf.subarray(0, 96 - headSample.length)]);
        if (headSample.length >= 64) {
          const magic = detectVideoContainerFromMagicBytes(headSample);
          if (!magic.valid) {
            await handle.close().catch(() => {});
            await cleanupSessionDir(uploadsRoot, uploadId);
            throw new ChunkUploadError(IMPORT_ERRORS.UNSUPPORTED_FORMAT, 400);
          }
        }
      }

      // Buffer writes into ~512 KB batches past already-persisted uploadedBytes
      const effectiveUploaded = session.uploadedBytes + pendingLength;
      if (currentFilePos + buf.length > effectiveUploaded) {
        const skipPrefix = Math.max(0, effectiveUploaded - currentFilePos);
        const sliceToWrite = skipPrefix > 0 ? buf.subarray(skipPrefix) : buf;
        const writeAt = currentFilePos + skipPrefix;
        if (pendingBuffers.length === 0) {
          pendingWriteOffset = writeAt;
        }
        pendingBuffers.push(sliceToWrite);
        pendingLength += sliceToWrite.length;
        if (pendingLength >= WRITE_BUFFER_THRESHOLD) {
          await flushPending();
        }
      }

      currentFilePos += buf.length;
    }

    if (offset === 0 && headSample.length > 0 && headSample.length < 64) {
      const magic = detectVideoContainerFromMagicBytes(headSample);
      if (!magic.valid) {
        await handle.close().catch(() => {});
        await cleanupSessionDir(uploadsRoot, uploadId);
        throw new ChunkUploadError(IMPORT_ERRORS.UNSUPPORTED_FORMAT, 400);
      }
    }

    if (receivedChunkBytes === 0) {
      throw new ChunkUploadError('Empty upload chunk received.', 400);
    }

    await flushPending();

    session.updatedAt = Date.now();
    session.expiresAt = session.updatedAt + UPLOAD_SESSION_TTL_MS;
    await persistSessionMeta(uploadsRoot, session);
    return { ...session };
  } finally {
    activeSessionLocks.delete(uploadId);
    await handle.close().catch(() => {});
  }
}

export async function completeChunkUploadSession(
  uploadId: string,
  deps?: ChunkUploadDeps,
): Promise<DubbingJob> {
  const uploadsRoot = getUploadsRoot(deps);
  const validateMediaFile = deps?.validateMediaFile ?? validateMediaFileBeforeProbe;
  const createJob = deps?.createJob ?? createJobFromVideoFile;

  const session = await loadSessionMeta(uploadsRoot, uploadId);
  if (session.status === 'cancelled') {
    throw new ChunkUploadError(UPLOAD_ERRORS.CANCELLED, 400);
  }
  if (activeSessionLocks.has(uploadId)) {
    throw new ChunkUploadError('Upload is still writing the final chunk.', 409, session.uploadedBytes);
  }

  const sessionDir = getSessionDir(uploadsRoot, uploadId);
  const partPath = resolveInsideDir(sessionDir, 'upload.part');
  const stat = await fs.stat(partPath).catch(() => null);

  if (!stat || !stat.isFile() || stat.size !== session.totalBytes || session.uploadedBytes !== session.totalBytes) {
    const actualSize = stat?.size ?? 0;
    throw new ChunkUploadError(
      `Upload is incomplete (${actualSize} of ${session.totalBytes} bytes received). Click Resume to finish.`,
      400,
      actualSize,
    );
  }

  session.status = 'completing';
  await persistSessionMeta(uploadsRoot, session);

  try {
    const preCheck = await validateMediaFile(partPath);
    const ext = preCheck.detectedExt;
    const namedTempPath = resolveInsideDir(
      sessionDir,
      `validated_${path.parse(session.filename).name.slice(0, 48)}${ext}`,
    );
    await fs.rename(partPath, namedTempPath);

    const job = await createJob(namedTempPath, session.filename, {
      moveSource: true,
      ownerUid: session.ownerUid,
      ownerEmail: session.ownerEmail,
    });
    session.status = 'completed';
    return job;
  } catch (err) {
    if (err instanceof MediaValidationError) {
      throw new ChunkUploadError(err.message, 400);
    }
    if (err instanceof ChunkUploadError) {
      throw err;
    }
    throw new ChunkUploadError(IMPORT_ERRORS.FFPROBE_FAILED, 400);
  } finally {
    await cleanupSessionDir(uploadsRoot, uploadId);
  }
}

export async function cancelChunkUploadSession(
  uploadId: string,
  deps?: ChunkUploadDeps,
): Promise<void> {
  const uploadsRoot = getUploadsRoot(deps);
  const existing = memorySessions.get(uploadId);
  if (existing) {
    existing.status = 'cancelled';
  }
  await cleanupSessionDir(uploadsRoot, uploadId);
}
