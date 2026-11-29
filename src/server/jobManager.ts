import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  classifyGeminiError,
  computeRealPipelineProgress,
  createInitialPipelineSteps,
  sanitizeModelConfig,
  setPipelineStepStatus,
} from '../shared/pipelineUtils.ts';
import { resolveTimelineConflicts, generateAssSubtitleContent, formatTimecode } from '../shared/subtitles.ts';
import type {
  AdminErrorItem,
  AdminOverviewResponse,
  AdminUserSummary,
  DubbingJob,
  DubbingMode,
  GeminiVoiceName,
  ModelConfig,
  PipelineStepKey,
  PlatformSettings,
  StorageAssetItem,
  StorageOverviewResponse,
  SubtitleSegment,
  VideoMetadata,
  VoiceGender,
} from '../shared/types.ts';
import {
  alignSegmentAudio,
  extractMediaTracks,
  probeVideo,
  renderFinalVideo,
  validateAudioFile,
} from './ffmpeg.ts';
import {
  analyzeVideoAndTranslateToKhmer,
  getInitialModelConfig,
  type RetryHooks,
  transcribeChineseAudio,
} from './geminiService.ts';
import { synthesizeVerifiedKhmerSpeech } from './khmerTtsService.ts';
import { signMediaToken } from './authMiddleware.ts';
import {
  buildR2ObjectKey,
  collectLocalJobStorageAssets,
  deleteR2ObjectsByPrefix,
  getR2BucketName,
  isR2Configured,
  uploadFileToR2,
} from './r2StorageService.ts';
import {
  isSupabaseConfigured,
  syncPlatformSettingsToSupabase,
  syncProjectToSupabase,
  syncUserProfileToSupabase,
} from './supabaseStore.ts';

export const JOBS_ROOT = path.resolve('/tmp', 'khmerdub-jobs');
const PLATFORM_CONFIG_PATH = path.resolve(JOBS_ROOT, '_platform_config.json');
const USERS_DB_PATH = path.resolve(JOBS_ROOT, '_users.json');
const MAX_CONCURRENT_WORKERS = 2;

export interface StoredUserAccount {
  uid: string;
  email: string;
  displayName: string;
  preferredLanguage: 'en' | 'km';
  defaultMode: DubbingMode;
  provider: string;
  lastLoginAt: number;
  createdAt: number;
}

const registeredUsers = new Map<string, StoredUserAccount>();

interface InternalSegmentPaths {
  rawWavPath?: string;
  alignedWavPath?: string;
}

export interface InternalJobRecord {
  state: DubbingJob;
  jobDir: string;
  sourceVideoPath: string;
  analysisMp3Path?: string;
  analysisVideoPath?: string;
  origWavPath?: string;
  outputVideoPath?: string;
  segmentPaths: Map<string, InternalSegmentPaths>;
  abortController: AbortController | null;
  extractionAbortController?: AbortController | null;
  extractionPromise?: Promise<void>;
  isPipelineRunning: boolean;
  isRendering: boolean;
  inFlightTtsIds: Set<string>;
  wakeRetryFn: (() => void) | null;
}

const jobs = new Map<string, InternalJobRecord>();
const pendingQueue: Array<{ jobId: string; forceRestart: boolean }> = [];
let activePipelineWorkers = 0;

let platformSettingsCache: PlatformSettings = {
  enabledModes: ['khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub'],
  maxUploadSizeMb: 500,
  defaultAnalysisModel: 'gemini-2.5-flash',
  defaultTtsProvider: 'edge-km-neural',
  updatedAt: Date.now(),
};

export function getPlatformSettings(): PlatformSettings {
  return { ...platformSettingsCache };
}

export async function updatePlatformSettings(
  patch: Partial<PlatformSettings>,
): Promise<PlatformSettings> {
  const validModes: DubbingMode[] = ['khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub'];
  const nextModes = Array.isArray(patch.enabledModes)
    ? patch.enabledModes.filter((m): m is DubbingMode => validModes.includes(m))
    : platformSettingsCache.enabledModes;

  platformSettingsCache = {
    enabledModes: nextModes.length > 0 ? nextModes : platformSettingsCache.enabledModes,
    maxUploadSizeMb:
      typeof patch.maxUploadSizeMb === 'number' && patch.maxUploadSizeMb >= 10 && patch.maxUploadSizeMb <= 2048
        ? Math.round(patch.maxUploadSizeMb)
        : platformSettingsCache.maxUploadSizeMb,
    defaultAnalysisModel:
      typeof patch.defaultAnalysisModel === 'string' && patch.defaultAnalysisModel.trim()
        ? patch.defaultAnalysisModel.trim().slice(0, 100)
        : platformSettingsCache.defaultAnalysisModel,
    defaultTtsProvider:
      typeof patch.defaultTtsProvider === 'string' && patch.defaultTtsProvider.trim()
        ? patch.defaultTtsProvider.trim().slice(0, 100)
        : platformSettingsCache.defaultTtsProvider,
    updatedAt: Date.now(),
  };

  await fs.mkdir(JOBS_ROOT, { recursive: true });
  await fs.writeFile(PLATFORM_CONFIG_PATH, JSON.stringify(platformSettingsCache, null, 2), 'utf8').catch(() => {});
  void syncPlatformSettingsToSupabase(platformSettingsCache);
  return getPlatformSettings();
}

export function isValidId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

export function resolveInsideDir(baseDir: string, ...segments: string[]): string {
  const resolved = path.resolve(baseDir, ...segments);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid file path outside workspace boundary.');
  }
  return resolved;
}

