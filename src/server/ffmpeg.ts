import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildAtempoFilterChain,
  computeTempoForSlot,
  generateAssSubtitleContent,
} from '../shared/subtitles.ts';
import type { DubbingMode, SubtitleSegment, VideoMetadata } from '../shared/types.ts';
import {
  detectVideoContainerFromMagicBytes,
  IMPORT_ERRORS,
  type ImportErrorCode,
} from '../shared/videoUrlUtils.ts';

export class MediaValidationError extends Error {
  errorCode: ImportErrorCode;
  diagnostic?: string;

  constructor(message: string, errorCode: ImportErrorCode, diagnostic?: string) {
    super(message);
    this.name = 'MediaValidationError';
    this.errorCode = errorCode;
    this.diagnostic = diagnostic;
  }
}

export function runProcess(
  command: string,
  args: string[],
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Operation cancelled'));
      return;
    }

    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      child.kill('SIGKILL');
      reject(new Error('Operation cancelled'));
    };

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already exited
          }
        }, 1500);
        reject(new Error(`${command} timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code, termSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const tail = stderr.slice(-800).trim();
        const reason = tail || (termSignal ? `terminated by ${termSignal}` : 'no diagnostic output');
        reject(new Error(`${command} exited with code ${code ?? 'null'}: ${reason}`));
      }
    });
  });
}

function parseFps(rateStr?: string): number {
  if (!rateStr) return 30;
  const [numStr, denStr] = rateStr.split('/');
  const num = Number(numStr);
  const den = Number(denStr || '1');
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return 30;
  return Number((num / den).toFixed(2));
}

export async function validateMediaFileBeforeProbe(filePath: string): Promise<{
  sizeBytes: number;
  detectedExt: '.mp4' | '.mov' | '.webm';
  detectedMime: string;
}> {
  if (!filePath || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//i.test(filePath)) {
    throw new MediaValidationError(
      IMPORT_ERRORS.FFPROBE_FAILED,
      'ffprobe_failed',
      'Refusing to run ffprobe on a non-local URL input.',
    );
  }

  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    throw new MediaValidationError(
      IMPORT_ERRORS.FFPROBE_FAILED,
      'ffprobe_failed',
      'Media file does not exist on disk.',
    );
  }

  if (!stat.isFile() || stat.size <= 0) {
    throw new MediaValidationError(
      IMPORT_ERRORS.FFPROBE_FAILED,
      'ffprobe_failed',
      'Media file is empty or invalid.',
    );
  }

  try {
    await fs.access(filePath, fsConstants.R_OK);
  } catch {
    throw new MediaValidationError(
      IMPORT_ERRORS.FFPROBE_FAILED,
      'ffprobe_failed',
      'Media file is not readable due to file permissions.',
    );
  }

  const headBuf = Buffer.alloc(Math.min(128, stat.size));
  const handle = await fs.open(filePath, 'r');
  try {
    await handle.read(headBuf, 0, headBuf.length, 0);
  } finally {
    await handle.close();
  }

  const magic = detectVideoContainerFromMagicBytes(headBuf);
  if (!magic.valid || !magic.ext || !magic.mime) {
    throw new MediaValidationError(
      IMPORT_ERRORS.UNSUPPORTED_FORMAT,
      'unsupported_format',
      `File header check failed (${magic.reason || 'unrecognized'}).`,
    );
  }

  return {
    sizeBytes: stat.size,
    detectedExt: magic.ext,
    detectedMime: magic.mime,
  };
}

export async function probeVideo(filePath: string, originalFilename: string): Promise<VideoMetadata> {
  const preCheck = await validateMediaFileBeforeProbe(filePath);

  let stdout = '';
  try {
    const result = await runProcess(
      'ffprobe',
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      undefined,
      20_000,
    );
    stdout = result.stdout;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error('[ffprobe] Failed to inspect media file:', detail);
    throw new MediaValidationError(IMPORT_ERRORS.FFPROBE_FAILED, 'ffprobe_failed', detail);
  }

  let parsed: {
    format?: { duration?: string; size?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      duration?: string;
    }>;
  };
  try {
    parsed = JSON.parse(stdout || '{}');
  } catch (err) {
    console.error('[ffprobe] Invalid JSON metadata:', err);
    throw new MediaValidationError(
      IMPORT_ERRORS.FFPROBE_FAILED,
      'ffprobe_failed',
      'ffprobe returned unreadable metadata.',
    );
  }

  const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    throw new MediaValidationError(
      IMPORT_ERRORS.FFPROBE_FAILED,
      'ffprobe_failed',
      'No video stream found in the file.',
    );
  }

  const duration = Number(parsed.format?.duration || videoStream.duration || 0);

  return {
    filename: originalFilename,
    duration: Number((Number.isFinite(duration) && duration > 0 ? duration : 1).toFixed(2)),
    width: videoStream.width || 1280,
    height: videoStream.height || 720,
    fps: parseFps(videoStream.r_frame_rate),
    hasAudio: Boolean(audioStream),
    sizeBytes: preCheck.sizeBytes,
  };
}

export async function extractMediaTracks(
  videoPath: string,
  metadata: VideoMetadata,
  jobDir: string,
  signal?: AbortSignal,
): Promise<{ analysisMp3Path: string; analysisVideoPath: string; origWavPath: string; waveform: number[] }> {
  const analysisMp3Path = path.join(jobDir, 'analysis_audio.mp3');
  const analysisVideoPath = path.join(jobDir, 'analysis_video.mp4');
  const origWavPath = path.join(jobDir, 'orig_audio.wav');
  const pcmPath = path.join(jobDir, 'waveform.pcm');

  const audioArgs = metadata.hasAudio
    ? [
        '-y',
        '-i',
        videoPath,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        analysisMp3Path,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '2',
        '-ar',
        '44100',
        '-c:a',
        'pcm_s16le',
        origWavPath,
        '-map',
        '0:a:0',
        '-vn',
        '-ac',
        '1',
        '-ar',
        '400',
        '-f',
        's16le',
        pcmPath,
      ]
    : [
        '-y',
        '-f',
        'lavfi',
        '-t',
        String(metadata.duration),
        '-i',
        'anullsrc=r=44100:cl=stereo',
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '48k',
        analysisMp3Path,
        '-map',
        '0:a:0',
        '-ac',
        '2',
        '-ar',
        '44100',
        '-c:a',
        'pcm_s16le',
        origWavPath,
        '-map',
        '0:a:0',
        '-ac',
        '1',
        '-ar',
        '400',
        '-f',
        's16le',
        pcmPath,
      ];

  const videoProxyArgs = [
    '-y',
    '-i',
    videoPath,
    '-vf',
    'scale=w=480:h=-2,fps=2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-crf',
    '32',
    ...(metadata.hasAudio ? ['-c:a', 'aac', '-b:a', '48k', '-ac', '1'] : ['-an']),
    analysisVideoPath,
  ];

  // Run combined single-pass audio/waveform extraction concurrently with lightweight video proxy generation
  await Promise.all([
    runProcess('ffmpeg', audioArgs, signal),
    runProcess('ffmpeg', videoProxyArgs, signal),
  ]);

  const waveform = await computeWaveformBars(pcmPath, 120);
  await fs.unlink(pcmPath).catch(() => {});

  return { analysisMp3Path, analysisVideoPath, origWavPath, waveform };
}

async function computeWaveformBars(pcmPath: string, targetBars: number): Promise<number[]> {
  try {
    const buf = await fs.readFile(pcmPath);
    const totalSamples = Math.floor(buf.length / 2);
    if (totalSamples === 0) {
      return Array.from({ length: targetBars }, () => 0.12);
    }

    const chunkSize = Math.max(1, Math.floor(totalSamples / targetBars));
    const rawPeaks: number[] = [];

    for (let i = 0; i < targetBars; i++) {
      const start = i * chunkSize;
      const end = Math.min(totalSamples, start + chunkSize);
      let maxAmp = 0;
      for (let s = start; s < end; s++) {
        const sample = Math.abs(buf.readInt16LE(s * 2)) / 32768;
        if (sample > maxAmp) maxAmp = sample;
      }
      rawPeaks.push(maxAmp);
    }

    const globalMax = Math.max(0.05, ...rawPeaks);
    return rawPeaks.map((p) => Number(Math.max(0.08, Math.min(1.0, p / globalMax)).toFixed(3)));
  } catch {
    return Array.from({ length: targetBars }, () => 0.15);
  }
}

export interface ValidatedAudioInfo {
  sizeBytes: number;
  duration: number;
  codecName: string;
  sampleRate: number;
}

export async function validateAudioFile(audioPath: string): Promise<ValidatedAudioInfo> {
  let stat;
  try {
    stat = await fs.stat(audioPath);
  } catch {
    throw new Error('Generated Khmer audio file was not saved on disk.');
  }
  if (!stat.isFile() || stat.size < 256) {
    throw new Error('Generated Khmer audio file is empty or incomplete.');
  }

  const { stdout } = await runProcess(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      audioPath,
    ],
    undefined,
    20_000,
  );

  let parsed: {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      sample_rate?: string;
      duration?: string;
    }>;
  };

  try {
    parsed = JSON.parse(stdout || '{}');
  } catch {
    throw new Error('Generated audio failed format validation.');
  }

  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  if (!audioStream || !audioStream.codec_name) {
    throw new Error('Generated audio contains no valid audio stream.');
  }

  const sampleRate = Number(audioStream.sample_rate || 0);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error('Generated audio has an invalid sample rate.');
  }

  const duration = Number(parsed.format?.duration || audioStream.duration || 0);
  if (!Number.isFinite(duration) || duration < 0.1 || duration > 180) {
    throw new Error('Generated audio has an unreasonable or zero duration.');
  }

  return {
    sizeBytes: stat.size,
    duration,
    codecName: audioStream.codec_name,
    sampleRate,
  };
}

export async function convertAudioToWav(
  inputPath: string,
  outputWavPath: string,
  signal?: AbortSignal,
): Promise<ValidatedAudioInfo> {
  await runProcess(
    'ffmpeg',
    [
      '-y',
      '-i',
      inputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '24000',
      '-c:a',
      'pcm_s16le',
      outputWavPath,
    ],
    signal,
  );
  return validateAudioFile(outputWavPath);
}

export async function concatAudioFilesToWav(
  inputPaths: string[],
  outputWavPath: string,
  signal?: AbortSignal,
): Promise<ValidatedAudioInfo> {
  if (inputPaths.length === 1) {
    return convertAudioToWav(inputPaths[0], outputWavPath, signal);
  }
  const args: string[] = ['-y'];
  const inputs: string[] = [];
  inputPaths.forEach((p, idx) => {
    args.push('-i', p);
    inputs.push(`[${idx}:a]`);
  });
  args.push(
    '-filter_complex',
    `${inputs.join('')}concat=n=${inputPaths.length}:v=0:a=1[out]`,
    '-map',
    '[out]',
    '-ac',
    '1',
    '-ar',
    '24000',
    '-c:a',
    'pcm_s16le',
    outputWavPath,
  );
  await runProcess('ffmpeg', args, signal);
  return validateAudioFile(outputWavPath);
}

export async function measureAudioDuration(audioPath: string): Promise<number> {
  const { stdout } = await runProcess(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      audioPath,
    ],
    undefined,
    15_000,
  );
  const parsed = JSON.parse(stdout) as { format?: { duration?: string } };
  const dur = Number(parsed.format?.duration || 0);
  return Number.isFinite(dur) && dur > 0 ? dur : 0.5;
}

export async function alignSegmentAudio(
  rawWavPath: string,
  alignedWavPath: string,
  slotDuration: number,
  userSpeed: number,
  signal?: AbortSignal,
): Promise<{
  rawDuration: number;
  appliedTempo: number;
  finalDuration: number;
  sizeBytes: number;
}> {
  const rawInfo = await validateAudioFile(rawWavPath);
  const rawDuration = rawInfo.duration;
  const { targetSpeed } = computeTempoForSlot(rawDuration, slotDuration, userSpeed);

  const atempoChain = buildAtempoFilterChain(targetSpeed);
  const estimatedOutDur = rawDuration / targetSpeed;
  const fadeOutStart = Math.max(0.02, estimatedOutDur - 0.025);

  const filter = `${atempoChain},aresample=44100,aformat=channel_layouts=stereo,afade=t=in:d=0.015,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.02`;

  await runProcess(
    'ffmpeg',
    ['-y', '-i', rawWavPath, '-af', filter, '-c:a', 'pcm_s16le', alignedWavPath],
    signal,
  );

  const alignedInfo = await validateAudioFile(alignedWavPath);
  return {
    rawDuration,
    appliedTempo: targetSpeed,
    finalDuration: alignedInfo.duration,
    sizeBytes: alignedInfo.sizeBytes,
  };
}

export async function buildKhmerMixBus(
  jobDir: string,
  segments: Array<SubtitleSegment & { alignedPath?: string }>,
  totalDuration: number,
  khmerVolume: number,
  signal?: AbortSignal,
): Promise<string> {
  const ready = segments.filter((s) => s.alignedPath);
  const busPath = path.join(jobDir, 'khmer_bus.wav');

  if (ready.length === 0) {
    await runProcess(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'anullsrc=r=44100:cl=stereo',
        '-t',
        String(totalDuration),
        '-c:a',
        'pcm_s16le',
        busPath,
      ],
      signal,
    );
    return busPath;
  }

  // Mix in batches of 20 so FFmpeg never hits input file limits on long videos
  const batchSize = 20;
  const batchOutputs: string[] = [];

  for (let b = 0; b < ready.length; b += batchSize) {
    const batch = ready.slice(b, b + batchSize);
    const batchOut = path.join(jobDir, `khmer_batch_${b}.wav`);
    const args: string[] = ['-y'];

    // Base silent canvas matching video duration
    args.push('-f', 'lavfi', '-t', String(totalDuration), '-i', 'anullsrc=r=44100:cl=stereo');

    const filterLines: string[] = [];
    const mixInputs = ['[0:a]'];

    batch.forEach((seg, idx) => {
      const inputIdx = idx + 1;
      args.push('-i', seg.alignedPath!);
      const delayMs = Math.max(0, Math.round(seg.startTime * 1000));
      filterLines.push(`[${inputIdx}:a]adelay=${delayMs}|${delayMs}[d${idx}]`);
      mixInputs.push(`[d${idx}]`);
    });

    filterLines.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,volume=${khmerVolume.toFixed(2)}[out]`,
    );

    const scriptPath = path.join(jobDir, `mix_batch_${b}.txt`);
    await fs.writeFile(scriptPath, filterLines.join(';\n'), 'utf8');

    args.push(
      '-filter_complex_script',
      scriptPath,
      '-map',
      '[out]',
      '-c:a',
      'pcm_s16le',
      batchOut,
    );

    await runProcess('ffmpeg', args, signal);
    batchOutputs.push(batchOut);
  }

  if (batchOutputs.length === 1) {
    await fs.rename(batchOutputs[0], busPath);
    return busPath;
  }

  const finalArgs: string[] = ['-y'];
  const mixLabels: string[] = [];
  batchOutputs.forEach((p, idx) => {
    finalArgs.push('-i', p);
    mixLabels.push(`[${idx}:a]`);
  });
  finalArgs.push(
    '-filter_complex',
    `${mixLabels.join('')}amix=inputs=${batchOutputs.length}:duration=first:normalize=0`,
    '-c:a',
    'pcm_s16le',
    busPath,
  );
  await runProcess('ffmpeg', finalArgs, signal);
  return busPath;
}

