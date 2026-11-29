import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { classifyGeminiError } from './src/shared/pipelineUtils.ts';
import {
  MAX_VIDEO_SIZE_BYTES,
  validateVideoUpload,
} from './src/shared/subtitles.ts';
import { classifyAndValidateVideoUrl, IMPORT_ERRORS } from './src/shared/videoUrlUtils.ts';
import {
  DEFAULT_UPLOAD_CHUNK_BYTES,
  MAX_CONCURRENT_UPLOADS,
  SINGLE_REQUEST_FALLBACK_MAX_BYTES,
  UPLOAD_ERRORS,
} from './src/shared/uploadUtils.ts';
import {
  canAccessJob,
  createRateLimiter,
  requireAdmin,
  requireAuth,
  verifyMediaToken,
  verifyRequestAuthToken,
  type AuthenticatedRequest,
} from './src/server/authMiddleware.ts';
import {
  cancelChunkUploadSession,
  ChunkUploadError,
  completeChunkUploadSession,
  getChunkUploadStatus,
  initChunkUploadSession,
  purgeExpiredUploadSessions,
  writeUploadChunkStream,
} from './src/server/chunkUploadService.ts';
import { MediaValidationError } from './src/server/ffmpeg.ts';
import {
  createPresignedR2GetUrl,
  createPresignedR2PutUrl,
  deleteSingleR2Object,
  doesR2ObjectExist,
  isR2Configured,
} from './src/server/r2StorageService.ts';
import { isSupabaseConfigured } from './src/server/supabaseStore.ts';
import {
  cancelUrlImportSession,
  getUrlImportSession,
  importVideoFromExternalUrl,
  startUrlImportSession,
  UrlImportError,
} from './src/server/urlImportService.ts';
import {
  JOBS_ROOT,
  addManualSegment,
  buildJobSubtitleExport,
  cancelJobExecution,
  createJobFromVideoFile,
  deleteSegment,
  deleteUserJob,
  enqueueAnalysisPipeline,
  ensureJobsRoot,
  generateAndAlignSegment,
  getAdminOverviewData,
  getJobRecord,
  getPlatformSettings,
  getStorageOverviewForActor,
  isValidId,
  listJobsForActor,
  markJobDownloaded,
  recordAuthenticatedUserLogin,
  resolveInsideDir,
  retryFailedTtsClips,
  serializeJobForClient,
  startFinalRender,
  triggerRetryNow,
  updateJobModelConfig,
  updateJobSettings,
  updatePlatformSettings,
  updateSegment,
} from './src/server/jobManager.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const SAMPLE_VIDEO_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/6358177821249863166_83701c3e.mp4',
);

async function streamFileWithRanges(
  req: express.Request,
  res: express.Response,
  filePath: string,
  contentType: string,
  downloadFilename?: string,
) {
  const stat = await fsp.stat(filePath);
  const total = stat.size;

  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (downloadFilename) {
    const safeName = downloadFilename.replace(/["\r\n]/g, '_');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    );
  }

  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }
    const start = Number(match[1]);
    const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
    if (start >= total || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }

    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(end - start + 1));
    res.setHeader('Content-Type', contentType);
    const partialStream = fs.createReadStream(filePath, { start, end });
    res.on('close', () => partialStream.destroy());
    partialStream.on('error', () => {
      if (!res.headersSent) res.status(404).end();
      else res.end();
    });
    partialStream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', String(total));
  res.setHeader('Content-Type', contentType);
  const fullStream = fs.createReadStream(filePath);
  res.on('close', () => fullStream.destroy());
  fullStream.on('error', () => {
    if (!res.headersSent) res.status(404).end();
    else res.end();
  });
  fullStream.pipe(res);
}

async function authorizeMediaAccess(
  req: express.Request,
  jobId: string,
  ownerUid: string,
  assetKind: string,
): Promise<boolean> {
  const st = typeof req.query.st === 'string' ? req.query.st : '';
  const exp = Number(req.query.exp);
  if (st && Number.isFinite(exp) && verifyMediaToken(st, exp, jobId, ownerUid, assetKind)) {
    return true;
  }
  const actor = await verifyRequestAuthToken(req);
  if (!actor) return false;
  return canAccessJob(ownerUid, actor);
}

