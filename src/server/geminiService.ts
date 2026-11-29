import { GoogleGenAI, Type } from '@google/genai';
import fs from 'node:fs/promises';
import {
  classifyGeminiError,
  DEFAULT_MODEL_CONFIG,
  sanitizeModelConfig,
} from '../shared/pipelineUtils.ts';
import { defaultVoiceForGender, resolveTimelineConflicts } from '../shared/subtitles.ts';
import type {
  GeminiVoiceName,
  ModelConfig,
  RetryState,
  SubtitleSegment,
  VoiceGender,
} from '../shared/types.ts';

export function getInitialModelConfig(): ModelConfig {
  return sanitizeModelConfig(
    {
      analysisPrimary: process.env.GEMINI_PRIMARY_MODEL,
      analysisFallback: process.env.GEMINI_FALLBACK_MODEL,
      transcribePrimary: process.env.GEMINI_TRANSCRIBE_MODEL,
      transcribeFallback: process.env.GEMINI_TRANSCRIBE_FALLBACK_MODEL,
      ttsPrimary: process.env.GEMINI_TTS_MODEL,
      ttsFallback: process.env.GEMINI_TTS_FALLBACK_MODEL,
    },
    DEFAULT_MODEL_CONFIG,
  );
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface RetryHooks {
  onModelActive?: (model: string, fallbackActive: boolean) => void;
  onRetryWait?: (retryState: RetryState | undefined) => void;
  registerWake?: (wakeFn: (() => void) | null) => void;
}

const BACKOFF_SECONDS = [3, 6, 12];

async function waitWithCountdown(
  seconds: number,
  signal: AbortSignal | undefined,
  onTick: (remaining: number) => void,
  registerWake?: (wakeFn: (() => void) | null) => void,
): Promise<void> {
  for (let remaining = seconds; remaining > 0; remaining--) {
    if (signal?.aborted) throw new Error('Operation cancelled');
    onTick(remaining);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        registerWake?.(null);
      };

      const onAbort = () => {
        cleanup();
        reject(new Error('Operation cancelled'));
      };

      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, 1000);

      signal?.addEventListener('abort', onAbort, { once: true });
      registerWake?.(() => {
        // User pressed "Retry Now": resolve the entire countdown immediately
        cleanup();
        remaining = 0;
        resolve();
      });
    });

    if (remaining <= 0) break;
  }
}

async function callWithTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new Error('Operation cancelled');

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Operation cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    fn()
      .then((res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });
  });
}

export async function executeWithRetryAndFallback<T>(params: {
  primaryModel: string;
  fallbackModel: string;
  timeoutMs: number;
  signal?: AbortSignal;
  hooks?: RetryHooks;
  invoke: (modelName: string, usingFallback: boolean) => Promise<T>;
}): Promise<{ result: T; usedModel: string; fallbackActive: boolean }> {
  const { primaryModel, fallbackModel, timeoutMs, signal, hooks, invoke } = params;
  const maxRetries = 3; // Initial attempt + up to 3 retries
  let currentModel = primaryModel;
  let fallbackActive = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) throw new Error('Operation cancelled');
    hooks?.onRetryWait?.(undefined);
    hooks?.onModelActive?.(currentModel, fallbackActive);

    try {
      const result = await callWithTimeout(
        () => invoke(currentModel, fallbackActive),
        timeoutMs,
        signal,
      );
      return { result, usedModel: currentModel, fallbackActive };
    } catch (err) {
      const classified = classifyGeminiError(err);

      if (classified.category === 'cancelled' || signal?.aborted) {
        throw new Error('Operation cancelled');
      }

      const canSwitchToFallback =
        classified.shouldFallback &&
        classified.category !== 'auth' &&
        !fallbackActive &&
        Boolean(fallbackModel) &&
        fallbackModel !== currentModel;

      const hasRetriesLeft = attempt < maxRetries;
      if ((!classified.retryable && !canSwitchToFallback) || !hasRetriesLeft) {
        const cleanError = new Error(classified.userMessage);
        throw cleanError;
      }

      // Switch automatically to fallback model if primary returned 503/429/500/404 or non-retryable stream error
      if (canSwitchToFallback) {
        currentModel = fallbackModel;
        fallbackActive = true;
      }

      const waitSec = BACKOFF_SECONDS[Math.min(attempt, BACKOFF_SECONDS.length - 1)];
      await waitWithCountdown(
        waitSec,
        signal,
        (remainingSeconds) => {
          hooks?.onRetryWait?.({
            attempt: attempt + 1,
            maxAttempts: maxRetries,
            remainingSeconds,
            waitingForRetry: true,
            activeModel: currentModel,
            fallbackActive,
          });
        },
        hooks?.registerWake,
      );
      hooks?.onRetryWait?.(undefined);
    }
  }

  throw new Error('AI service is temporarily busy. Your progress is saved. Please click Retry.');
}

const INLINE_MEDIA_LIMIT_BYTES = 12 * 1024 * 1024; // Keep under Gemini's 20 MB inline request ceiling