async function fileExists(targetPath: string | undefined): Promise<boolean> {
  if (!targetPath) return false;
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function persistJobState(record: InternalJobRecord): Promise<void> {
  record.state.updatedAt = Date.now();
  try {
    const statePath = resolveInsideDir(record.jobDir, 'job_state.json');
    const tempPath = resolveInsideDir(record.jobDir, 'job_state.json.tmp');
    await fs.writeFile(tempPath, JSON.stringify(record.state, null, 2), 'utf8');
    await fs.rename(tempPath, statePath);
    void syncProjectToSupabase(record.state);
  } catch {
    // Non-fatal persistence safeguard
  }
}

export function serializeJobForClient(record: InternalJobRecord): DubbingJob {
  const s = record.state;
  const owner = s.ownerUid || 'workspace';
  const srcSig = signMediaToken(s.jobId, owner, 'source');
  const videoUrl = `/api/jobs/${s.jobId}/media/source?st=${encodeURIComponent(srcSig.token)}&exp=${srcSig.expires}`;

  let outputVideoUrl: string | undefined;
  if (s.outputVideoUrl || record.outputVideoPath) {
    const outSig = signMediaToken(s.jobId, owner, 'output');
    outputVideoUrl = `/api/jobs/${s.jobId}/media/output.mp4?st=${encodeURIComponent(outSig.token)}&exp=${outSig.expires}`;
  }

  const segments = s.segments.map((seg) => {
    if (seg.audioStatus === 'ready' || seg.audioUrl) {
      const segSig = signMediaToken(s.jobId, owner, `seg_${seg.id}`);
      return {
        ...seg,
        audioUrl: `/api/jobs/${s.jobId}/segments/${seg.id}/audio?st=${encodeURIComponent(segSig.token)}&exp=${segSig.expires}`,
      };
    }
    return seg;
  });

  const qIdx = pendingQueue.findIndex((item) => item.jobId === s.jobId);
  return {
    ...s,
    queueStatus: record.isPipelineRunning || record.isRendering ? 'running' : qIdx >= 0 ? 'queued' : 'idle',
    queuePosition: qIdx >= 0 ? qIdx + 1 : undefined,
    videoUrl,
    outputVideoUrl,
    segments,
  };
}

export async function ensureJobsRoot(): Promise<void> {
  await fs.mkdir(JOBS_ROOT, { recursive: true });
  try {
    const cfgRaw = await fs.readFile(PLATFORM_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(cfgRaw) as Partial<PlatformSettings>;
    if (Array.isArray(parsed.enabledModes) && parsed.enabledModes.length > 0) {
      platformSettingsCache = { ...platformSettingsCache, ...parsed };
    }
  } catch {
    // Use defaults
  }
  try {
    const usersRaw = await fs.readFile(USERS_DB_PATH, 'utf8');
    const parsedUsers = JSON.parse(usersRaw) as StoredUserAccount[];
    if (Array.isArray(parsedUsers)) {
      for (const u of parsedUsers) {
        if (u?.uid) registeredUsers.set(u.uid, u);
      }
    }
  } catch {
    // No saved users yet
  }
  await hydrateSavedJobs();
}

export async function recordAuthenticatedUserLogin(params: {
  uid: string;
  email: string;
  displayName?: string;
  preferredLanguage?: 'en' | 'km';
  defaultMode?: DubbingMode;
  provider?: string;
}): Promise<StoredUserAccount> {
  const existing = registeredUsers.get(params.uid);
  const now = Date.now();
  const next: StoredUserAccount = {
    uid: params.uid,
    email: params.email,
    displayName:
      params.displayName?.trim() ||
      existing?.displayName ||
      params.email.split('@')[0] ||
      'Creator',
    preferredLanguage: params.preferredLanguage || existing?.preferredLanguage || 'en',
    defaultMode: params.defaultMode || existing?.defaultMode || 'khmer_dub_sub',
    provider: params.provider || existing?.provider || 'google.com',
    lastLoginAt: now,
    createdAt: existing?.createdAt || now,
  };
  registeredUsers.set(params.uid, next);
  await fs.mkdir(JOBS_ROOT, { recursive: true });
  await fs
    .writeFile(USERS_DB_PATH, JSON.stringify(Array.from(registeredUsers.values()), null, 2), 'utf8')
    .catch(() => {});
  void syncUserProfileToSupabase(next);
  return next;
}

async function hydrateSavedJobs(): Promise<void> {
  try {
    const entries = await fs.readdir(JOBS_ROOT, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('_') || !isValidId(entry.name)) continue;
      if (jobs.has(entry.name)) continue;

      const jobDir = resolveInsideDir(JOBS_ROOT, entry.name);
      const statePath = resolveInsideDir(jobDir, 'job_state.json');
      try {
        const raw = await fs.readFile(statePath, 'utf8');
        const saved = JSON.parse(raw) as DubbingJob;
        if (!saved?.jobId || !isValidId(saved.jobId)) continue;

        // Find source video file
        const dirFiles = await fs.readdir(jobDir);
        const sourceFile = dirFiles.find((f) => f.startsWith('source.'));
        if (!sourceFile) continue;

        const sourceVideoPath = resolveInsideDir(jobDir, sourceFile);
        const analysisMp3Path = resolveInsideDir(jobDir, 'analysis_audio.mp3');
        const analysisVideoPath = resolveInsideDir(jobDir, 'analysis_video.mp4');
        const origWavPath = resolveInsideDir(jobDir, 'orig_audio.wav');
        const outputCandidate = resolveInsideDir(jobDir, 'final_khmer_dubbed.mp4');

        // Recover any interrupted 'processing' steps into 'waiting' so user can resume cleanly
        if (Array.isArray(saved.steps)) {
          saved.steps = saved.steps.map((s) =>
            s.status === 'processing' ? { ...s, status: 'waiting' } : s,
          );
        } else {
          saved.steps = createInitialPipelineSteps(true);
        }

        if (
          saved.stage === 'extracting_audio' ||
          saved.stage === 'transcribing' ||
          saved.stage === 'translating' ||
          saved.stage === 'synthesizing_tts' ||
          saved.stage === 'syncing_audio' ||
          saved.stage === 'rendering'
        ) {
          saved.stage = 'cancelled';
          saved.statusMessage = 'Saved progress restored. Click Resume to continue.';
        }
        saved.retryState = undefined;
        saved.modelConfig = sanitizeModelConfig(saved.modelConfig, getInitialModelConfig());

        const segmentPaths = new Map<string, InternalSegmentPaths>();
        for (const seg of saved.segments || []) {
          if (!isValidId(seg.id)) continue;
          const rawWav = resolveInsideDir(jobDir, `seg_${seg.id}_raw.wav`);
          const alignedWav = resolveInsideDir(jobDir, `seg_${seg.id}_aligned.wav`);
          let alignedValid = false;
          try {
            const info = await validateAudioFile(alignedWav);
            alignedValid = true;
            seg.audioSizeBytes = seg.audioSizeBytes ?? info.sizeBytes;
            seg.audioDuration = seg.audioDuration ?? Number(info.duration.toFixed(2));
            seg.audioFilePath = path.basename(alignedWav);
            seg.ttsProvider = seg.ttsProvider || saved.activeModel || 'Gemini TTS';
            seg.ttsVoiceId = seg.ttsVoiceId || seg.voiceName;
          } catch {
            alignedValid = false;
          }

          if (alignedValid) {
            segmentPaths.set(seg.id, {
              rawWavPath: (await fileExists(rawWav)) ? rawWav : undefined,
              alignedWavPath: alignedWav,
            });
          } else if (seg.audioStatus === 'generating' || seg.audioStatus === 'ready') {
            seg.audioStatus = 'pending';
          }
        }

        jobs.set(saved.jobId, {
          state: saved,
          jobDir,
          sourceVideoPath,
          analysisMp3Path: (await fileExists(analysisMp3Path)) ? analysisMp3Path : undefined,
          analysisVideoPath: (await fileExists(analysisVideoPath)) ? analysisVideoPath : undefined,
          origWavPath: (await fileExists(origWavPath)) ? origWavPath : undefined,
          outputVideoPath: (await fileExists(outputCandidate)) ? outputCandidate : undefined,
          segmentPaths,
          abortController: null,
          isPipelineRunning: false,
          isRendering: false,
          inFlightTtsIds: new Set(),
          wakeRetryFn: null,
        });
      } catch {
        // Ignore corrupted or incomplete directory
      }
    }
  } catch {
    // Ignore
  }
}

export function getJobRecord(jobId: string): InternalJobRecord | undefined {
  if (!isValidId(jobId)) return undefined;
  return jobs.get(jobId);
}

function waitWithSignal(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new Error('Operation cancelled'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new Error('Operation cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function ensureTracksExtracted(
  record: InternalJobRecord,
  signal?: AbortSignal,
): Promise<void> {
  const alreadyReady =
    (await fileExists(record.analysisMp3Path)) &&
    (await fileExists(record.analysisVideoPath)) &&
    (await fileExists(record.origWavPath));
  if (alreadyReady) {
    return;
  }

  if (record.extractionPromise) {
    await waitWithSignal(record.extractionPromise, signal);
    const readyAfterWait =
      (await fileExists(record.analysisMp3Path)) &&
      (await fileExists(record.analysisVideoPath)) &&
      (await fileExists(record.origWavPath));
    if (readyAfterWait) {
      return;
    }
  }

  const extractionController = new AbortController();
  record.extractionAbortController = extractionController;
  const onCallerAbort = () => extractionController.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });

  const task = (async () => {
    const tracks = await extractMediaTracks(
      record.sourceVideoPath,
      record.state.metadata,
      record.jobDir,
      extractionController.signal,
    );
    record.analysisMp3Path = tracks.analysisMp3Path;
    record.analysisVideoPath = tracks.analysisVideoPath;
    record.origWavPath = tracks.origWavPath;
    record.state.waveform = tracks.waveform;
    record.state.steps = setPipelineStepStatus(record.state.steps, 'extract_audio', 'completed');
    record.state.progress = computeRealPipelineProgress(record.state.steps);
    if (!record.isPipelineRunning && record.state.stage === 'idle') {
      record.state.statusMessage =
        'Video uploaded and audio extracted. Ready for Chinese-to-Khmer AI dubbing.';
    }
    await persistJobState(record);

    if (isR2Configured() && record.state.storageKeys?.audioKey) {
      void uploadFileToR2({
        localPath: tracks.origWavPath,
        objectKey: record.state.storageKeys.audioKey,
        contentType: 'audio/wav',
      }).catch(() => {});
    }
  })().finally(() => {
    signal?.removeEventListener('abort', onCallerAbort);
    if (record.extractionAbortController === extractionController) {
      record.extractionAbortController = null;
    }
    if (record.extractionPromise === task) {
      record.extractionPromise = undefined;
    }
  });

  record.extractionPromise = task;
  await waitWithSignal(task, signal);
}

export async function createJobFromVideoFile(
  tempFilePath: string,
  originalFilename: string,
  options: { moveSource?: boolean; ownerUid?: string; ownerEmail?: string; title?: string } = {},
): Promise<DubbingJob> {
  await ensureJobsRoot();
  const jobId = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const jobDir = resolveInsideDir(JOBS_ROOT, jobId);
  await fs.mkdir(jobDir, { recursive: true });

  const ext = path.extname(originalFilename).toLowerCase() || '.mp4';
  const safeExt = ['.mp4', '.mov', '.webm', '.m4v'].includes(ext) ? ext : '.mp4';
  const sourceVideoPath = resolveInsideDir(jobDir, `source${safeExt}`);

  const isTemp =
    Boolean(options.moveSource) ||
    tempFilePath.startsWith(JOBS_ROOT + path.sep) ||
    tempFilePath.startsWith('/tmp/');

  if (isTemp) {
    try {
      await fs.rename(tempFilePath, sourceVideoPath);
    } catch {
      await fs.copyFile(tempFilePath, sourceVideoPath);
      await fs.unlink(tempFilePath).catch(() => {});
    }
  } else {
    await fs.copyFile(tempFilePath, sourceVideoPath);
  }

  let metadata: VideoMetadata;
  try {
    metadata = await probeVideo(sourceVideoPath, originalFilename);
  } catch (err) {
    await fs.rm(jobDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  const steps = createInitialPipelineSteps(true);
  const placeholderWaveform = Array.from({ length: 60 }, (_, idx) =>
    Number((0.18 + 0.14 * Math.abs(Math.sin(idx * 0.45))).toFixed(3)),
  );

  const ownerUid = options.ownerUid || 'workspace';
  const now = Date.now();
  const sourceKey = buildR2ObjectKey(ownerUid, jobId, 'source', path.basename(sourceVideoPath));
  const audioKey = buildR2ObjectKey(ownerUid, jobId, 'audio', 'orig_audio.wav');
  const provider: 'cloudflare_r2' | 'local_workspace' = isR2Configured()
    ? 'cloudflare_r2'
    : 'local_workspace';

  const state: DubbingJob = {
    jobId,
    ownerUid,
    ownerEmail: options.ownerEmail,
    title: options.title || path.parse(originalFilename).name || 'Untitled Project',
    createdAt: now,
    updatedAt: now,
    queueStatus: 'idle',
    stage: 'idle',
    progress: computeRealPipelineProgress(steps),
    statusMessage: 'Video uploaded. Preparing audio extraction & AI dubbing...',
    steps,
    modelConfig: getInitialModelConfig(),
    videoUrl: `/api/jobs/${jobId}/media/source`,
    metadata,
    waveform: placeholderWaveform,
    segments: [],
    dubbingMode: 'khmer_dub_sub',
    originalVolume: 0.15,
    khmerVolume: 1.0,
    dualSubUseKhmerVoice: true,
    storageKeys: {
      provider,
      sourceKey,
      audioKey,
    },
  };

  const record: InternalJobRecord = {
    state,
    jobDir,
    sourceVideoPath,
    segmentPaths: new Map(),
    abortController: null,
    extractionAbortController: null,
    isPipelineRunning: false,
    isRendering: false,
    inFlightTtsIds: new Set(),
    wakeRetryFn: null,
  };

  jobs.set(jobId, record);
  await persistJobState(record);

  if (isR2Configured()) {
    void uploadFileToR2({
      localPath: sourceVideoPath,
      objectKey: sourceKey,
      contentType: safeExt === '.webm' ? 'video/webm' : safeExt === '.mov' ? 'video/quicktime' : 'video/mp4',
    }).catch(() => {});
  }

  // Start FFmpeg track extraction in background so upload completion responds immediately after ffprobe
  void ensureTracksExtracted(record).catch(() => {});

  return serializeJobForClient(record);
}

export function enqueueAnalysisPipeline(
  jobId: string,
  options: { forceRestart?: boolean } = {},
): { started: boolean; queued: boolean; alreadyRunning: boolean; job: DubbingJob } {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');

  if (record.isPipelineRunning) {
    return { started: false, queued: false, alreadyRunning: true, job: serializeJobForClient(record) };
  }

  const alreadyQueued = pendingQueue.some((item) => item.jobId === jobId);
  if (alreadyQueued) {
    return { started: false, queued: true, alreadyRunning: false, job: serializeJobForClient(record) };
  }

  if (activePipelineWorkers >= MAX_CONCURRENT_WORKERS) {
    pendingQueue.push({ jobId, forceRestart: Boolean(options.forceRestart) });
    record.state.queueStatus = 'queued';
    record.state.queuePosition = pendingQueue.length;
    record.state.statusMessage = `Queued for backend worker (#${pendingQueue.length} in queue)...`;
    void persistJobState(record);
    return { started: false, queued: true, alreadyRunning: false, job: serializeJobForClient(record) };
  }

  void runQueuedAnalysisWorker(jobId, Boolean(options.forceRestart));
  return { started: true, queued: false, alreadyRunning: false, job: serializeJobForClient(record) };
}

async function runQueuedAnalysisWorker(jobId: string, forceRestart: boolean): Promise<void> {
  activePipelineWorkers++;
  try {
    await startAnalysisPipeline(jobId, { forceRestart });
  } finally {
    activePipelineWorkers = Math.max(0, activePipelineWorkers - 1);
    const next = pendingQueue.shift();
    if (next) {
      void runQueuedAnalysisWorker(next.jobId, next.forceRestart);
    }
  }
}

export async function cancelJobExecution(jobId: string): Promise<DubbingJob | null> {
  const record = getJobRecord(jobId);
  if (!record) return null;

  if (record.abortController) {
    record.abortController.abort();
    record.abortController = null;
  }
  record.wakeRetryFn = null;
  record.isPipelineRunning = false;
  record.isRendering = false;
  record.state.retryState = undefined;

  // Convert any currently 'processing' step to 'waiting' so user can resume seamlessly
  record.state.steps = record.state.steps.map((s) =>
    s.status === 'processing' ? { ...s, status: 'waiting' } : s,
  );

  if (
    record.state.stage !== 'idle' &&
    record.state.stage !== 'ready' &&
    record.state.stage !== 'completed'
  ) {
    record.state.stage = 'cancelled';
    record.state.statusMessage =
      'Processing paused. Your uploaded video and completed steps are saved.';
  }

  record.state.progress = computeRealPipelineProgress(record.state.steps);
  await persistJobState(record);
  return record.state;
}

function getStepStatus(record: InternalJobRecord, key: PipelineStepKey) {
  return record.state.steps.find((s) => s.key === key)?.status ?? 'waiting';
}

export async function startAnalysisPipeline(
  jobId: string,
  options: { forceRestart?: boolean } = {},
): Promise<{ started: boolean; alreadyRunning: boolean; job: DubbingJob }> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');

  // Prevent duplicate concurrent API requests for the same job
  if (record.isPipelineRunning) {
    return { started: false, alreadyRunning: true, job: record.state };
  }

  record.isPipelineRunning = true;
  const controller = new AbortController();
  record.abortController = controller;
  const signal = controller.signal;

  if (options.forceRestart) {
    let resetSteps = createInitialPipelineSteps(true);
    // Keep extracted audio if files exist
    const hasExtracted =
      (await fileExists(record.analysisMp3Path)) &&
      (await fileExists(record.analysisVideoPath)) &&
      (await fileExists(record.origWavPath));
    if (hasExtracted) {
      resetSteps = setPipelineStepStatus(resetSteps, 'extract_audio', 'completed');
    }
    record.state.steps = resetSteps;
    record.state.chineseTranscript = undefined;
    record.state.segments = [];
    record.state.outputVideoUrl = undefined;
    record.outputVideoPath = undefined;
    record.state.failedStep = undefined;
    record.segmentPaths.clear();
  }

  const syncProgress = (sub?: { step: PipelineStepKey; completed: number; total: number }) => {
    record.state.progress = computeRealPipelineProgress(record.state.steps, sub);
  };

  const setStep = (key: PipelineStepKey, status: 'waiting' | 'processing' | 'completed' | 'failed', detail?: string) => {
    record.state.steps = setPipelineStepStatus(record.state.steps, key, status, detail);
    if (status === 'failed') {
      record.state.failedStep = key;
    } else if (record.state.failedStep === key && status === 'completed') {
      record.state.failedStep = undefined;
    }
    syncProgress();
  };

  const buildHooks = (stepLabel: string): RetryHooks => ({
    onModelActive: (model, fallbackActive) => {
      record.state.activeModel = model;
      if (fallbackActive) {
        record.state.statusMessage = `${stepLabel} using fallback model (${model})...`;
      }
    },
    onRetryWait: (retryState) => {
      record.state.retryState = retryState;
      if (retryState?.waitingForRetry) {
        record.state.error =
          'AI service is temporarily busy. Your video and completed work are saved. We will retry automatically.';
        record.state.statusMessage = `Retrying ${stepLabel.toLowerCase()} in ${retryState.remainingSeconds}s (Attempt ${retryState.attempt}/${retryState.maxAttempts})...`;
      } else if (retryState === undefined && record.state.stage !== 'error') {
        record.state.error = undefined;
      }
    },
    registerWake: (wakeFn) => {
      record.wakeRetryFn = wakeFn;
    },
  });

  let activeStep: PipelineStepKey = 'extract_audio';

  try {
    record.state.error = undefined;
    record.state.retryState = undefined;

    // STEP 2: Extract audio (skip if already completed & files exist)
    activeStep = 'extract_audio';
    const audioFilesReady =
      getStepStatus(record, 'extract_audio') === 'completed' &&
      (await fileExists(record.analysisMp3Path)) &&
      (await fileExists(record.analysisVideoPath)) &&
      (await fileExists(record.origWavPath));

    if (!audioFilesReady) {
      record.state.stage = 'extracting_audio';
      record.state.statusMessage = 'Extracting audio track and waveform...';
      setStep('extract_audio', 'processing');

      await ensureTracksExtracted(record, signal);
      setStep('extract_audio', 'completed');
      await persistJobState(record);
    }

    if (signal.aborted) return { started: false, alreadyRunning: false, job: record.state };

    // STEP 3: Chinese speech transcription (skip if already completed & saved)
    activeStep = 'transcribe';
    const transcribeReady =
      getStepStatus(record, 'transcribe') === 'completed' &&
      typeof record.state.chineseTranscript === 'string';

    if (!transcribeReady) {
      record.state.stage = 'transcribing';
      record.state.statusMessage = 'Transcribing Mandarin Chinese speech...';
      setStep('transcribe', 'processing');

      if (record.state.metadata.hasAudio && record.analysisMp3Path) {
        const { transcript, usedModel } = await transcribeChineseAudio({
          audioMp3Path: record.analysisMp3Path,
          modelConfig: record.state.modelConfig,
          signal,
          hooks: buildHooks('Transcribing Chinese speech'),
        });
        record.state.chineseTranscript = transcript;
        setStep('transcribe', 'completed', usedModel);
      } else {
        record.state.chineseTranscript = '';
        setStep('transcribe', 'completed', 'No audio stream');
      }
      await persistJobState(record);
    }

    if (signal.aborted) return { started: false, alreadyRunning: false, job: record.state };

    // STEP 4: Translate Chinese to Khmer (skip if segments already generated & saved)
    activeStep = 'translate';
    const translateReady =
      getStepStatus(record, 'translate') === 'completed' &&
      record.state.segments.length > 0;

    if (!translateReady) {
      record.state.stage = 'translating';
      record.state.statusMessage = 'Translating Chinese dialogue into natural Cambodian Khmer...';
      setStep('translate', 'processing');

      const { segments, usedModel } = await analyzeVideoAndTranslateToKhmer({
        analysisVideoPath: record.analysisVideoPath!,
        analysisMp3Path: record.analysisMp3Path!,
        chineseTranscript: record.state.chineseTranscript || '',
        durationSeconds: record.state.metadata.duration,
        modelConfig: record.state.modelConfig,
        signal,
        hooks: buildHooks('Translating Chinese to Khmer'),
      });

      record.state.segments = segments;
      setStep('translate', 'completed', usedModel);
      await persistJobState(record);
    }

    if (signal.aborted) return { started: false, alreadyRunning: false, job: record.state };

    if (record.state.segments.length === 0) {
      setStep('tts', 'completed', '0 lines');
      setStep('sync_audio', 'completed');
      record.state.stage = 'ready';
      record.state.statusMessage =
        'No spoken Chinese dialogue detected. You can add manual subtitles below.';
      await persistJobState(record);
      return { started: true, alreadyRunning: false, job: record.state };
    }

    // STEP 5: Generate Khmer TTS audio (only synthesize pending/error segments so saved work is preserved)
    activeStep = 'tts';
    const pendingSegments = record.state.segments.filter((s) => s.audioStatus !== 'ready');

    if (pendingSegments.length > 0 || getStepStatus(record, 'tts') !== 'completed') {
      await executePendingTtsClips(record, pendingSegments, signal, syncProgress, setStep);

      if (signal.aborted) return { started: false, alreadyRunning: false, job: record.state };

      const failedTts = record.state.segments.filter((s) => s.audioStatus === 'error');
      const readyCount = record.state.segments.filter((s) => s.audioStatus === 'ready').length;
      if (failedTts.length > 0) {
        setStep('tts', 'failed', `${failedTts.length} clip(s) failed`);
        record.state.stage = 'error';
        record.state.error =
          failedTts[0].errorMessage ||
          'Khmer TTS generation encountered an error. Completed clips are saved. Click Retry All Failed to continue.';
        record.state.statusMessage = `Saved ${readyCount}/${record.state.segments.length} Khmer voices. Click Retry All Failed to resume remaining clips.`;
        await persistJobState(record);
        return { started: true, alreadyRunning: false, job: record.state };
      }

      setStep('tts', 'completed', `${record.state.segments.length}/${record.state.segments.length} voices`);
      await persistJobState(record);
    }

    if (signal.aborted) return { started: false, alreadyRunning: false, job: record.state };

    // STEP 6 & STEP 7: Synchronize audio timing and automatically render final MP4
    activeStep = 'sync_audio';
    await runSyncAndAutoRender(record, signal, setStep);

    return { started: true, alreadyRunning: false, job: record.state };
  } catch (err) {
    if (signal.aborted) {
      return { started: false, alreadyRunning: false, job: record.state };
    }
    const classified = classifyGeminiError(err);
    setStep(activeStep, 'failed');
    record.state.stage = 'error';
    record.state.retryState = undefined;
    record.state.error = classified.userMessage;
    record.state.statusMessage = classified.userMessage;
    await persistJobState(record);
    return { started: false, alreadyRunning: false, job: record.state };
  } finally {
    record.isPipelineRunning = false;
    record.wakeRetryFn = null;
    if (record.abortController === controller) {
      record.abortController = null;
    }
  }
}

async function executePendingTtsClips(
  record: InternalJobRecord,
  pendingSegments: SubtitleSegment[],
  signal: AbortSignal,
  syncProgress: (sub?: { step: PipelineStepKey; completed: number; total: number }) => void,
  setStep: (
    key: PipelineStepKey,
    status: 'waiting' | 'processing' | 'completed' | 'failed',
    detail?: string,
  ) => void,
): Promise<void> {
  record.state.stage = 'synthesizing_tts';
  setStep('tts', 'processing');

  const total = record.state.segments.length;
  let completedCount = record.state.segments.filter((s) => s.audioStatus === 'ready').length;
  syncProgress({ step: 'tts', completed: completedCount, total });
  record.state.statusMessage = `Generating Khmer TTS voices (${completedCount}/${total})...`;
  await persistJobState(record);

  // Serialize segment synthesis (batchSize = 1) to prevent concurrent Edge Neural WebSocket drops and Gemini TTS rate limits
  const batchSize = 1;
  for (let i = 0; i < pendingSegments.length; i += batchSize) {
    if (signal.aborted) return;
    const batch = pendingSegments.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (seg) => {
        if (signal.aborted) return;
        try {
          await generateAndAlignSegment(record, seg, signal);
        } catch (err) {
          const classified = classifyGeminiError(err);
          seg.audioStatus = 'error';
          seg.errorMessage = classified.userMessage;
        } finally {
          completedCount = record.state.segments.filter((s) => s.audioStatus === 'ready').length;
          syncProgress({ step: 'tts', completed: completedCount, total });
          record.state.statusMessage = `Generating Khmer TTS voices (${completedCount}/${total})...`;
          await persistJobState(record);
        }
      }),
    );
  }
}

