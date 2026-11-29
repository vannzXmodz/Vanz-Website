import { Pause, Play, Volume2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatTimecode } from '../shared/subtitles';
import type { DubbingJob, SubtitleSegment } from '../shared/types';

interface VideoStudioPlayerProps {
  job: DubbingJob;
  currentTime: number;
  onTimeUpdate: (time: number) => void;
  seekTarget: { time: number; seq: number } | null;
  previewSource: 'source' | 'output';
  onChangePreviewSource: (src: 'source' | 'output') => void;
  onUpdateVolumes: (originalVolume: number, khmerVolume: number) => void;
}

export function VideoStudioPlayer({
  job,
  currentTime,
  onTimeUpdate,
  seekTarget,
  previewSource,
  onChangePreviewSource,
  onUpdateVolumes,
}: VideoStudioPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastTriggeredSegIdRef = useRef<string | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(job.metadata.duration || 1);

  const activeSegment: SubtitleSegment | undefined = useMemo(
    () =>
      job.segments.find(
        (seg) => currentTime >= seg.startTime && currentTime <= seg.endTime,
      ),
    [job.segments, currentTime],
  );

  const useKhmerVoicePreview =
    previewSource === 'source' &&
    (job.dubbingMode === 'khmer_dub' ||
      job.dubbingMode === 'khmer_dub_sub' ||
      (job.dubbingMode === 'dual_sub' && job.dualSubUseKhmerVoice));

  // Sync external seek requests (e.g., clicking a subtitle segment)
  useEffect(() => {
    if (!seekTarget || !videoRef.current) return;
    videoRef.current.currentTime = Math.max(0, Math.min(duration, seekTarget.time));
    onTimeUpdate(seekTarget.time);
    lastTriggeredSegIdRef.current = null;
  }, [seekTarget, duration, onTimeUpdate]);

  // Reset TTS audio when switching video source
  useEffect(() => {
    setIsPlaying(false);
    lastTriggeredSegIdRef.current = null;
    if (ttsAudioRef.current) {
      ttsAudioRef.current.pause();
    }
  }, [previewSource, job.jobId, job.outputVideoUrl]);

  // Live Khmer dubbing audio sync & original audio ducking when previewing source video
  useEffect(() => {
    const videoEl = videoRef.current;
    const ttsEl = ttsAudioRef.current;
    if (!videoEl) return;

    if (previewSource === 'output') {
      videoEl.volume = 1;
      if (ttsEl) ttsEl.pause();
      return;
    }

    if (!useKhmerVoicePreview) {
      videoEl.volume = 1;
      if (ttsEl) ttsEl.pause();
      return;
    }

    // Duck original video audio during active dialogue segment
    const hasActiveVoice = Boolean(activeSegment && activeSegment.audioUrl);
    const bgTarget = hasActiveVoice
      ? job.originalVolume
      : Math.min(1, job.originalVolume + 0.35);
    videoEl.volume = Math.max(0, Math.min(1, bgTarget));

    if (!isPlaying) {
      if (ttsEl) ttsEl.pause();
      return;
    }

    if (activeSegment && activeSegment.audioUrl && ttsEl) {
      if (lastTriggeredSegIdRef.current !== activeSegment.id) {
        lastTriggeredSegIdRef.current = activeSegment.id;
        ttsEl.src = activeSegment.audioUrl;
        ttsEl.volume = Math.max(0, Math.min(1, job.khmerVolume));
        const offset = Math.max(0, currentTime - activeSegment.startTime);
        ttsEl.currentTime = offset;
        void ttsEl.play().catch(() => {});
      } else {
        ttsEl.volume = Math.max(0, Math.min(1, job.khmerVolume));
      }
    } else {
      lastTriggeredSegIdRef.current = null;
    }
  }, [
    activeSegment,
    currentTime,
    isPlaying,
    job.khmerVolume,
    job.originalVolume,
    previewSource,
    useKhmerVoicePreview,
  ]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
    } else {
      v.pause();
    }
  };

  const handleWaveformSeek = (clientX: number) => {
    const el = waveformRef.current;
    const v = videoRef.current;
    if (!el || !v) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetTime = ratio * duration;
    v.currentTime = targetTime;
    onTimeUpdate(targetTime);
    lastTriggeredSegIdRef.current = null;
  };

  const showOverlay =
    previewSource === 'source' &&
    activeSegment &&
    (job.dubbingMode === 'khmer_sub' ||
      job.dubbingMode === 'khmer_dub_sub' ||
      job.dubbingMode === 'dual_sub');

  const activeSrc =
    previewSource === 'output' && job.outputVideoUrl ? job.outputVideoUrl : job.videoUrl;

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;

  return (
    <section
      id="section-preview"
      aria-label="Video preview and audio waveform"
      className="glass-surface rounded-2xl p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-white sm:text-base">
            {job.metadata.filename}
          </h2>
          <p className="mt-0.5 text-xs text-slate-400 font-mono-tabular">
            {job.metadata.width}×{job.metadata.height} · {formatTimecode(duration)} ·{' '}
            {job.metadata.fps} fps
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-black/40 p-1">
          <button
            type="button"
            onClick={() => onChangePreviewSource('source')}
            className={`min-h-[36px] rounded-lg px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
              previewSource === 'source'
                ? 'bg-violet-600 text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Live Preview
          </button>
          <button
            type="button"
            disabled={!job.outputVideoUrl}
            onClick={() => onChangePreviewSource('output')}
            className={`min-h-[36px] rounded-lg px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-40 ${
              previewSource === 'output'
                ? 'bg-sky-500 text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Rendered MP4
          </button>
        </div>
      </div>

      {/* Video Player Frame */}
      <div className="relative overflow-hidden rounded-xl border border-white/10 bg-black aspect-video">
        <video
          ref={videoRef}
          src={activeSrc}
          playsInline
          controls
          onLoadedMetadata={(e) => {
            const vidDur = e.currentTarget.duration;
            if (Number.isFinite(vidDur) && vidDur > 0) {
              setDuration(vidDur);
            }
          }}
          onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime)}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          className="h-full w-full object-contain"
        />

        {/* Hidden synchronized Khmer voice preview audio element */}
        <audio ref={ttsAudioRef} preload="auto" />

        {/* Live Subtitle Preview Overlay */}
        {showOverlay && activeSegment && (
          <div className="pointer-events-none absolute inset-x-3 bottom-12 flex flex-col items-center gap-1 text-center sm:bottom-14">
            {job.dubbingMode === 'dual_sub' && activeSegment.chineseText && (
              <div className="max-w-[92%] rounded-lg bg-black/75 px-3 py-1 text-xs font-medium text-sky-100 backdrop-blur-sm sm:text-sm">
                {activeSegment.chineseText}
              </div>
            )}
            {activeSegment.khmerText && (
              <div className="font-khmer max-w-[94%] rounded-lg bg-black/80 px-3.5 py-1.5 text-sm font-semibold text-white shadow-lg backdrop-blur-sm sm:text-base">
                {activeSegment.khmerText}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Custom Transport + Audio Waveform Scrubber */}
      <div className="mt-4 rounded-xl border border-white/[0.08] bg-black/35 p-3">
        <div className="mb-2.5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? 'Pause video preview' : 'Play video preview'}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-white/[0.08] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-white/[0.15]"
          >
            {isPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 text-sky-300" aria-hidden="true" />
                <span>Play</span>
              </>
            )}
          </button>

          <div className="text-xs text-slate-300 font-mono-tabular">
            <span className="text-white font-semibold">{formatTimecode(currentTime)}</span>
            <span className="mx-1.5 text-slate-500">/</span>
            <span>{formatTimecode(duration)}</span>
          </div>
        </div>

        {/* Waveform Bars + Segment Markers */}
        <div
          ref={waveformRef}
          role="slider"
          tabIndex={0}
          aria-label="Video audio waveform timeline scrubber"
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          onClick={(e) => handleWaveformSeek(e.clientX)}
          onKeyDown={(e) => {
            if (!videoRef.current) return;
            if (e.key === 'ArrowRight') {
              videoRef.current.currentTime = Math.min(duration, currentTime + 2);
            } else if (e.key === 'ArrowLeft') {
              videoRef.current.currentTime = Math.max(0, currentTime - 2);
            }
          }}
          className="relative flex h-14 cursor-pointer items-end gap-[2px] overflow-hidden rounded-lg bg-white/[0.03] px-1.5 pt-2 pb-3 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          {job.waveform.map((amp, idx) => {
            const barRatio = idx / Math.max(1, job.waveform.length - 1);
            const passed = barRatio <= progressRatio;
            return (
              <div
                key={idx}
                className={`flex-1 rounded-full transition-colors ${
                  passed
                    ? 'bg-gradient-to-t from-violet-500 to-sky-400'
                    : 'bg-slate-600/45'
                }`}
                style={{ height: `${Math.max(12, Math.round(amp * 100))}%` }}
              />
            );
          })}

          {/* Dialogue Segment Indicator Strip */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1.5 bg-black/50">
            {job.segments.map((seg) => {
              const leftPct = (seg.startTime / Math.max(1, duration)) * 100;
              const widthPct = Math.max(
                0.8,
                ((seg.endTime - seg.startTime) / Math.max(1, duration)) * 100,
              );
              const isActive = activeSegment?.id === seg.id;
              return (
                <div
                  key={seg.id}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute top-0 bottom-0 rounded-full ${
                    isActive ? 'bg-sky-400' : 'bg-violet-400/75'
                  }`}
                />
              );
            })}
          </div>

          {/* Playhead Vertical Line */}
          <div
            style={{ left: `${progressRatio * 100}%` }}
            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-sky-300 shadow-sm shadow-sky-400"
          />
        </div>

        {/* Audio Ducking & Voice Mix Sliders */}
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-xs text-slate-300">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-medium">
                <Volume2 className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Original Audio &amp; Background
              </span>
              <span className="font-mono-tabular text-sky-300">
                {Math.round(job.originalVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(job.originalVolume * 100)}
              onChange={(e) =>
                onUpdateVolumes(Number(e.target.value) / 100, job.khmerVolume)
              }
              className="h-2 w-full cursor-pointer accent-violet-500"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-xs text-slate-300">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-medium">
                <Volume2 className="h-3.5 w-3.5 text-violet-400" aria-hidden="true" />
                Khmer AI Voice Volume
              </span>
              <span className="font-mono-tabular text-violet-300">
                {Math.round(job.khmerVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={40}
              max={150}
              value={Math.round(job.khmerVolume * 100)}
              onChange={(e) =>
                onUpdateVolumes(job.originalVolume, Number(e.target.value) / 100)
              }
              className="h-2 w-full cursor-pointer accent-sky-400"
            />
          </label>
        </div>
      </div>
    </section>
  );
}