interface PreparedMediaPart {
  part:
    | { inlineData: { mimeType: string; data: string } }
    | { fileData: { fileUri: string; mimeType: string } };
  cleanup: () => Promise<void>;
}

async function prepareGeminiMediaPart(
  ai: GoogleGenAI,
  filePath: string,
  mimeType: string,
): Promise<PreparedMediaPart> {
  const stat = await fs.stat(filePath);
  if (stat.size <= INLINE_MEDIA_LIMIT_BYTES) {
    const data = (await fs.readFile(filePath)).toString('base64');
    return {
      part: { inlineData: { mimeType, data } },
      cleanup: async () => {},
    };
  }

  const uploaded = await ai.files.upload({
    file: filePath,
    config: { mimeType },
  });

  let current = uploaded;
  const started = Date.now();
  while (current.state === 'PROCESSING' && Date.now() - started < 60_000 && current.name) {
    await new Promise((r) => setTimeout(r, 1500));
    current = await ai.files.get({ name: current.name });
  }

  if (!current.uri) {
    throw new Error('Failed to upload media track to Gemini Files API.');
  }

  return {
    part: {
      fileData: {
        fileUri: current.uri,
        mimeType: current.mimeType || mimeType,
      },
    },
    cleanup: async () => {
      if (current.name) {
        await ai.files.delete({ name: current.name }).catch(() => {});
      }
    },
  };
}

export async function transcribeChineseAudio(params: {
  audioMp3Path: string;
  modelConfig: ModelConfig;
  signal?: AbortSignal;
  hooks?: RetryHooks;
}): Promise<{ transcript: string; usedModel: string; fallbackActive: boolean }> {
  const { audioMp3Path, modelConfig, signal, hooks } = params;
  const ai = getAiClient();
  const preparedAudio = await prepareGeminiMediaPart(ai, audioMp3Path, 'audio/mp3');

  try {
    const { result, usedModel, fallbackActive } = await executeWithRetryAndFallback({
      primaryModel: modelConfig.transcribePrimary,
      fallbackModel: modelConfig.transcribeFallback,
      timeoutMs: 90000,
      signal,
      hooks,
      invoke: async (modelName) => {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: {
            parts: [
              preparedAudio.part,
              {
                text: 'Transcribe all Mandarin Chinese spoken dialogue in this audio accurately with punctuation and speaker changes if audible. Output Chinese text only.',
              },
            ],
          },
        });
        return (response.text ?? '').trim();
      },
    });

    return { transcript: result, usedModel, fallbackActive };
  } finally {
    await preparedAudio.cleanup();
  }
}

interface RawGeminiSegment {
  startTime: number;
  endTime: number;
  speaker: string;
  gender: string;
  emotion: string;
  chineseText: string;
  khmerText: string;
}