async function runSyncAndAutoRender(
  record: InternalJobRecord,
  signal: AbortSignal,
  setStep: (
    key: PipelineStepKey,
    status: 'waiting' | 'processing' | 'completed' | 'failed',
    detail?: string,
  ) => void,
): Promise<void> {
  // STEP 6: Synchronize audio timing
  record.state.stage = 'syncing_audio';
  record.state.statusMessage = 'Synchronizing Khmer dialogue timing with video...';
  setStep('sync_audio', 'processing');

  for (const seg of record.state.segments) {
    if (signal.aborted) return;
    const paths = record.segmentPaths.get(seg.id);
    if (paths?.rawWavPath && paths?.alignedWavPath) {
      let alignedOk = false;
      try {
        await validateAudioFile(paths.alignedWavPath);
        alignedOk = true;
      } catch {
        alignedOk = false;
      }
      if (!alignedOk) {
        await alignSegmentAudio(
          paths.rawWavPath,
          paths.alignedWavPath,
          Math.max(0.4, seg.endTime - seg.startTime),
          seg.speed,
          signal,
        );
      }
    }
  }

  setStep('sync_audio', 'completed');
  await persistJobState(record);

  if (signal.aborted || !record.origWavPath) {
    record.state.stage = 'ready';
    record.state.error = undefined;
    record.state.retryState = undefined;
    record.state.statusMessage = `Ready! ${record.state.segments.length} synchronized Khmer voice segments prepared.`;
    await persistJobState(record);
    return;
  }

  // STEP 7: Mix Khmer voice with original background audio and render final MP4
  record.isRendering = true;
  record.state.stage = 'rendering';
  setStep('render', 'processing');
  record.state.statusMessage =
    'Mixing Khmer voices with background audio, adding subtitles, and rendering final MP4...';
  await persistJobState(record);

  try {
    const segsWithPaths = record.state.segments.map((seg) => ({
      ...seg,
      alignedPath: record.segmentPaths.get(seg.id)?.alignedWavPath,
    }));

    const outputPath = await renderFinalVideo({
      jobDir: record.jobDir,
      sourceVideoPath: record.sourceVideoPath,
      origWavPath: record.origWavPath,
      segments: segsWithPaths,
      metadata: record.state.metadata,
      mode: record.state.dubbingMode,
      originalVolume: record.state.originalVolume,
      khmerVolume: record.state.khmerVolume,
      dualSubUseKhmerVoice: record.state.dualSubUseKhmerVoice,
      signal,
    });

    record.outputVideoPath = outputPath;
    setStep('upload', 'completed');
    setStep('render', 'completed');
    record.state.stage = 'completed';
    record.state.error = undefined;
    record.state.retryState = undefined;
    record.state.progress = computeRealPipelineProgress(record.state.steps);
    record.state.outputVideoUrl = `/api/jobs/${record.state.jobId}/media/output.mp4?v=${Date.now()}`;
    record.state.statusMessage =
      'All Khmer voices synchronized and final MP4 rendered for preview and download.';

    const ownerUid = record.state.ownerUid || 'workspace';
    const r2OutputKey = buildR2ObjectKey(ownerUid, record.state.jobId, 'output', 'final_khmer_dubbed.mp4');
    const r2SubtitleKey = buildR2ObjectKey(ownerUid, record.state.jobId, 'subtitle', 'subtitles.ass');
    record.state.storageKeys = {
      provider: isR2Configured() ? 'cloudflare_r2' : 'local_workspace',
      sourceKey: record.state.storageKeys?.sourceKey,
      audioKey: record.state.storageKeys?.audioKey,
      subtitleKey: r2SubtitleKey,
      outputKey: r2OutputKey,
    };

    if (isR2Configured()) {
      void uploadFileToR2({
        localPath: outputPath,
        objectKey: r2OutputKey,
        contentType: 'video/mp4',
      }).catch(() => {});
    }

    await persistJobState(record);
  } catch (err) {
    if (!signal.aborted) {
      const classified = classifyGeminiError(err);
      setStep('render', 'failed');
      record.state.stage = 'error';
      record.state.error = classified.userMessage;
      record.state.statusMessage = classified.userMessage;
      await persistJobState(record);
    }
  } finally {
    record.isRendering = false;
  }
}

