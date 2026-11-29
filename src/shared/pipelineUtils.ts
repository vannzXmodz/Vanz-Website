import type {
  GeminiVoiceName,
  ModelConfig,
  PipelineStepKey,
  PipelineStepState,
  StepStatus,
  TtsProviderId,
  VoiceGender,
} from './types.ts';

export const ALLOWED_ANALYSIS_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  'gemini-4-argon',
  'gemini-4-neon',
] as const;

export const ALLOWED_TRANSCRIBE_MODELS = [
  'gemini-3.5-transcribe',
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

export const ALLOWED_TTS_MODELS = [
  'edge-km-neural',
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'google-km-tts',
] as const;

export const TTS_PROVIDER_LABELS: Record<string, string> = {
  'edge-km-neural': 'Edge Neural Khmer (km-KH · Native Male/Female)',
  'gemini-3.8-flash-lite-tts': 'Gemini 3.8 Flash Lite TTS',
  'gemini-3.8-flash-tts': 'Gemini 3.8 Flash TTS',
  'google-km-tts': 'Google Khmer TTS (km · Fallback)',
};

export function getTtsProviderDisplayLabel(providerOrModel?: string): string {
  if (!providerOrModel) return 'Edge Neural Khmer (km-KH)';
  return TTS_PROVIDER_LABELS[providerOrModel] || providerOrModel;
}

export function getEdgeKhmerVoiceForSegment(
  gender: VoiceGender,
  voiceName?: GeminiVoiceName,
): { voiceId: 'km-KH-PisethNeural' | 'km-KH-SreymomNeural'; pitchHz: string } {
  if (gender === 'female' || voiceName === 'Kore' || voiceName === 'Zephyr') {
    return {
      voiceId: 'km-KH-SreymomNeural',
      pitchHz: '+0Hz',
    };
  }
  return {
    voiceId: 'km-KH-PisethNeural',
    pitchHz: '+0Hz',
  };
}

export function resolveTtsProviderChain(primary: string, fallback: string): TtsProviderId[] {
  const candidates = [
    primary,
    fallback,
    'edge-km-neural',
    'google-km-tts',
  ];
  const seen = new Set<TtsProviderId>();
  for (const item of candidates) {
    if ((ALLOWED_TTS_MODELS as readonly string[]).includes(item)) {
      seen.add(item as TtsProviderId);
    }
  }
  return Array.from(seen);
}

export function splitKhmerTextForTts(text: string, maxChars = 155): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  // Split along Khmer sentence/phrase delimiters (។ ៕ ? ! ,) or spaces
  const tokens = cleaned.split(/([។៕?!,;\s]+)/);
  const chunks: string[] = [];
  let current = '';

  for (const token of tokens) {
    if ((current + token).length <= maxChars) {
      current += token;
    } else {
      if (current.trim()) {
        chunks.push(current.trim());
        current = '';
      }
      if (token.length > maxChars) {
        for (let i = 0; i < token.length; i += maxChars) {
          const piece = token.slice(i, i + maxChars).trim();
          if (piece) chunks.push(piece);
        }
      } else {
        current = token;
      }
    }
  }
  if (current.trim()) {
    chunks.push(current.trim());
  }
  return chunks;
}

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  analysisPrimary: 'gemini-4-hydrogen',
  analysisFallback: 'gemini-3.1-flash-lite',
  transcribePrimary: 'gemini-3.5-transcribe',
  transcribeFallback: 'gemini-4-hydrogen',
  ttsPrimary: 'edge-km-neural',
  ttsFallback: 'google-km-tts',
};

export function createInitialPipelineSteps(uploadCompleted = true): PipelineStepState[] {
  return [
    {
      key: 'upload',
      label: 'Upload video',
      status: uploadCompleted ? 'completed' : 'waiting',
    },
    { key: 'extract_audio', label: 'Extract audio', status: 'waiting' },
    { key: 'transcribe', label: 'Chinese speech transcription', status: 'waiting' },
    { key: 'translate', label: 'Translate Chinese to Khmer', status: 'waiting' },
    { key: 'tts', label: 'Generate Khmer TTS audio', status: 'waiting' },
    { key: 'sync_audio', label: 'Synchronize audio', status: 'waiting' },
    { key: 'render', label: 'Render final MP4', status: 'waiting' },
    { key: 'download', label: 'Download final video', status: 'waiting' },
  ];
}

export function setPipelineStepStatus(
  steps: PipelineStepState[],
  key: PipelineStepKey,
  status: StepStatus,
  detail?: string,
): PipelineStepState[] {
  return steps.map((step) => (step.key === key ? { ...step, status, detail } : step));
}

export function computeRealPipelineProgress(
  steps: PipelineStepState[],
  subProgress?: { step: PipelineStepKey; completed: number; total: number },
): number {
  if (steps.length === 0) return 0;
  const weights: Record<PipelineStepKey, number> = {
    upload: 10,
    extract_audio: 12,
    transcribe: 16,
    translate: 18,
    tts: 22,
    sync_audio: 7,
    render: 12,
    download: 3,
  };

  let totalWeight = 0;
  let earned = 0;

  for (const step of steps) {
    const w = weights[step.key] ?? 10;
    totalWeight += w;
    if (step.status === 'completed') {
      earned += w;
    } else if (step.status === 'processing') {
      if (subProgress && subProgress.step === step.key && subProgress.total > 0) {
        const frac = Math.max(0.05, Math.min(0.95, subProgress.completed / subProgress.total));
        earned += w * frac;
      } else {
        earned += w * 0.35;
      }
    }
  }

  if (totalWeight <= 0) return 0;
  return Math.round(Math.max(0, Math.min(100, (earned / totalWeight) * 100)));
}

