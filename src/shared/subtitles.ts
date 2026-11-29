import type { DubbingMode, GeminiVoiceName, SubtitleSegment, VoiceGender } from './types.ts';

const ALLOWED_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.m4v']);
const ALLOWED_MIME_PREFIXES = ['video/mp4', 'video/quicktime', 'video/webm', 'application/octet-stream'];
export const MAX_VIDEO_SIZE_BYTES = 500 * 1024 * 1024; // 500 MB

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(value, min), max);
}

export function formatTimecode(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const hundredths = Math.floor((safe - Math.floor(safe)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

export function parseTimecode(input: string): number | null {
  const trimmed = input.trim();
  const match = trimmed.match(/^(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (match) {
    const mins = Number(match[1]);
    const secs = Number(match[2]);
    const fracStr = match[3] ?? '0';
    const frac = Number(fracStr) / Math.pow(10, fracStr.length);
    if (secs >= 60) return null;
    return Number((mins * 60 + secs + frac).toFixed(3));
  }
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Number(numeric.toFixed(3));
  }
  return null;
}

export function formatAssTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const centisecs = Math.min(99, Math.floor((safe - Math.floor(safe)) * 100));
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centisecs).padStart(2, '0')}`;
}

export function defaultVoiceForGender(gender: VoiceGender, speakerIndex = 0): GeminiVoiceName {
  if (gender === 'female') {
    const femaleVoices: GeminiVoiceName[] = ['Kore', 'Zephyr'];
    return femaleVoices[Math.abs(speakerIndex) % femaleVoices.length];
  }
  const maleVoices: GeminiVoiceName[] = ['Charon', 'Fenrir', 'Puck'];
  return maleVoices[Math.abs(speakerIndex) % maleVoices.length];
}

export function computeTempoForSlot(
  rawAudioDuration: number,
  slotDuration: number,
  userSpeed = 1.0,
): { targetSpeed: number; fittedDuration: number } {
  const safeRaw = Math.max(0.15, rawAudioDuration);
  const safeSlot = Math.max(0.25, slotDuration);
  const safeUserSpeed = clamp(userSpeed, 0.7, 1.6);

  const durationAtUserSpeed = safeRaw / safeUserSpeed;
  let finalTempo = safeUserSpeed;

  // If the Khmer audio still exceeds the dialogue window, speed it up smoothly to avoid overlapping the next speaker
  if (durationAtUserSpeed > safeSlot) {
    const requiredTempo = safeRaw / safeSlot;
    finalTempo = clamp(requiredTempo, 0.7, 1.85);
  }

  return {
    targetSpeed: Number(finalTempo.toFixed(3)),
    fittedDuration: Number((safeRaw / finalTempo).toFixed(3)),
  };
}

export function buildAtempoFilterChain(tempo: number): string {
  const safe = clamp(tempo, 0.5, 2.5);
  const filters: string[] = [];
  let remaining = safe;

  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  filters.push(`atempo=${remaining.toFixed(3)}`);
  return filters.join(',');
}

export function resolveTimelineConflicts(segments: SubtitleSegment[]): SubtitleSegment[] {
  const sorted = [...segments]
    .map((seg) => {
      const startTime = Number(Math.max(0, seg.startTime).toFixed(2));
      const endTime = Number(Math.max(startTime + 0.35, seg.endTime).toFixed(2));
      return { ...seg, startTime, endTime };
    })
    .sort((a, b) => a.startTime - b.startTime);

  for (let i = 0; i < sorted.length - 1; i++) {
    const curr = sorted[i];
    const next = sorted[i + 1];
    // Ensure a 0.06s breath gap between adjacent segments so dubbed voices never collide
    if (curr.endTime > next.startTime - 0.06) {
      const adjustedEnd = Number(Math.max(curr.startTime + 0.35, next.startTime - 0.06).toFixed(2));
      curr.endTime = adjustedEnd;
      if (next.startTime < curr.endTime + 0.06) {
        next.startTime = Number((curr.endTime + 0.06).toFixed(2));
        if (next.endTime < next.startTime + 0.35) {
          next.endTime = Number((next.startTime + 0.35).toFixed(2));
        }
      }
    }
  }
  return sorted;
}

function escapeAssText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\r?\n/g, '\\N')
    .trim();
}

export function generateAssSubtitleContent(
  segments: SubtitleSegment[],
  mode: DubbingMode,
  videoWidth = 1280,
  videoHeight = 720,
): string {
  const playResX = Math.max(360, Math.round(videoWidth));
  const playResY = Math.max(360, Math.round(videoHeight));
  const minDim = Math.min(playResX, playResY);
  const khmerFontSize = Math.max(20, Math.round(minDim * 0.048));
  const zhFontSize = Math.max(16, Math.round(minDim * 0.036));
  const marginV = Math.max(24, Math.round(playResY * 0.05));

  const header = `[Script Info]
Title: Chinese Video Khmer AI Dubbing
ScriptType: v4.00+
PlayResX: ${playResX}
PlayResY: ${playResY}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: KhmerMain,Noto Sans Khmer,${khmerFontSize},&H00FFFFFF,&H000000FF,&H00120C1C,&H9608060E,1,0,0,0,100,100,0,0,3,2.5,0,2,28,28,${marginV},1
Style: ChineseSub,Unifont,${zhFontSize},&H00D8E8FF,&H000000FF,&H00120C1C,&H8C08060E,0,0,0,0,100,100,0,0,3,2,0,2,28,28,${marginV + khmerFontSize + 14},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

  const resolved = resolveTimelineConflicts(segments);
  const lines: string[] = [header];

  for (const seg of resolved) {
    const start = formatAssTime(seg.startTime);
    const end = formatAssTime(seg.endTime);
    const kh = escapeAssText(seg.khmerText);
    const zh = escapeAssText(seg.chineseText);

    if (mode === 'khmer_sub' || mode === 'khmer_dub_sub') {
      if (kh) {
        lines.push(`Dialogue: 0,${start},${end},KhmerMain,${seg.speaker},0,0,0,,${kh}`);
      }
    } else if (mode === 'dual_sub') {
      if (zh) {
        lines.push(`Dialogue: 0,${start},${end},ChineseSub,${seg.speaker},0,0,0,,${zh}`);
      }
      if (kh) {
        lines.push(`Dialogue: 1,${start},${end},KhmerMain,${seg.speaker},0,0,0,,${kh}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}

export function validateVideoUpload(
  filename: string,
  sizeBytes: number,
  mimeType?: string,
): { valid: boolean; error?: string } {
  const lower = filename.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';

  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: 'Unsupported video format. Please upload an MP4, MOV, or WEBM file.',
    };
  }
  if (sizeBytes <= 0) {
    return { valid: false, error: 'Uploaded file is empty.' };
  }
  if (sizeBytes > MAX_VIDEO_SIZE_BYTES) {
    return {
      valid: false,
      error: 'Video exceeds the 500 MB upload limit. Please compress or trim the video first.',
    };
  }
  if (mimeType && !ALLOWED_MIME_PREFIXES.some((prefix) => mimeType.toLowerCase().startsWith(prefix))) {
    return {
      valid: false,
      error: `Unsupported MIME type (${mimeType}). Please provide an MP4, MOV, or WEBM video.`,
    };
  }
  return { valid: true };
}

import { classifyAndValidateVideoUrl } from './videoUrlUtils.ts';

export function validateExternalVideoUrl(urlStr: string): {
  valid: boolean;
  error?: string;
  normalizedUrl?: string;
} {
  const res = classifyAndValidateVideoUrl(urlStr);
  return {
    valid: res.valid,
    error: res.error,
    normalizedUrl: res.normalizedUrl,
  };
}