export async function retryFailedTtsClips(
  jobId: string,
): Promise<{ started: boolean; alreadyRunning: boolean; job: DubbingJob }> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');

  if (record.isPipelineRunning || record.isRendering) {
    return { started: false, alreadyRunning: true, job: record.state };
  }

  // Only retry clips that are NOT already valid and ready
  const pendingSegments = record.state.segments.filter((s) => s.audioStatus !== 'ready');

  record.isPipelineRunning = true;
  const controller = new AbortController();
  record.abortController = controller;
  const signal = controller.signal;

  const syncProgress = (sub?: { step: PipelineStepKey; completed: number; total: number }) => {
    record.state.progress = computeRealPipelineProgress(record.state.steps, sub);
  };

  const setStep = (
    key: PipelineStepKey,
    status: 'waiting' | 'processing' | 'completed' | 'failed',
    detail?: string,
  ) => {
    record.state.steps = setPipelineStepStatus(record.state.steps, key, status, detail);
    if (status === 'failed') {
      record.state.failedStep = key;
    } else if (record.state.failedStep === key && status === 'completed') {
      record.state.failedStep = undefined;
    }
    syncProgress();
  };

  record.state.error = undefined;
  record.state.retryState = undefined;

  void (async () => {
    try {
      if (pendingSegments.length > 0) {
        await executePendingTtsClips(record, pendingSegments, signal, syncProgress, setStep);
      }

      if (signal.aborted) return;

      const failedTts = record.state.segments.filter((s) => s.audioStatus === 'error');
      const readyCount = record.state.segments.filter((s) => s.audioStatus === 'ready').length;
      if (failedTts.length > 0) {
        setStep('tts', 'failed', `${failedTts.length} clip(s) failed`);
        record.state.stage = 'error';
        record.state.error =
          failedTts[0].errorMessage ||
          'Some Khmer audio clips failed. Completed clips remain saved. Click Retry All Failed.';
        record.state.statusMessage = `Saved ${readyCount}/${record.state.segments.length} Khmer voices. Click Retry All Failed to resume remaining clips.`;
        await persistJobState(record);
        return;
      }

      setStep(
        'tts',
        'completed',
        `${record.state.segments.length}/${record.state.segments.length} voices`,
      );
      await persistJobState(record);

      await runSyncAndAutoRender(record, signal, setStep);
    } catch (err) {
      if (!signal.aborted) {
        const classified = classifyGeminiError(err);
        setStep('tts', 'failed');
        record.state.stage = 'error';
        record.state.error = classified.userMessage;
        record.state.statusMessage = classified.userMessage;
        await persistJobState(record);
      }
    } finally {
      record.isPipelineRunning = false;
      record.wakeRetryFn = null;
      if (record.abortController === controller) {
        record.abortController = null;
      }
    }
  })();

  return { started: true, alreadyRunning: false, job: record.state };
}