export type ErrorCategory =
  | 'busy'
  | 'rate_limit'
  | 'quota'
  | 'auth'
  | 'model_not_found'
  | 'network'
  | 'cancelled'
  | 'unknown';

export interface ClassifiedGeminiError {
  category: ErrorCategory;
  statusCode?: number;
  retryable: boolean;
  shouldFallback: boolean;
  userMessage: string;
}

export const BUSY_FRIENDLY_MESSAGE =
  'AI service is temporarily busy. Your video and completed work are saved. We will retry automatically.';

export function classifyGeminiError(err: unknown): ClassifiedGeminiError {
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const lower = rawMessage.toLowerCase();

  if (lower.includes('operation cancelled') || lower.includes('aborted')) {
    return {
      category: 'cancelled',
      retryable: false,
      shouldFallback: false,
      userMessage: 'Processing was paused. Your uploaded video and completed steps are saved.',
    };
  }

  // Extract HTTP status code if present in error object or JSON string
  let statusCode: number | undefined;
  const errObj = err as { status?: number; code?: number } | null;
  if (errObj && typeof errObj.status === 'number') {
    statusCode = errObj.status;
  } else if (errObj && typeof errObj.code === 'number') {
    statusCode = errObj.code;
  } else {
    const codeMatch = rawMessage.match(/"code"\s*:\s*(\d{3})\b|\b(400|401|403|404|429|500|502|503|504)\b/);
    if (codeMatch) {
      statusCode = Number(codeMatch[1] || codeMatch[2]);
    }
  }

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('not configured') ||
    statusCode === 401 ||
    statusCode === 403
  ) {
    return {
      category: 'auth',
      statusCode: statusCode ?? 403,
      retryable: false,
      shouldFallback: false,
      userMessage:
        'Gemini API authentication failed. Please verify your GEMINI_API_KEY in Settings > Secrets. Your work is saved.',
    };
  }

  if (statusCode === 404 || lower.includes('not_found') || lower.includes('not found for api version')) {
    return {
      category: 'model_not_found',
      statusCode: 404,
      retryable: true,
      shouldFallback: true,
      userMessage:
        'The primary AI model is unavailable right now. Switching to the fallback model automatically.',
    };
  }

  if (
    statusCode === 503 ||
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 504 ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('internal')
  ) {
    return {
      category: 'busy',
      statusCode: statusCode ?? 503,
      retryable: true,
      shouldFallback: true,
      userMessage: BUSY_FRIENDLY_MESSAGE,
    };
  }

  if (statusCode === 429 || lower.includes('resource_exhausted') || lower.includes('rate limit') || lower.includes('quota')) {
    const isHardQuota = lower.includes('billing') || lower.includes('exceeded your current quota');
    return {
      category: isHardQuota ? 'quota' : 'rate_limit',
      statusCode: 429,
      retryable: !isHardQuota,
      shouldFallback: true,
      userMessage: isHardQuota
        ? 'API quota limit reached on the current model. Switching to fallback or waiting for quota reset—your progress is saved.'
        : BUSY_FRIENDLY_MESSAGE,
    };
  }

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('socket') ||
    lower.includes('stream closed') ||
    lower.includes('no turn.end') ||
    lower.includes('truncated') ||
    lower.includes('edge tts')
  ) {
    return {
      category: 'network',
      retryable: true,
      shouldFallback: true,
      userMessage: BUSY_FRIENDLY_MESSAGE,
    };
  }

  if (lower.includes('non-retryable') || lower.includes('streaming request')) {
    return {
      category: 'busy',
      statusCode,
      retryable: false,
      shouldFallback: true,
      userMessage: BUSY_FRIENDLY_MESSAGE,
    };
  }

  // Never expose raw JSON error payloads to the UI
  const looksLikeJson = rawMessage.trim().startsWith('{') || rawMessage.includes('{"error"');
  return {
    category: 'unknown',
    statusCode,
    retryable: false,
    shouldFallback: false,
    userMessage: looksLikeJson
      ? 'AI processing encountered an unexpected response. Your video and completed steps are saved—click Retry to continue.'
      : rawMessage || 'AI processing paused due to an unexpected error. Click Retry to resume.',
  };
}

export function sanitizeModelConfig(
  input: Partial<ModelConfig> | undefined,
  current: ModelConfig = DEFAULT_MODEL_CONFIG,
): ModelConfig {
  const pick = (candidate: unknown, allowed: readonly string[], fallback: string) =>
    typeof candidate === 'string' && allowed.includes(candidate) ? candidate : fallback;

  const ttsPrimary = pick(input?.ttsPrimary, ALLOWED_TTS_MODELS, current.ttsPrimary);
  let ttsFallback = pick(input?.ttsFallback, ALLOWED_TTS_MODELS, current.ttsFallback);
  if (ttsPrimary !== 'edge-km-neural' && ttsFallback === ttsPrimary) {
    ttsFallback = 'edge-km-neural';
  }

  return {
    analysisPrimary: pick(
      input?.analysisPrimary,
      ALLOWED_ANALYSIS_MODELS,
      current.analysisPrimary,
    ),
    analysisFallback: pick(
      input?.analysisFallback,
      ALLOWED_ANALYSIS_MODELS,
      current.analysisFallback,
    ),
    transcribePrimary: pick(
      input?.transcribePrimary,
      ALLOWED_TRANSCRIBE_MODELS,
      current.transcribePrimary,
    ),
    transcribeFallback: pick(
      input?.transcribeFallback,
      ALLOWED_TRANSCRIBE_MODELS,
      current.transcribeFallback,
    ),
    ttsPrimary,
    ttsFallback,
  };
}
