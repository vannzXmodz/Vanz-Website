import { GoogleGenAI } from '@google/genai';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  classifyGeminiError,
  getEdgeKhmerVoiceForSegment,
  getTtsProviderDisplayLabel,
  resolveTtsProviderChain,
  splitKhmerTextForTts,
} from '../shared/pipelineUtils.ts';
import type {
  GeminiVoiceName,
  ModelConfig,
  TtsProviderId,
  VoiceGender,
} from '../shared/types.ts';
import {
  concatAudioFilesToWav,
  convertAudioToWav,
  validateAudioFile,
} from './ffmpeg.ts';

export interface SynthesizeKhmerResult {
  providerId: TtsProviderId;
  providerLabel: string;
  voiceId: string;
  rawDuration: number;
  sizeBytes: number;
  fallbackActive: boolean;
}

function getGeminiClientOrThrow(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured for Gemini TTS.');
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

async function sleepCancelable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error('Operation cancelled');
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Operation cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new Error('Operation cancelled');
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`TTS request timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('Operation cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

function escapeSsmlText(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .trim();
}

function formatEdgeRatePercent(speed: number): string {
  const clamped = Math.max(0.75, Math.min(1.4, Number.isFinite(speed) ? speed : 1.0));
  const pct = Math.round((clamped - 1) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

async function synthesizeWithEdgeKhmerNeural(params: {
  khmerText: string;
  gender: VoiceGender;
  voiceName: GeminiVoiceName;
  speed: number;
  outputWavPath: string;
  signal?: AbortSignal;
}): Promise<{ voiceId: string; rawDuration: number; sizeBytes: number }> {
  const { khmerText, gender, voiceName, speed, outputWavPath, signal } = params;
  const { voiceId, pitchHz } = getEdgeKhmerVoiceForSegment(gender, voiceName);
  const safeText = escapeSsmlText(khmerText);
  if (!safeText) {
    throw new Error('Khmer translation text is empty for this segment.');
  }

  const tempMp3Path = `${outputWavPath}.edge.mp3`;
  const ratePercent = formatEdgeRatePercent(speed);
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 12000, synthesisTimeoutMs: 25000 });

  try {
    await withTimeout(
      tts.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3),
      15000,
      signal,
    );

    const audioBuffer = await withTimeout(
      (async () => {
        const { audioStream } = tts.toStream(safeText, {
          rate: ratePercent,
          pitch: pitchHz,
        });
        const chunks: Buffer[] = [];
        for await (const chunk of audioStream) {
          if (signal?.aborted) throw new Error('Operation cancelled');
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      })(),
      25000,
      signal,
    );

    if (audioBuffer.length < 256) {
      throw new Error('Edge Neural Khmer TTS returned empty audio.');
    }

    await fs.writeFile(tempMp3Path, audioBuffer);
    const info = await convertAudioToWav(tempMp3Path, outputWavPath, signal);
    return {
      voiceId,
      rawDuration: info.duration,
      sizeBytes: info.sizeBytes,
    };
  } finally {
    try {
      tts.close();
    } catch {
      // Ignore socket teardown error
    }
    await fs.unlink(tempMp3Path).catch(() => {});
  }
}

async function synthesizeWithGeminiTts(params: {
  modelName: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
  khmerText: string;
  voiceName: GeminiVoiceName;
  gender: VoiceGender;
  emotion: string;
  outputWavPath: string;
  signal?: AbortSignal;
}): Promise<{ voiceId: string; rawDuration: number; sizeBytes: number }> {
  const { modelName, khmerText, voiceName, gender, emotion, outputWavPath, signal } = params;
  const ai = getGeminiClientOrThrow();

  const stylePrompt = `Speak naturally in Cambodian Khmer (km-KH) with authentic Phnom Penh native pronunciation, clear articulation, smooth pacing, ${gender} voice tone, and ${emotion || 'natural'} emotion.`;

  const response = await withTimeout(
    ai.models.generateContent({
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
    }),
    30000,
    signal,
  );

  const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!base64Audio) {
    throw new Error('Gemini TTS did not return audio data for this Khmer segment.');
  }

  const wavBuffer = Buffer.from(base64Audio, 'base64');
  await fs.writeFile(outputWavPath, wavBuffer);
  const info = await validateAudioFile(outputWavPath);

  return {
    voiceId: voiceName,
    rawDuration: info.duration,
    sizeBytes: info.sizeBytes,
  };
}

async function synthesizeWithGoogleKhmerFallback(params: {
  khmerText: string;
  outputWavPath: string;
  signal?: AbortSignal;
}): Promise<{ voiceId: string; rawDuration: number; sizeBytes: number }> {
  const { khmerText, outputWavPath, signal } = params;
  const chunks = splitKhmerTextForTts(khmerText, 155);
  if (chunks.length === 0) {
    throw new Error('Khmer text is empty.');
  }

  const tempFiles: string[] = [];
  const baseDir = path.dirname(outputWavPath);
  const baseName = path.basename(outputWavPath, '.wav');

  try {
    for (let i = 0; i < chunks.length; i++) {
      if (signal?.aborted) throw new Error('Operation cancelled');
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
        chunks[i],
      )}&tl=km&client=tw-ob`;

      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), 15000);

      let audioBuf: Buffer;
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Khmer fallback TTS returned HTTP ${res.status}`);
        }
        audioBuf = Buffer.from(await res.arrayBuffer());
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
      }

      if (audioBuf.length < 256) {
        throw new Error('Google Khmer TTS returned empty audio.');
      }

      const chunkPath = path.join(baseDir, `${baseName}.gtts_${i}.mp3`);
      await fs.writeFile(chunkPath, audioBuf);
      tempFiles.push(chunkPath);
    }

    const info = await concatAudioFilesToWav(tempFiles, outputWavPath, signal);
    return {
      voiceId: 'km-KH-standard',
      rawDuration: info.duration,
      sizeBytes: info.sizeBytes,
    };
  } finally {
    await Promise.all(tempFiles.map((f) => fs.unlink(f).catch(() => {})));
  }
}

export async function synthesizeVerifiedKhmerSpeech(params: {
  khmerText: string;
  voiceName: GeminiVoiceName;
  gender: VoiceGender;
  emotion: string;
  speed: number;
  outputWavPath: string;
  modelConfig: ModelConfig;
  signal?: AbortSignal;
  onAttemptUpdate?: (info: { providerId: TtsProviderId; fallbackActive: boolean }) => void;
}): Promise<SynthesizeKhmerResult> {
  const {
    khmerText,
    voiceName,
    gender,
    emotion,
    speed,
    outputWavPath,
    modelConfig,
    signal,
    onAttemptUpdate,
  } = params;

  const cleanedText = khmerText.trim();
  if (!cleanedText) {
    throw new Error('Khmer translation text is empty for this segment.');
  }

  const providerChain = resolveTtsProviderChain(modelConfig.ttsPrimary, modelConfig.ttsFallback);
  let lastReadableError = 'Khmer TTS synthesis failed. Click Retry to try again.';

  for (let pIdx = 0; pIdx < providerChain.length; pIdx++) {
    const providerId = providerChain[pIdx];
    const fallbackActive = pIdx > 0;
    const isLastProvider = pIdx === providerChain.length - 1;
    // Allow 1 quick retry on intermediate providers before switching fallback, and 2 retries on final provider
    const maxRetriesForProvider = isLastProvider ? 2 : 1;

    for (let attempt = 0; attempt <= maxRetriesForProvider; attempt++) {
      if (signal?.aborted) throw new Error('Operation cancelled');
      onAttemptUpdate?.({ providerId, fallbackActive });

      try {
        let res: { voiceId: string; rawDuration: number; sizeBytes: number };
        if (providerId === 'edge-km-neural') {
          res = await synthesizeWithEdgeKhmerNeural({
            khmerText: cleanedText,
            gender,
            voiceName,
            speed,
            outputWavPath,
            signal,
          });
        } else if (
          providerId === 'gemini-3.8-flash-lite-tts' ||
          providerId === 'gemini-3.8-flash-tts'
        ) {
          res = await synthesizeWithGeminiTts({
            modelName: providerId,
            khmerText: cleanedText,
            voiceName,
            gender,
            emotion,
            outputWavPath,
            signal,
          });
        } else {
          res = await synthesizeWithGoogleKhmerFallback({
            khmerText: cleanedText,
            outputWavPath,
            signal,
          });
        }

        return {
          providerId,
          providerLabel: getTtsProviderDisplayLabel(providerId),
          voiceId: res.voiceId,
          rawDuration: res.rawDuration,
          sizeBytes: res.sizeBytes,
          fallbackActive,
        };
      } catch (err) {
        const classified = classifyGeminiError(err);
        if (classified.category === 'cancelled' || signal?.aborted) {
          throw new Error('Operation cancelled');
        }

        lastReadableError = classified.userMessage;
        console.warn(
          `[KhmerTTS] provider=${providerId} attempt=${attempt + 1} failed (${classified.category}):`,
          err instanceof Error ? err.message.slice(0, 220) : String(err),
        );

        // If non-retryable (e.g. auth, quota, model_not_found, non-retryable streaming error), switch immediately to next fallback provider
        if (!isLastProvider && !classified.retryable) {
          break;
        }

        if (attempt < maxRetriesForProvider) {
          const delayMs = 800 * Math.pow(2, attempt);
          await sleepCancelable(delayMs, signal);
        }
      }
    }
  }

  throw new Error(lastReadableError);
}