export async function triggerRetryNow(jobId: string): Promise<DubbingJob> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');

  // If currently sleeping in exponential backoff countdown, wake immediately
  if (record.isPipelineRunning && record.wakeRetryFn) {
    const wake = record.wakeRetryFn;
    record.wakeRetryFn = null;
    wake();
    return record.state;
  }

  // Otherwise resume pipeline from failed/waiting step without restarting completed work
  if (!record.isPipelineRunning) {
    const translateDone = getStepStatus(record, 'translate') === 'completed';
    const hasFailedTts = record.state.segments.some((s) => s.audioStatus !== 'ready');
    if (translateDone && hasFailedTts) {
      await retryFailedTtsClips(jobId);
    } else {
      void startAnalysisPipeline(jobId, { forceRestart: false });
    }
  }
  return record.state;
}

export async function generateAndAlignSegment(
  record: InternalJobRecord,
  seg: SubtitleSegment,
  signal?: AbortSignal,
): Promise<SubtitleSegment> {
  if (!isValidId(seg.id)) {
    throw new Error('Invalid segment ID');
  }
  if (record.inFlightTtsIds.has(seg.id)) {
    return seg;
  }

  record.inFlightTtsIds.add(seg.id);
  try {
    const rawWavPath = resolveInsideDir(record.jobDir, `seg_${seg.id}_raw.wav`);
    const alignedWavPath = resolveInsideDir(record.jobDir, `seg_${seg.id}_aligned.wav`);

    seg.audioStatus = 'generating';
    seg.errorMessage = undefined;

    const ttsResult = await synthesizeVerifiedKhmerSpeech({
      khmerText: seg.khmerText,
      voiceName: seg.voiceName,
      gender: seg.gender,
      emotion: seg.emotion,
      speed: seg.speed,
      outputWavPath: rawWavPath,
      modelConfig: record.state.modelConfig,
      signal,
      onAttemptUpdate: ({ providerId, fallbackActive }) => {
        record.state.activeModel = providerId;
        if (fallbackActive && record.state.retryState) {
          record.state.retryState.fallbackActive = true;
          record.state.retryState.activeModel = providerId;
        }
      },
    });

    const slotDuration = Math.max(0.4, seg.endTime - seg.startTime);
    const { rawDuration, appliedTempo, finalDuration, sizeBytes } = await alignSegmentAudio(
      rawWavPath,
      alignedWavPath,
      slotDuration,
      seg.speed,
      signal,
    );

    record.segmentPaths.set(seg.id, { rawWavPath, alignedWavPath });
    seg.audioStatus = 'ready';
    seg.ttsProvider = ttsResult.providerLabel;
    seg.ttsVoiceId = ttsResult.voiceId;
    seg.rawDuration = Number(rawDuration.toFixed(2));
    seg.appliedTempo = appliedTempo;
    seg.audioDuration = Number(finalDuration.toFixed(2));
    seg.audioSizeBytes = sizeBytes;
    seg.audioFilePath = path.basename(alignedWavPath);
    seg.audioUrl = `/api/jobs/${record.state.jobId}/segments/${seg.id}/audio?v=${Date.now()}`;

    // If all segments are now ready and pipeline isn't currently orchestrating a full batch, mark TTS & sync_audio complete
    const anyNotReady = record.state.segments.some((s) => s.audioStatus !== 'ready');
    if (!anyNotReady && record.state.segments.length > 0 && !record.isPipelineRunning) {
      record.state.steps = setPipelineStepStatus(
        record.state.steps,
        'tts',
        'completed',
        `${record.state.segments.length}/${record.state.segments.length} voices`,
      );
      record.state.steps = setPipelineStepStatus(record.state.steps, 'sync_audio', 'completed');
      if (record.state.stage === 'error') {
        record.state.stage = 'ready';
        record.state.error = undefined;
        record.state.failedStep = undefined;
        record.state.statusMessage = 'All Khmer voice clips are now ready. Click Render Final MP4 or continue.';
      }
      record.state.progress = computeRealPipelineProgress(record.state.steps);
    }

    await persistJobState(record);
    return seg;
  } finally {
    record.inFlightTtsIds.delete(seg.id);
  }
}