async function startServer() {
  await ensureJobsRoot();
  await purgeExpiredUploadSessions();
  const uploadTempDir = path.join(JOBS_ROOT, '_incoming');
  await fsp.mkdir(uploadTempDir, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadTempDir),
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
        cb(null, `upload_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
      },
    }),
    limits: { fileSize: SINGLE_REQUEST_FALLBACK_MAX_BYTES },
  });

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Origin-allowlisted CORS for Vercel frontend -> Cloud Run backend deployment
  const allowedOrigins = new Set(
    [
      process.env.APP_URL,
      process.env.FRONTEND_URL,
      ...(process.env.ALLOWED_ORIGINS || '').split(','),
    ]
      .map((s) => (s || '').trim().replace(/\/$/, ''))
      .filter(Boolean),
  );

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowedOrigins.has(origin) || origin.startsWith('http://localhost:'))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Firebase-Auth, X-Chunk-Offset, X-Auth-Provider',
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  const apiWriteLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 120,
    keyPrefix: 'api-write',
  });
  const heavyProcessLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 25,
    keyPrefix: 'heavy-process',
  });

  // Public health & platform capability endpoints (non-sensitive metadata only)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasSample: fs.existsSync(SAMPLE_VIDEO_PATH),
      maxVideoSizeBytes: MAX_VIDEO_SIZE_BYTES,
      chunkSizeBytes: DEFAULT_UPLOAD_CHUNK_BYTES,
      resumableSupported: true,
      r2Configured: isR2Configured(),
      supabaseConfigured: isSupabaseConfigured(),
    });
  });

  app.get('/api/uploads/config', (_req, res) => {
    res.json({
      maxVideoSizeBytes: MAX_VIDEO_SIZE_BYTES,
      singleRequestLimitBytes: SINGLE_REQUEST_FALLBACK_MAX_BYTES,
      chunkSizeBytes: DEFAULT_UPLOAD_CHUNK_BYTES,
      maxConcurrentUploads: MAX_CONCURRENT_UPLOADS,
      resumableSupported: true,
      r2Configured: isR2Configured(),
    });
  });

  app.get('/api/platform/config', (_req, res) => {
    res.json({
      ...getPlatformSettings(),
      r2Configured: isR2Configured(),
      supabaseConfigured: isSupabaseConfigured(),
    });
  });

  // Sync verified Google / Firebase user login into backend user database & optional Supabase
  app.post('/api/auth/session', requireAuth, async (req: AuthenticatedRequest, res) => {
    const user = req.authUser!;
    const displayName =
      typeof req.body?.displayName === 'string' ? req.body.displayName : undefined;
    const preferredLanguage = req.body?.preferredLanguage === 'km' ? 'km' : 'en';
    const defaultMode =
      req.body?.defaultMode === 'khmer_dub' ||
      req.body?.defaultMode === 'khmer_sub' ||
      req.body?.defaultMode === 'khmer_dub_sub' ||
      req.body?.defaultMode === 'dual_sub'
        ? req.body.defaultMode
        : undefined;
    const provider =
      typeof req.body?.provider === 'string' ? req.body.provider : 'google.com';

    const account = await recordAuthenticatedUserLogin({
      uid: user.uid,
      email: user.email,
      displayName,
      preferredLanguage,
      defaultMode,
      provider,
    });
    res.json({ user: account, isAdmin: user.isAdmin });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.authUser });
  });

  // Step 1: Initialize resumable chunked upload session
  app.post('/api/uploads/init', requireAuth, apiWriteLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const session = await initChunkUploadSession({
        filename: typeof req.body?.filename === 'string' ? req.body.filename : 'video.mp4',
        sizeBytes: Number(req.body?.sizeBytes),
        mimeType: typeof req.body?.mimeType === 'string' ? req.body.mimeType : undefined,
        requestedChunkSize:
          typeof req.body?.chunkSize === 'number' ? req.body.chunkSize : undefined,
        ownerUid: req.authUser!.uid,
        ownerEmail: req.authUser!.email,
      });
      res.json(session);
    } catch (err) {
      if (err instanceof ChunkUploadError) {
        res.status(err.httpStatus).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: UPLOAD_ERRORS.UNAVAILABLE });
    }
  });

  // Step 2: Query exact server-saved byte offset for pause/resume or retry recovery
  app.get('/api/uploads/:uploadId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const session = await getChunkUploadStatus(req.params.uploadId);
      if (session.ownerUid && !canAccessJob(session.ownerUid, req.authUser!)) {
        res.status(403).json({ error: 'Access denied to this upload session.' });
        return;
      }
      res.json(session);
    } catch (err) {
      if (err instanceof ChunkUploadError) {
        res.status(err.httpStatus).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: UPLOAD_ERRORS.UNAVAILABLE });
    }
  });

  // Step 3: Stream raw binary video chunk directly to disk at exact offset
  app.post('/api/uploads/:uploadId/chunk', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const current = await getChunkUploadStatus(req.params.uploadId);
      if (current.ownerUid && !canAccessJob(current.ownerUid, req.authUser!)) {
        res.status(403).json({ error: 'Access denied to this upload session.' });
        return;
      }
    } catch (err) {
      if (err instanceof ChunkUploadError) {
        res.status(err.httpStatus).json({ error: err.message });
        return;
      }
    }

    const offsetHeader = req.headers['x-chunk-offset'] ?? req.query.offset;
    const offset = Number(offsetHeader);
    const contentLengthHeader = req.headers['content-length'];
    const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;

    try {
      const session = await writeUploadChunkStream({
        uploadId: req.params.uploadId,
        offset,
        stream: req,
        declaredLength: Number.isFinite(declaredLength) ? declaredLength : undefined,
      });
      res.json(session);
    } catch (err) {
      if (err instanceof ChunkUploadError) {
        res.status(err.httpStatus).json({
          error: err.message,
          expectedOffset: err.expectedOffset,
        });
        return;
      }
      res.status(500).json({ error: UPLOAD_ERRORS.UNAVAILABLE });
    }
  });

  // Step 4: Finalize upload, verify magic bytes + run ffprobe + create dubbing job
  app.post('/api/uploads/:uploadId/complete', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const current = await getChunkUploadStatus(req.params.uploadId);
      if (current.ownerUid && !canAccessJob(current.ownerUid, req.authUser!)) {
        res.status(403).json({ error: 'Access denied to this upload session.' });
        return;
      }
      const job = await completeChunkUploadSession(req.params.uploadId);
      res.json(job);
    } catch (err) {
      if (err instanceof ChunkUploadError) {
        res.status(err.httpStatus).json({
          error: err.message,
          expectedOffset: err.expectedOffset,
        });
        return;
      }
      res.status(500).json({ error: UPLOAD_ERRORS.UNAVAILABLE });
    }
  });

  // Step 5: Cancel active/paused upload & clean up temporary chunks on disk
  app.delete('/api/uploads/:uploadId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const current = await getChunkUploadStatus(req.params.uploadId);
      if (current.ownerUid && !canAccessJob(current.ownerUid, req.authUser!)) {
        res.status(403).json({ error: 'Access denied to this upload session.' });
        return;
      }
    } catch {
      // Already cleaned
    }
    await cancelChunkUploadSession(req.params.uploadId);
    res.json({ ok: true });
  });

  // Single-request upload fallback (safe up to 25 MB)
  app.post('/api/upload', requireAuth, upload.single('video'), async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'No video file was provided.' });
      return;
    }

    const check = validateVideoUpload(file.originalname, file.size, file.mimetype);
    if (!check.valid) {
      await fsp.unlink(file.path).catch(() => {});
      res.status(400).json({ error: check.error });
      return;
    }

    try {
      const job = await createJobFromVideoFile(file.path, file.originalname, {
        moveSource: true,
        ownerUid: req.authUser!.uid,
        ownerEmail: req.authUser!.email,
      });
      res.json(job);
    } catch (err) {
      await fsp.unlink(file.path).catch(() => {});
      const message =
        err instanceof MediaValidationError ? err.message : IMPORT_ERRORS.FFPROBE_FAILED;
      res.status(400).json({
        error: message,
        errorCode: err instanceof MediaValidationError ? err.errorCode : 'ffprobe_failed',
      });
    }
  });

  // Load built-in sample Chinese drama video into authenticated user's workspace
  app.post('/api/use-sample', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      await fsp.access(SAMPLE_VIDEO_PATH);
      const job = await createJobFromVideoFile(SAMPLE_VIDEO_PATH, 'chinese_drama_sample.mp4', {
        ownerUid: req.authUser!.uid,
        ownerEmail: req.authUser!.email,
        title: 'Chinese Drama Sample',
      });
      res.json(job);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sample video is unavailable.';
      res.status(500).json({ error: message });
    }
  });

  // Start tracked video import from external HTTP/HTTPS URL (SSRF & TikTok validated)
  app.post('/api/import-url/start', requireAuth, heavyProcessLimiter, (req: AuthenticatedRequest, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    const check = classifyAndValidateVideoUrl(rawUrl);
    if (!check.valid || !check.normalizedUrl) {
      res.status(400).json({
        error: check.error || IMPORT_ERRORS.INVALID_URL,
        errorCode: check.errorCode || 'invalid_url',
      });
      return;
    }

    const session = startUrlImportSession(check.normalizedUrl, {
      uploadTempDir,
      ownerUid: req.authUser!.uid,
      ownerEmail: req.authUser!.email,
    });
    res.json(session);
  });

  app.get('/api/import-url/:importId', requireAuth, (req, res) => {
    if (!isValidId(req.params.importId)) {
      res.status(400).json({ error: 'Invalid import session ID.' });
      return;
    }
    const session = getUrlImportSession(req.params.importId);
    if (!session) {
      res.status(404).json({ error: 'Import session not found or expired.' });
      return;
    }
    res.json(session);
  });

  app.post('/api/import-url/:importId/cancel', requireAuth, (req, res) => {
    if (!isValidId(req.params.importId)) {
      res.status(400).json({ error: 'Invalid import session ID.' });
      return;
    }
    const session = cancelUrlImportSession(req.params.importId);
    if (!session) {
      res.status(404).json({ error: 'Import session not found or expired.' });
      return;
    }
    res.json(session);
  });

  app.post('/api/import-url', requireAuth, heavyProcessLimiter, async (req: AuthenticatedRequest, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    try {
      const job = await importVideoFromExternalUrl(rawUrl, {
        deps: {
          uploadTempDir,
          ownerUid: req.authUser!.uid,
          ownerEmail: req.authUser!.email,
        },
      });
      res.json(job);
    } catch (err) {
      if (err instanceof UrlImportError) {
        res.status(err.httpStatus).json({
          error: err.message,
          errorCode: err.errorCode,
          isTikTokUnsupported: err.isTikTokUnsupported,
        });
        return;
      }
      if (err instanceof MediaValidationError) {
        res.status(400).json({
          error: err.message,
          errorCode: err.errorCode,
          isTikTokUnsupported: false,
        });
        return;
      }
      res.status(400).json({
        error: IMPORT_ERRORS.DOWNLOAD_FAILED,
        errorCode: 'download_failed',
        isTikTokUnsupported: false,
      });
    }
  });

  // List authenticated user's translation history & active jobs
  app.get('/api/jobs', requireAuth, (req: AuthenticatedRequest, res) => {
    const jobs = listJobsForActor(req.authUser!.uid, req.authUser!.isAdmin);
    res.json({ jobs });
  });

  // Get single job state (ownership enforced)
  app.get('/api/jobs/:jobId', requireAuth, (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'You do not have permission to access this project.' });
      return;
    }
    res.json(serializeJobForClient(record));
  });

  // Delete user project (removes server temp/output files & Cloudflare R2 objects)
  app.delete('/api/jobs/:jobId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'You do not have permission to delete this project.' });
      return;
    }
    await deleteUserJob(req.params.jobId);
    res.json({ ok: true });
  });

  // Queue / start or resume AI analysis pipeline
  app.post('/api/jobs/:jobId/analyze', requireAuth, heavyProcessLimiter, (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'You do not have permission to process this project.' });
      return;
    }

    const forceRestart = Boolean(req.body?.forceRestart);
    const result = enqueueAnalysisPipeline(req.params.jobId, { forceRestart });
    res.json(result);
  });

  app.post('/api/jobs/:jobId/tts/retry-failed', requireAuth, heavyProcessLimiter, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      const result = await retryFailedTtsClips(req.params.jobId);
      res.json({ ...result, job: serializeJobForClient(record) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found.' });
    }
  });

  app.post('/api/jobs/:jobId/retry-now', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      await triggerRetryNow(req.params.jobId);
      res.json(serializeJobForClient(record));
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Job not found.' });
    }
  });

  app.post('/api/jobs/:jobId/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    await cancelJobExecution(req.params.jobId);
    res.json(serializeJobForClient(record));
  });

  app.patch('/api/jobs/:jobId/models', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    await updateJobModelConfig(req.params.jobId, req.body ?? {});
    res.json(serializeJobForClient(record));
  });

  app.patch('/api/jobs/:jobId/settings', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    await updateJobSettings(req.params.jobId, req.body ?? {});
    res.json(serializeJobForClient(record));
  });

  app.post('/api/jobs/:jobId/segments', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      const seg = await addManualSegment(req.params.jobId, req.body ?? {});
      res.json({ segment: seg, segments: serializeJobForClient(record).segments });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add segment.' });
    }
  });

  app.patch('/api/jobs/:jobId/segments/:segId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      if (!isValidId(req.params.segId)) {
        res.status(400).json({ error: 'Invalid segment ID.' });
        return;
      }
      const seg = await updateSegment(req.params.jobId, req.params.segId, req.body ?? {});
      res.json({ segment: seg, segments: serializeJobForClient(record).segments });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Update failed.' });
    }
  });

  app.post('/api/jobs/:jobId/segments/:segId/tts', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    if (!isValidId(req.params.segId)) {
      res.status(400).json({ error: 'Invalid segment ID.' });
      return;
    }
    const seg = record.state.segments.find((s) => s.id === req.params.segId);
    if (!seg) {
      res.status(404).json({ error: 'Segment not found.' });
      return;
    }

    if (record.inFlightTtsIds.has(req.params.segId)) {
      const serialized = serializeJobForClient(record);
      res.json({ segment: seg, segments: serialized.segments, alreadyRunning: true });
      return;
    }

    try {
      await generateAndAlignSegment(record, seg);
      const serialized = serializeJobForClient(record);
      res.json({ segment: seg, segments: serialized.segments, job: serialized });
    } catch (err) {
      const classified = classifyGeminiError(err);
      seg.audioStatus = 'error';
      seg.errorMessage = classified.userMessage;
      const serialized = serializeJobForClient(record);
      res.status(500).json({ error: classified.userMessage, segment: seg, segments: serialized.segments, job: serialized });
    }
  });

  app.delete('/api/jobs/:jobId/segments/:segId', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    try {
      await deleteSegment(req.params.jobId, req.params.segId);
      res.json({ segments: serializeJobForClient(record).segments });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Delete failed.' });
    }
  });

  // Render final MP4 video with FFmpeg
  app.post('/api/jobs/:jobId/render', requireAuth, heavyProcessLimiter, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    try {
      const updated = await startFinalRender(req.params.jobId);
      res.json(updated);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Video rendering failed.';
      res.status(500).json({ error: message, job: serializeJobForClient(record) });
    }
  });

  // Export .SRT or .ASS subtitles securely (signed media token OR bearer auth)
  app.get('/api/jobs/:jobId/subtitles/:format', async (req, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    const fmt = req.params.format === 'ass' ? 'ass' : 'srt';
    const allowed = await authorizeMediaAccess(
      req,
      req.params.jobId,
      record.state.ownerUid || 'workspace',
      `sub_${fmt}`,
    );
    if (!allowed) {
      res.status(403).json({ error: 'Unauthorized subtitle access.' });
      return;
    }

    const exported = buildJobSubtitleExport(req.params.jobId, fmt);
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${exported.filename.replace(/["\r\n]/g, '_')}"`,
    );
    res.send(exported.content);
  });

  // Explicitly record MP4 download completion (used after authenticated Blob or R2 download)
  app.post('/api/jobs/:jobId/mark-downloaded', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    const updated = await markJobDownloaded(req.params.jobId);
    res.json({ job: updated || serializeJobForClient(record) });
  });

  // Provide verified MP4 download metadata and optional presigned R2 link for large files
  app.get('/api/jobs/:jobId/download-target', requireAuth, async (req: AuthenticatedRequest, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    if (!canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    if (!record.outputVideoPath) {
      res.status(404).json({ error: 'Rendered video is not ready yet.' });
      return;
    }
    const stat = await fsp.stat(record.outputVideoPath).catch(() => null);
    if (!stat || stat.size <= 0) {
      res.status(404).json({ error: 'Rendered MP4 file missing on disk.' });
      return;
    }
    const baseName = path.parse(record.state.metadata.filename || 'video').name || 'video';
    const filename = `khmer-dubbed-${baseName}.mp4`;
    let r2Url: string | undefined;
    const outputKey = record.state.storageKeys?.outputKey;
    if (isR2Configured() && outputKey && (await doesR2ObjectExist(outputKey))) {
      const signed = await createPresignedR2GetUrl({
        objectKey: outputKey,
        downloadFilename: filename,
        contentType: 'video/mp4',
      }).catch(() => null);
      if (signed?.downloadUrl) {
        r2Url = signed.downloadUrl;
      }
    }
    res.json({
      filename,
      sizeBytes: stat.size,
      r2Url,
      apiPath: `/api/jobs/${encodeURIComponent(req.params.jobId)}/media/output.mp4?download=1`,
    });
  });

  // Stream source or output MP4 video (verified signed media token OR Bearer ownership)
  app.get('/api/jobs/:jobId/media/:kind', async (req, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }

    const rawKind = req.params.kind.toLowerCase();
    const kind = rawKind === 'output' || rawKind === 'output.mp4' ? 'output' : 'source';
    const allowed = await authorizeMediaAccess(
      req,
      req.params.jobId,
      record.state.ownerUid || 'workspace',
      kind,
    );
    if (!allowed) {
      res.status(403).json({ error: 'Unauthorized media stream access.' });
      return;
    }

    const filePath = kind === 'output' ? record.outputVideoPath : record.sourceVideoPath;
    if (!filePath) {
      res.status(404).json({ error: 'Rendered video is not ready yet.' });
      return;
    }

    try {
      const isDownload = req.query.download === '1' && kind === 'output';
      if (isDownload) {
        await markJobDownloaded(req.params.jobId);
      }
      const downloadName = isDownload
        ? `khmer-dubbed-${path.parse(record.state.metadata.filename || 'video').name || 'video'}.mp4`
        : undefined;
      const ext = path.extname(filePath).toLowerCase();
      const mime = ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';
      await streamFileWithRanges(req, res, filePath, mime, downloadName);
    } catch {
      res.status(404).json({ error: 'Video file missing.' });
    }
  });

  // Stream aligned Khmer segment audio WAV (verified signed media token OR Bearer ownership)
  app.get('/api/jobs/:jobId/segments/:segId/audio', async (req, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record || !isValidId(req.params.segId)) {
      res.status(404).json({ error: 'Audio clip not found.' });
      return;
    }
    const allowed = await authorizeMediaAccess(
      req,
      req.params.jobId,
      record.state.ownerUid || 'workspace',
      `seg_${req.params.segId}`,
    );
    if (!allowed) {
      res.status(403).json({ error: 'Unauthorized audio access.' });
      return;
    }
    try {
      const alignedPath = resolveInsideDir(record.jobDir, `seg_${req.params.segId}_aligned.wav`);
      await streamFileWithRanges(req, res, alignedPath, 'audio/wav');
    } catch {
      res.status(404).json({ error: 'Segment audio not generated yet.' });
    }
  });

  // Cloudflare R2 & Workspace Storage Explorer
  app.get('/api/storage/overview', requireAuth, async (req: AuthenticatedRequest, res) => {
    const overview = await getStorageOverviewForActor(req.authUser!.uid, req.authUser!.isAdmin);
    res.json(overview);
  });

  app.post('/api/storage/presign-upload', requireAuth, apiWriteLimiter, async (req: AuthenticatedRequest, res) => {
    if (!isR2Configured()) {
      res.status(503).json({
        error: 'Cloudflare R2 credentials are not configured yet. Using workspace chunked upload.',
      });
      return;
    }
    const jobId = typeof req.body?.jobId === 'string' && isValidId(req.body.jobId)
      ? req.body.jobId
      : `job_${Date.now().toString(36)}`;
    const filename = typeof req.body?.filename === 'string' ? req.body.filename : 'video.mp4';
    const contentType = typeof req.body?.contentType === 'string' ? req.body.contentType : 'video/mp4';

    try {
      const signed = await createPresignedR2PutUrl({
        ownerUid: req.authUser!.uid,
        jobId,
        assetKind: 'source',
        filename,
        contentType,
      });
      res.json(signed);
    } catch {
      res.status(500).json({ error: 'Failed to sign Cloudflare R2 upload URL.' });
    }
  });

  app.post('/api/storage/presign-download', requireAuth, async (req: AuthenticatedRequest, res) => {
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : '';
    const objectKey = typeof req.body?.objectKey === 'string' ? req.body.objectKey : '';
    const filename = typeof req.body?.filename === 'string' ? req.body.filename : undefined;
    const record = getJobRecord(jobId);
    if (!record || !canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    if (!isR2Configured()) {
      res.status(400).json({ error: 'Cloudflare R2 is not configured; use the signed workspace download link.' });
      return;
    }
    try {
      const exists = await doesR2ObjectExist(objectKey);
      if (!exists) {
        res.status(404).json({ error: 'Object is not synced to R2 yet; using workspace stream.' });
        return;
      }
      const ext = path.extname(filename || objectKey).toLowerCase();
      const contentType =
        ext === '.mp4'
          ? 'video/mp4'
          : ext === '.mov'
            ? 'video/quicktime'
            : ext === '.webm'
              ? 'video/webm'
              : ext === '.wav'
                ? 'audio/wav'
                : ext === '.mp3'
                  ? 'audio/mpeg'
                  : undefined;
      const signed = await createPresignedR2GetUrl({
        objectKey,
        downloadFilename: filename,
        contentType,
      });
      res.json(signed);
    } catch {
      res.status(500).json({ error: 'Unable to generate Cloudflare R2 presigned download URL.' });
    }
  });

  app.delete('/api/storage/object', requireAuth, async (req: AuthenticatedRequest, res) => {
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : '';
    const filename = typeof req.body?.filename === 'string' ? req.body.filename : '';
    const objectKey = typeof req.body?.objectKey === 'string' ? req.body.objectKey : '';
    const record = getJobRecord(jobId);
    if (!record || !canAccessJob(record.state.ownerUid, req.authUser!)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }
    if (!filename || filename.startsWith('source.')) {
      res.status(400).json({ error: 'Delete the whole project from History to remove the primary source video.' });
      return;
    }
    try {
      const target = resolveInsideDir(record.jobDir, path.basename(filename));
      await fsp.unlink(target).catch(() => {});
      if (target === record.outputVideoPath) {
        record.outputVideoPath = undefined;
        record.state.outputVideoUrl = undefined;
      }
      if (objectKey && isR2Configured()) {
        await deleteSingleR2Object(objectKey).catch(() => {});
      }
      res.json({ ok: true });
    } catch {
      res.status(400).json({ error: 'Invalid storage asset.' });
    }
  });

  // Protected Admin Console APIs
  app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
    const data = await getAdminOverviewData();
    res.json(data);
  });

  app.patch('/api/admin/settings', requireAdmin, async (req, res) => {
    const updated = await updatePlatformSettings(req.body ?? {});
    res.json(updated);
  });

  app.post('/api/admin/jobs/:jobId/retry', requireAdmin, async (req, res) => {
    const record = getJobRecord(req.params.jobId);
    if (!record) {
      res.status(404).json({ error: 'Job not found.' });
      return;
    }
    await triggerRetryNow(req.params.jobId);
    res.json(serializeJobForClient(record));
  });

  // Multer & API error handler
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: UPLOAD_ERRORS.PAYLOAD_TOO_LARGE });
        return;
      }
      res.status(400).json({ error: UPLOAD_ERRORS.UNAVAILABLE });
      return;
    }
    if (err) {
      const status =
        typeof (err as { status?: number }).status === 'number'
          ? (err as { status: number }).status
          : 500;
      if (status === 413) {
        res.status(413).json({ error: UPLOAD_ERRORS.PAYLOAD_TOO_LARGE });
        return;
      }
      res.status(status >= 400 ? status : 500).json({
        error: err instanceof Error ? err.message : UPLOAD_ERRORS.UNAVAILABLE,
      });
      return;
    }
    next();
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Chinese Video Khmer AI Dubbing server listening on http://0.0.0.0:${PORT}`);
  });
  server.requestTimeout = 10 * 60 * 1000;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