export async function analyzeVideoAndTranslateToKhmer(params: {
  analysisVideoPath: string;
  analysisMp3Path: string;
  chineseTranscript: string;
  durationSeconds: number;
  modelConfig: ModelConfig;
  signal?: AbortSignal;
  hooks?: RetryHooks;
}): Promise<{ segments: SubtitleSegment[]; usedModel: string; fallbackActive: boolean }> {
  const {
    analysisVideoPath,
    analysisMp3Path,
    chineseTranscript,
    durationSeconds,
    modelConfig,
    signal,
    hooks,
  } = params;
  const ai = getAiClient();

  const preparedVideo = await prepareGeminiMediaPart(ai, analysisVideoPath, 'video/mp4').catch(
    () => null,
  );
  const preparedAudio = await prepareGeminiMediaPart(ai, analysisMp3Path, 'audio/mp3');

  const promptText = `You are an expert Chinese-to-Cambodian Khmer movie/video dubbing director and translator.
Analyze the spoken Mandarin Chinese dialogue in this ${durationSeconds.toFixed(2)}-second video.

Reference Chinese Speech Recognition Transcript:
"""
${chineseTranscript || '(Use audio directly)'}
"""

Requirements:
1. Extract every spoken Chinese sentence/utterance with precise startTime and endTime in seconds (0 <= startTime < endTime <= ${durationSeconds.toFixed(2)}). Do NOT overlap timestamps.
2. Identify speakers (e.g., "Qin He", "Guard", "System AI", "Narrator", "Speaker 1") and determine gender ("male" or "female") from voice & visual cues.
3. Transcribe Mandarin Chinese accurately (chineseText) in Simplified Chinese.
4. Translate into natural, idiomatic Cambodian Khmer (khmerText) suitable for voiceover dubbing—preserve emotional tone, names, pronouns, and keep phrasing concise enough to be spoken comfortably within each segment's duration.
5. Ignore pure sound effects or background music with no spoken dialogue.`;

  let rawJson: string;
  let usedModel: string;
  let fallbackActive: boolean;

  try {
    const res = await executeWithRetryAndFallback({
      primaryModel: modelConfig.analysisPrimary,
      fallbackModel: modelConfig.analysisFallback,
      timeoutMs: 90000,
      signal,
      hooks,
      invoke: async (modelName, usingFallback) => {
        // On primary attempt, send video proxy if available; on fallback, use lightweight audio+transcript
        const mediaPart =
          preparedVideo && !usingFallback ? preparedVideo.part : preparedAudio.part;

        const response = await ai.models.generateContent({
          model: modelName,
          contents: {
            parts: [mediaPart, { text: promptText }],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startTime: {
                    type: Type.NUMBER,
                    description: 'Dialogue start timestamp in seconds.',
                  },
                  endTime: {
                    type: Type.NUMBER,
                    description: 'Dialogue end timestamp in seconds.',
                  },
                  speaker: {
                    type: Type.STRING,
                    description: 'Speaker name or role.',
                  },
                  gender: {
                    type: Type.STRING,
                    description: 'male or female',
                  },
                  emotion: {
                    type: Type.STRING,
                    description: 'Emotional tone such as calm, shocked, urgent, stern, robotic.',
                  },
                  chineseText: {
                    type: Type.STRING,
                    description: 'Accurate Mandarin Chinese transcription.',
                  },
                  khmerText: {
                    type: Type.STRING,
                    description: 'Natural Cambodian Khmer dubbing translation.',
                  },
                },
                required: [
                  'startTime',
                  'endTime',
                  'speaker',
                  'gender',
                  'emotion',
                  'chineseText',
                  'khmerText',
                ],
              },
            },
          },
        });
        return (response.text ?? '[]').trim();
      },
    });
    rawJson = res.result;
    usedModel = res.usedModel;
    fallbackActive = res.fallbackActive;
  } finally {
    await Promise.all([
      preparedVideo?.cleanup().catch(() => {}),
      preparedAudio.cleanup().catch(() => {}),
    ]);
  }

  const cleanedJson = (rawJson || '[]')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleanedJson || '[]') as RawGeminiSegment[];
  const speakerVoiceMap = new Map<string, GeminiVoiceName>();
  let maleIdx = 0;
  let femaleIdx = 0;

  const segments: SubtitleSegment[] = parsed
    .filter((item) => item && item.khmerText && item.khmerText.trim().length > 0)
    .map((item, index) => {
      const gender: VoiceGender =
        String(item.gender).toLowerCase() === 'female' ? 'female' : 'male';
      const speakerKey = `${item.speaker || 'Speaker'}:${gender}`;
      let voiceName = speakerVoiceMap.get(speakerKey);
      if (!voiceName) {
        voiceName = defaultVoiceForGender(gender, gender === 'female' ? femaleIdx++ : maleIdx++);
        speakerVoiceMap.set(speakerKey, voiceName);
      }

      const startTime = Math.max(0, Math.min(durationSeconds - 0.4, Number(item.startTime) || 0));
      const endTime = Math.max(
        startTime + 0.4,
        Math.min(durationSeconds, Number(item.endTime) || startTime + 1.5),
      );

      return {
        id: `seg-${index + 1}-${Date.now().toString(36)}`,
        startTime,
        endTime,
        speaker: (item.speaker || `Speaker ${index + 1}`).trim(),
        gender,
        voiceName,
        emotion: (item.emotion || 'natural').trim(),
        chineseText: (item.chineseText || '').trim(),
        khmerText: item.khmerText.trim(),
        speed: 1.0,
        audioStatus: 'pending' as const,
      };
    });

  return {
    segments: resolveTimelineConflicts(segments),
    usedModel,
    fallbackActive,
  };
}

export async function synthesizeKhmerSpeech(params: {
  khmerText: string;
  voiceName: GeminiVoiceName;
  gender: VoiceGender;
  emotion: string;
  outputWavPath: string;
  modelConfig: ModelConfig;
  signal?: AbortSignal;
  hooks?: RetryHooks;
}): Promise<{ usedModel: string; fallbackActive: boolean }> {
  const { khmerText, voiceName, gender, emotion, outputWavPath, modelConfig, signal, hooks } =
    params;
  const ai = getAiClient();

  const stylePrompt = `Speak naturally in Cambodian Khmer (km-KH) with authentic Phnom Penh native pronunciation, clear articulation, smooth pacing, ${gender} voice tone, and ${emotion || 'natural'} emotion.`;

  const { result: wavBuffer, usedModel, fallbackActive } = await executeWithRetryAndFallback({
    primaryModel: modelConfig.ttsPrimary,
    fallbackModel: modelConfig.ttsFallback,
    timeoutMs: 45000,
    signal,
    hooks,
    invoke: async (modelName) => {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: khmerText,
                speechMetadata: {
                  style: stylePrompt,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
              },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        throw new Error('Gemini TTS did not return audio data for this Khmer segment.');
      }
      return Buffer.from(base64Audio, 'base64');
    },
  });

  await fs.writeFile(outputWavPath, wavBuffer);
  return { usedModel, fallbackActive };
}