export async function realignExistingSegmentIfCached(
  record: InternalJobRecord,
  seg: SubtitleSegment,
): Promise<void> {
  const paths = record.segmentPaths.get(seg.id);
  if (!paths?.rawWavPath || !paths?.alignedWavPath) return;

  try {
    await fs.access(paths.rawWavPath);
    const slotDuration = Math.max(0.4, seg.endTime - seg.startTime);
    const { appliedTempo, finalDuration } = await alignSegmentAudio(
      paths.rawWavPath,
      paths.alignedWavPath,
      slotDuration,
      seg.speed,
    );
    seg.appliedTempo = appliedTempo;
    seg.audioDuration = Number(finalDuration.toFixed(2));
    seg.audioUrl = `/api/jobs/${record.state.jobId}/segments/${seg.id}/audio?v=${Date.now()}`;
    seg.audioStatus = 'ready';
    await persistJobState(record);
  } catch {
    // Ignore if raw audio not yet synthesized
  }
}

export async function updateSegment(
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
): Promise<SubtitleSegment> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');
  const seg = record.state.segments.find((s) => s.id === segId);
  if (!seg) throw new Error('Subtitle segment not found.');

  const timingOrSpeedChanged =
    updates.startTime !== undefined || updates.endTime !== undefined || updates.speed !== undefined;

  if (typeof updates.startTime === 'number') {
    seg.startTime = Math.max(0, Math.min(record.state.metadata.duration - 0.35, updates.startTime));
  }
  if (typeof updates.endTime === 'number') {
    seg.endTime = Math.max(
      seg.startTime + 0.35,
      Math.min(record.state.metadata.duration, updates.endTime),
    );
  }
  if (typeof updates.speaker === 'string') seg.speaker = updates.speaker.trim() || 'Speaker';
  if (updates.gender === 'male' || updates.gender === 'female') seg.gender = updates.gender;
  if (
    updates.voiceName &&
    (['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'] as const).includes(updates.voiceName)
  ) {
    seg.voiceName = updates.voiceName;
  }
  if (typeof updates.chineseText === 'string') seg.chineseText = updates.chineseText;
  if (typeof updates.khmerText === 'string') seg.khmerText = updates.khmerText;
  if (typeof updates.speed === 'number') {
    seg.speed = Math.max(0.7, Math.min(1.6, updates.speed));
  }

  record.state.segments = resolveTimelineConflicts(record.state.segments);
  const updatedSeg = record.state.segments.find((s) => s.id === segId)!;

  if (timingOrSpeedChanged) {
    await realignExistingSegmentIfCached(record, updatedSeg);
  } else {
    await persistJobState(record);
  }

  return updatedSeg;
}

