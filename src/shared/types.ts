export type DubbingMode = 'khmer_dub' | 'khmer_sub' | 'khmer_dub_sub' | 'dual_sub';

export type VoiceGender = 'male' | 'female';

export type GeminiVoiceName = 'Charon' | 'Fenrir' | 'Puck' | 'Kore' | 'Zephyr';

export type AppLanguage = 'en' | 'km';

export type AppRoutePath =
  | '/'
  | '/login'
  | '/register'
  | '/dashboard'
  | '/translator'
  | '/upload'
  | '/editor/translation'
  | '/editor/subtitles'
  | '/preview'
  | '/export'
  | '/history'
  | '/storage'
  | '/settings'
  | '/admin';

export type PipelineStage =
  | 'idle'
  | 'extracting_audio'
  | 'transcribing'
  | 'translating'
  | 'synthesizing_tts'
  | 'syncing_audio'
  | 'ready'
  | 'rendering'
  | 'completed'
  | 'cancelled'
  | 'error';

export type PipelineStepKey =
  | 'upload'
  | 'extract_audio'
  | 'transcribe'
  | 'translate'
  | 'tts'
  | 'sync_audio'
  | 'render'
  | 'download';

export type StepStatus = 'waiting' | 'processing' | 'completed' | 'failed';

export interface PipelineStepState {
  key: PipelineStepKey;
  label: string;
  status: StepStatus;
  detail?: string;
}

export interface ModelConfig {
  analysisPrimary: string;
  analysisFallback: string;
  transcribePrimary: string;
  transcribeFallback: string;
  ttsPrimary: string;
  ttsFallback: string;
}

export interface RetryState {
  attempt: number;
  maxAttempts: number;
  remainingSeconds: number;
  waitingForRetry: boolean;
  activeModel: string;
  fallbackActive: boolean;
}

export type TtsProviderId =
  | 'edge-km-neural'
  | 'gemini-3.8-flash-lite-tts'
  | 'gemini-3.8-flash-tts'
  | 'google-km-tts';

export interface SubtitleSegment {
  id: string;
  startTime: number;
  endTime: number;
  speaker: string;
  gender: VoiceGender;
  voiceName: GeminiVoiceName;
  emotion: string;
  chineseText: string;
  khmerText: string;
  speed: number;
  audioStatus: 'pending' | 'generating' | 'ready' | 'error';
  audioDuration?: number;
  rawDuration?: number;
  appliedTempo?: number;
  audioSizeBytes?: number;
  audioFilePath?: string;
  ttsProvider?: string;
  ttsVoiceId?: string;
  audioUrl?: string;
  r2ClipKey?: string;
  errorMessage?: string;
}

export interface VideoMetadata {
  filename: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  sizeBytes: number;
}

export interface JobStorageKeys {
  provider: 'cloudflare_r2' | 'local_workspace';
  sourceKey?: string;
  audioKey?: string;
  subtitleKey?: string;
  outputKey?: string;
}

export interface DubbingJob {
  jobId: string;
  ownerUid?: string;
  ownerEmail?: string;
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  queueStatus?: 'idle' | 'queued' | 'running';
  queuePosition?: number;
  stage: PipelineStage;
  progress: number;
  statusMessage: string;
  error?: string;
  failedStep?: PipelineStepKey;
  steps: PipelineStepState[];
  retryState?: RetryState;
  modelConfig: ModelConfig;
  activeModel?: string;
  chineseTranscript?: string;
  videoUrl: string;
  outputVideoUrl?: string;
  downloadedAt?: number;
  metadata: VideoMetadata;
  waveform: number[];
  segments: SubtitleSegment[];
  dubbingMode: DubbingMode;
  originalVolume: number;
  khmerVolume: number;
  dualSubUseKhmerVoice: boolean;
  storageKeys?: JobStorageKeys;
}

export interface PlatformSettings {
  enabledModes: DubbingMode[];
  maxUploadSizeMb: number;
  defaultAnalysisModel: string;
  defaultTtsProvider: string;
  updatedAt: number;
}

export interface UserProfileRecord {
  uid: string;
  email: string;
  displayName: string;
  preferredLanguage: AppLanguage;
  defaultMode: DubbingMode;
  storageUsedBytes: number;
  totalProjects: number;
  isAdmin?: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export type StorageAssetKind = 'source' | 'audio' | 'tts_clip' | 'subtitle' | 'output' | 'temp';

export interface StorageAssetItem {
  id: string;
  jobId: string;
  projectTitle: string;
  assetKind: StorageAssetKind;
  filename: string;
  objectKey: string;
  sizeBytes: number;
  provider: 'cloudflare_r2' | 'local_workspace';
  downloadUrl?: string;
  updatedAt: number;
}

export interface StorageOverviewResponse {
  provider: 'cloudflare_r2' | 'local_workspace';
  r2Configured: boolean;
  bucketName: string | null;
  totalBytes: number;
  assetCount: number;
  assets: StorageAssetItem[];
}

export interface AdminUserSummary {
  uid: string;
  email: string;
  displayName: string;
  projectCount: number;
  storageBytes: number;
  lastActiveAt: number;
}

export interface AdminErrorItem {
  jobId: string;
  ownerEmail: string;
  title: string;
  failedStep: string;
  message: string;
  updatedAt: number;
}

export interface AdminOverviewResponse {
  users: AdminUserSummary[];
  jobs: DubbingJob[];
  errors: AdminErrorItem[];
  storageTotalBytes: number;
  r2Configured: boolean;
  supabaseConfigured: boolean;
  activeWorkers: number;
  queuedWorkers: number;
  platformSettings: PlatformSettings;
}