export async function renderFinalVideo(params: {
  jobDir: string;
  sourceVideoPath: string;
  origWavPath: string;
  segments: Array<SubtitleSegment & { alignedPath?: string }>;
  metadata: VideoMetadata;
  mode: DubbingMode;
  originalVolume: number;
  khmerVolume: number;
  dualSubUseKhmerVoice: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    jobDir,
    sourceVideoPath,
    origWavPath,
    segments,
    metadata,
    mode,
    originalVolume,
    khmerVolume,
    dualSubUseKhmerVoice,
    signal,
  } = params;

  const outputMp4Path = path.join(jobDir, 'final_khmer_dubbed.mp4');
  const useKhmerVoice =
    mode === 'khmer_dub' ||
    mode === 'khmer_dub_sub' ||
    (mode === 'dual_sub' && dualSubUseKhmerVoice);
  const burnSubtitles = mode === 'khmer_sub' || mode === 'khmer_dub_sub' || mode === 'dual_sub';

  let assPath: string | null = null;
  if (burnSubtitles) {
    assPath = path.join(jobDir, 'subtitles.ass');
    const assContent = generateAssSubtitleContent(segments, mode, metadata.width, metadata.height);
    await fs.writeFile(assPath, assContent, 'utf8');
  }

  let finalAudioWavPath: string;

  if (useKhmerVoice) {
    const khmerBusPath = await buildKhmerMixBus(
      jobDir,
      segments,
      metadata.duration,
      khmerVolume,
      signal,
    );
    finalAudioWavPath = path.join(jobDir, 'final_mixed_audio.wav');

    if (originalVolume <= 0.01) {
      await fs.copyFile(khmerBusPath, finalAudioWavPath);
    } else {
      // Sidechain-duck the original audio whenever Khmer AI voice is speaking, preserving ambient SFX/music cleanly
      const bgFloor = Math.max(0.05, Math.min(1.0, originalVolume));
      const bgNormal = Math.max(bgFloor, Math.min(1.0, originalVolume + 0.35));
      const filter = [
        `[0:a]volume=${bgNormal.toFixed(2)}[bg_base]`,
        `[1:a]asplit=2[khmer_sc][khmer_mix]`,
        `[bg_base][khmer_sc]sidechaincompress=threshold=0.012:ratio=8:attack=30:release=350:makeup=1[bg_ducked]`,
        `[bg_ducked][khmer_mix]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[final]`,
      ].join(';');

      await runProcess(
        'ffmpeg',
        [
          '-y',
          '-i',
          origWavPath,
          '-i',
          khmerBusPath,
          '-filter_complex',
          filter,
          '-map',
          '[final]',
          '-c:a',
          'pcm_s16le',
          finalAudioWavPath,
        ],
        signal,
      );
    }
  } else {
    finalAudioWavPath = origWavPath;
  }

  const renderArgs: string[] = ['-y', '-i', sourceVideoPath, '-i', finalAudioWavPath];

  if (burnSubtitles && assPath) {
    const escapedAssPath = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    renderArgs.push(
      '-vf',
      `ass='${escapedAssPath}'`,
      '-c:v',
      'libx264',
      '-preset',
      'fast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
    );
  } else {
    // Preserve 100% original video quality and resolution with stream copy
    renderArgs.push('-c:v', 'copy');
  }

  renderArgs.push(
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-shortest',
    '-movflags',
    '+faststart',
    outputMp4Path,
  );

  await runProcess('ffmpeg', renderArgs, signal);
  return outputMp4Path;
}