export async function addManualSegment(
  jobId: string,
  input: {
    startTime: number;
    endTime: number;
    speaker?: string;
    gender?: VoiceGender;
    voiceName?: GeminiVoiceName;
    chineseText?: string;
    khmerText: string;
  },
): Promise<SubtitleSegment> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');

  const dur = record.state.metadata.duration;
  const startTime = Math.max(0, Math.min(dur - 0.5, input.startTime));
  const endTime = Math.max(startTime + 0.5, Math.min(dur, input.endTime));
  const gender: VoiceGender = input.gender === 'female' ? 'female' : 'male';
  const voiceName: GeminiVoiceName = input.voiceName ?? (gender === 'female' ? 'Kore' : 'Charon');

  const newSeg: SubtitleSegment = {
    id: `seg-m-${Date.now().toString(36)}`,
    startTime,
    endTime,
    speaker: input.speaker?.trim() || 'Speaker',
    gender,
    voiceName,
    emotion: 'natural',
    chineseText: input.chineseText?.trim() || '',
    khmerText: input.khmerText.trim(),
    speed: 1.0,
    audioStatus: 'pending',
  };

  record.state.segments = resolveTimelineConflicts([...record.state.segments, newSeg]);
  record.state.steps = setPipelineStepStatus(record.state.steps, 'translate', 'completed');
  await persistJobState(record);
  return record.state.segments.find((s) => s.id === newSeg.id)!;
}

export async function deleteSegment(jobId: string, segId: string): Promise<SubtitleSegment[]> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');
  record.state.segments = record.state.segments.filter((s) => s.id !== segId);
  record.segmentPaths.delete(segId);
  await persistJobState(record);
  return record.state.segments;
}

export async function updateJobSettings(
  jobId: string,
  settings: Partial<{
    dubbingMode: DubbingMode;
    originalVolume: number;
    khmerVolume: number;
    dualSubUseKhmerVoice: boolean;
  }>,
): Promise<DubbingJob> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');

  if (
    settings.dubbingMode &&
    (['khmer_dub', 'khmer_sub', 'khmer_dub_sub', 'dual_sub'] as const).includes(
      settings.dubbingMode,
    )
  ) {
    record.state.dubbingMode = settings.dubbingMode;
  }
  if (typeof settings.originalVolume === 'number') {
    record.state.originalVolume = Math.max(0, Math.min(1, settings.originalVolume));
  }
  if (typeof settings.khmerVolume === 'number') {
    record.state.khmerVolume = Math.max(0, Math.min(1.5, settings.khmerVolume));
  }
  if (typeof settings.dualSubUseKhmerVoice === 'boolean') {
    record.state.dualSubUseKhmerVoice = settings.dualSubUseKhmerVoice;
  }

  await persistJobState(record);
  return record.state;
}

export async function updateJobModelConfig(
  jobId: string,
  patch: Partial<ModelConfig>,
): Promise<DubbingJob> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');
  record.state.modelConfig = sanitizeModelConfig(patch, record.state.modelConfig);
  await persistJobState(record);
  return record.state;
}

export async function markJobDownloaded(jobId: string): Promise<DubbingJob | null> {
  const record = getJobRecord(jobId);
  if (!record) return null;
  record.state.downloadedAt = Date.now();
  record.state.steps = setPipelineStepStatus(record.state.steps, 'upload', 'completed');
  if (record.outputVideoPath || record.state.outputVideoUrl) {
    record.state.steps = setPipelineStepStatus(record.state.steps, 'render', 'completed');
  }
  record.state.steps = setPipelineStepStatus(record.state.steps, 'download', 'completed');
  record.state.progress = computeRealPipelineProgress(record.state.steps);
  await persistJobState(record);
  return serializeJobForClient(record);
}

export async function startFinalRender(jobId: string): Promise<DubbingJob> {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');
  if (!record.origWavPath) throw new Error('Original audio track is missing.');
  if (record.isRendering) return record.state;

  record.isRendering = true;
  const controller = new AbortController();
  record.abortController = controller;

  record.state.stage = 'rendering';
  record.state.error = undefined;
  record.state.retryState = undefined;
  record.state.steps = setPipelineStepStatus(record.state.steps, 'render', 'processing');
  record.state.progress = computeRealPipelineProgress(record.state.steps);
  record.state.statusMessage =
    'Mixing Cambodian Khmer voices, ducking background audio, and rendering MP4...';

  try {
    const segsWithPaths = record.state.segments.map((seg) => ({
      ...seg,
      alignedPath: record.segmentPaths.get(seg.id)?.alignedWavPath,
    }));

    const outputPath = await renderFinalVideo({
      jobDir: record.jobDir,
      sourceVideoPath: record.sourceVideoPath,
      origWavPath: record.origWavPath,
      segments: segsWithPaths,
      metadata: record.state.metadata,
      mode: record.state.dubbingMode,
      originalVolume: record.state.originalVolume,
      khmerVolume: record.state.khmerVolume,
      dualSubUseKhmerVoice: record.state.dualSubUseKhmerVoice,
      signal: controller.signal,
    });

    record.outputVideoPath = outputPath;
    record.state.steps = setPipelineStepStatus(record.state.steps, 'upload', 'completed');
    record.state.steps = setPipelineStepStatus(record.state.steps, 'render', 'completed');
    record.state.stage = 'completed';
    record.state.progress = computeRealPipelineProgress(record.state.steps);
    record.state.outputVideoUrl = `/api/jobs/${jobId}/media/output.mp4?v=${Date.now()}`;
    record.state.statusMessage = 'Final Khmer-dubbed MP4 is ready to preview and download.';

    const ownerUid = record.state.ownerUid || 'workspace';
    const r2OutputKey = buildR2ObjectKey(ownerUid, jobId, 'output', 'final_khmer_dubbed.mp4');
    const r2SubtitleKey = buildR2ObjectKey(ownerUid, jobId, 'subtitle', 'subtitles.ass');
    record.state.storageKeys = {
      provider: isR2Configured() ? 'cloudflare_r2' : 'local_workspace',
      sourceKey: record.state.storageKeys?.sourceKey,
      audioKey: record.state.storageKeys?.audioKey,
      subtitleKey: r2SubtitleKey,
      outputKey: r2OutputKey,
    };

    if (isR2Configured()) {
      void uploadFileToR2({
        localPath: outputPath,
        objectKey: r2OutputKey,
        contentType: 'video/mp4',
      }).catch(() => {});
    }

    await persistJobState(record);
    return serializeJobForClient(record);
  } catch (err) {
    if (!controller.signal.aborted) {
      const classified = classifyGeminiError(err);
      record.state.steps = setPipelineStepStatus(record.state.steps, 'render', 'failed');
      record.state.failedStep = 'render';
      record.state.stage = 'error';
      record.state.error = classified.userMessage;
      record.state.statusMessage = classified.userMessage;
      record.state.progress = computeRealPipelineProgress(record.state.steps);
      await persistJobState(record);
    }
    throw err;
  } finally {
    record.isRendering = false;
    if (record.abortController === controller) {
      record.abortController = null;
    }
  }
}

export function listJobsForActor(actorUid: string, isAdmin: boolean): DubbingJob[] {
  const result: DubbingJob[] = [];
  for (const record of jobs.values()) {
    if (isAdmin || record.state.ownerUid === actorUid) {
      result.push(serializeJobForClient(record));
    }
  }
  return result.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

export async function deleteUserJob(jobId: string): Promise<boolean> {
  const record = getJobRecord(jobId);
  if (!record) return false;

  if (record.abortController) {
    record.abortController.abort();
    record.abortController = null;
  }
  if (record.extractionAbortController) {
    record.extractionAbortController.abort();
    record.extractionAbortController = null;
  }
  const idx = pendingQueue.findIndex((q) => q.jobId === jobId);
  if (idx >= 0) pendingQueue.splice(idx, 1);

  const ownerUid = record.state.ownerUid || 'workspace';
  jobs.delete(jobId);
  await fs.rm(record.jobDir, { recursive: true, force: true }).catch(() => {});
  if (isR2Configured()) {
    const prefix = `users/${ownerUid.replace(/[^a-zA-Z0-9_-]/g, '_')}/projects/${jobId}/`;
    void deleteR2ObjectsByPrefix(prefix).catch(() => {});
  }
  return true;
}

export function buildJobSubtitleExport(
  jobId: string,
  format: 'srt' | 'ass',
): { filename: string; content: string; contentType: string } {
  const record = getJobRecord(jobId);
  if (!record) throw new Error('Job not found.');
  const baseName = path.parse(record.state.metadata.filename).name || 'subtitles';

  if (format === 'ass') {
    const mode = record.state.dubbingMode === 'dual_sub' ? 'dual_sub' : 'khmer_sub';
    return {
      filename: `${baseName}.ass`,
      content: generateAssSubtitleContent(record.state.segments, mode),
      contentType: 'text/plain; charset=utf-8',
    };
  }

  const srtLines: string[] = [];
  record.state.segments.forEach((seg, index) => {
    const start = formatTimecode(seg.startTime).replace('.', ',');
    const end = formatTimecode(seg.endTime).replace('.', ',');
    const body =
      record.state.dubbingMode === 'dual_sub' && seg.chineseText
        ? `${seg.khmerText}\n${seg.chineseText}`
        : seg.khmerText || seg.chineseText;
    srtLines.push(`${index + 1}`, `${start} --> ${end}`, body, '');
  });

  return {
    filename: `${baseName}.srt`,
    content: srtLines.join('\n'),
    contentType: 'application/x-subrip; charset=utf-8',
  };
}

export async function getStorageOverviewForActor(
  actorUid: string,
  isAdmin: boolean,
): Promise<StorageOverviewResponse> {
  const assets: StorageAssetItem[] = [];
  for (const record of jobs.values()) {
    if (!isAdmin && record.state.ownerUid !== actorUid) continue;
    const owner = record.state.ownerUid || 'workspace';
    const jobAssets = await collectLocalJobStorageAssets({
      jobId: record.state.jobId,
      jobDir: record.jobDir,
      projectTitle: record.state.title || record.state.metadata.filename,
      ownerUid: owner,
      buildSignedUrl: (kind, filename) => {
        if (kind === 'source' || kind === 'output') {
          const mediaKind = kind === 'output' ? 'output' : 'source';
          const urlKind = mediaKind === 'output' ? 'output.mp4' : 'source';
          const sig = signMediaToken(record.state.jobId, owner, mediaKind);
          return `/api/jobs/${record.state.jobId}/media/${urlKind}?st=${encodeURIComponent(sig.token)}&exp=${sig.expires}${mediaKind === 'output' ? '&download=1' : ''}`;
        }
        if (kind === 'subtitle') {
          const fmt = filename.endsWith('.ass') ? 'ass' : 'srt';
          const sig = signMediaToken(record.state.jobId, owner, `sub_${fmt}`);
          return `/api/jobs/${record.state.jobId}/subtitles/${fmt}?st=${encodeURIComponent(sig.token)}&exp=${sig.expires}`;
        }
        if (kind === 'tts_clip' && filename.startsWith('seg_') && filename.endsWith('_aligned.wav')) {
          const segId = filename.replace(/^seg_/, '').replace(/_aligned\.wav$/, '');
          const sig = signMediaToken(record.state.jobId, owner, `seg_${segId}`);
          return `/api/jobs/${record.state.jobId}/segments/${segId}/audio?st=${encodeURIComponent(sig.token)}&exp=${sig.expires}`;
        }
        return undefined;
      },
    });
    assets.push(...jobAssets);
  }

  assets.sort((a, b) => b.updatedAt - a.updatedAt);
  const totalBytes = assets.reduce((sum, item) => sum + item.sizeBytes, 0);

  return {
    provider: isR2Configured() ? 'cloudflare_r2' : 'local_workspace',
    r2Configured: isR2Configured(),
    bucketName: getR2BucketName(),
    totalBytes,
    assetCount: assets.length,
    assets,
  };
}

export async function getAdminOverviewData(): Promise<AdminOverviewResponse> {
  const allJobs: DubbingJob[] = [];
  const errors: AdminErrorItem[] = [];
  const userMap = new Map<string, AdminUserSummary>();

  const storageOverview = await getStorageOverviewForActor('admin', true);
  const bytesByJob = new Map<string, number>();
  for (const asset of storageOverview.assets) {
    bytesByJob.set(asset.jobId, (bytesByJob.get(asset.jobId) || 0) + asset.sizeBytes);
  }

  for (const storedUser of registeredUsers.values()) {
    if (!userMap.has(storedUser.uid)) {
      userMap.set(storedUser.uid, {
        uid: storedUser.uid,
        email: storedUser.email,
        displayName: storedUser.displayName,
        projectCount: 0,
        storageBytes: 0,
        lastActiveAt: storedUser.lastLoginAt,
      });
    } else {
      const existing = userMap.get(storedUser.uid)!;
      existing.displayName = storedUser.displayName || existing.displayName;
      existing.lastActiveAt = Math.max(existing.lastActiveAt, storedUser.lastLoginAt);
    }
  }

  for (const record of jobs.values()) {
    const serialized = serializeJobForClient(record);
    allJobs.push(serialized);

    const uid = serialized.ownerUid || 'workspace';
    const email = serialized.ownerEmail || 'workspace@local';
    const stored = registeredUsers.get(uid);
    const existingUser = userMap.get(uid) || {
      uid,
      email,
      displayName: stored?.displayName || email.split('@')[0],
      projectCount: 0,
      storageBytes: 0,
      lastActiveAt: 0,
    };
    existingUser.projectCount += 1;
    existingUser.storageBytes += bytesByJob.get(serialized.jobId) || serialized.metadata.sizeBytes;
    existingUser.lastActiveAt = Math.max(
      existingUser.lastActiveAt,
      serialized.updatedAt || serialized.createdAt || 0,
    );
    userMap.set(uid, existingUser);

    if (serialized.stage === 'error' || serialized.error) {
      errors.push({
        jobId: serialized.jobId,
        ownerEmail: email,
        title: serialized.title || serialized.metadata.filename,
        failedStep: serialized.failedStep || 'pipeline',
        message: serialized.error || serialized.statusMessage,
        updatedAt: serialized.updatedAt || Date.now(),
      });
    }
  }

  allJobs.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));

  return {
    users: Array.from(userMap.values()).sort((a, b) => b.lastActiveAt - a.lastActiveAt),
    jobs: allJobs,
    errors: errors.sort((a, b) => b.updatedAt - a.updatedAt),
    storageTotalBytes: storageOverview.totalBytes,
    r2Configured: isR2Configured(),
    supabaseConfigured: isSupabaseConfigured(),
    activeWorkers: activePipelineWorkers,
    queuedWorkers: pendingQueue.length,
    platformSettings: getPlatformSettings(),
  };
}

