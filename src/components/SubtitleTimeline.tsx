import {
  AlertCircle,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Volume2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getEdgeKhmerVoiceForSegment,
  getTtsProviderDisplayLabel,
} from '../shared/pipelineUtils';
import { formatTimecode, parseTimecode } from '../shared/subtitles';
import type { GeminiVoiceName, SubtitleSegment, VoiceGender } from '../shared/types';

interface SubtitleTimelineProps {
  segments: SubtitleSegment[];
  currentTime: number;
  videoDuration: number;
  isBusy: boolean;
  activeTtsProvider?: string;
  onSeekTo: (time: number) => void;
  onRetryAllFailed?: () => void;
  onUpdateSegment: (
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
  ) => Promise<void>;
  onRegenerateVoice: (segId: string) => Promise<void>;
  onDeleteSegment: (segId: string) => Promise<void>;
  onAddSegment: (payload: {
    startTime: number;
    endTime: number;
    speaker: string;
    gender: VoiceGender;
    voiceName: GeminiVoiceName;
    chineseText: string;
    khmerText: string;
  }) => Promise<void>;
}

const VOICE_OPTIONS: Array<{ value: GeminiVoiceName; label: string; gender: VoiceGender }> = [
  { value: 'Charon', label: 'Charon (Male · Deep)', gender: 'male' },
  { value: 'Fenrir', label: 'Fenrir (Male · Strong)', gender: 'male' },
  { value: 'Puck', label: 'Puck (Male · Youthful)', gender: 'male' },
  { value: 'Kore', label: 'Kore (Female · Clear)', gender: 'female' },
  { value: 'Zephyr', label: 'Zephyr (Female · Soft)', gender: 'female' },
];

export function SubtitleTimeline({
  segments,
  currentTime,
  videoDuration,
  isBusy,
  activeTtsProvider,
  onSeekTo,
  onRetryAllFailed,
  onUpdateSegment,
  onRegenerateVoice,
  onDeleteSegment,
  onAddSegment,
}: SubtitleTimelineProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState('all');
  const [regeneratingIds, setRegeneratingIds] = useState<Set<string>>(new Set());
  const [showAddForm, setShowAddForm] = useState(false);
  const [newChinese, setNewChinese] = useState('');
  const [newKhmer, setNewKhmer] = useState('');
  const [newSpeaker, setNewSpeaker] = useState('Narrator');
  const [newGender, setNewGender] = useState<VoiceGender>('male');
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const [playingSegId, setPlayingSegId] = useState<string | null>(null);

  const speakers = useMemo(() => {
    const unique = new Set<string>();
    segments.forEach((s) => unique.add(s.speaker));
    return Array.from(unique);
  }, [segments]);

  const clipStats = useMemo(() => {
    const ready = segments.filter((s) => s.audioStatus === 'ready').length;
    const failed = segments.filter((s) => s.audioStatus === 'error').length;
    const pending = segments.filter((s) => s.audioStatus === 'pending').length;
    return { ready, failed, pending, retryable: failed + pending };
  }, [segments]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return segments.filter((seg) => {
      if (speakerFilter !== 'all' && seg.speaker !== speakerFilter) return false;
      if (!q) return true;
      return (
        seg.chineseText.toLowerCase().includes(q) ||
        seg.khmerText.toLowerCase().includes(q) ||
        seg.speaker.toLowerCase().includes(q)
      );
    });
  }, [segments, searchQuery, speakerFilter]);

  const handlePlaySegmentAudio = (seg: SubtitleSegment) => {
    if (!seg.audioUrl || !audioPlayerRef.current) return;
    audioPlayerRef.current.src = seg.audioUrl;
    setPlayingSegId(seg.id);
    void audioPlayerRef.current.play().catch(() => setPlayingSegId(null));
  };

  const handleRegenerate = async (segId: string) => {
    setRegeneratingIds((prev) => new Set(prev).add(segId));
    try {
      await onRegenerateVoice(segId);
    } finally {
      setRegeneratingIds((prev) => {
        const next = new Set(prev);
        next.delete(segId);
        return next;
      });
    }
  };

  const handleCreateManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKhmer.trim()) return;
    const start = Math.max(0, Math.min(videoDuration - 1, currentTime));
    const end = Math.min(videoDuration, start + 3);
    await onAddSegment({
      startTime: Number(start.toFixed(2)),
      endTime: Number(end.toFixed(2)),
      speaker: newSpeaker.trim() || 'Speaker',
      gender: newGender,
      voiceName: newGender === 'female' ? 'Kore' : 'Charon',
      chineseText: newChinese.trim(),
      khmerText: newKhmer.trim(),
    });
    setNewChinese('');
    setNewKhmer('');
    setShowAddForm(false);
  };

  return (
    <section
      id="section-timeline"
      aria-labelledby="timeline-heading"
      className="glass-surface rounded-2xl p-4 sm:p-6"
    >
      <audio
        ref={audioPlayerRef}
        onEnded={() => setPlayingSegId(null)}
        onError={() => setPlayingSegId(null)}
      />

      {/* Header & Controls */}
      <div className="flex flex-col gap-3 border-b border-white/[0.08] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="timeline-heading" className="text-base font-semibold text-white sm:text-lg">
            Editable Subtitle &amp; Voice Timeline
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Edit Cambodian Khmer translations, adjust timestamps, swap male/female voices, or change speaking speed.
          </p>
          {segments.length > 0 && (
            <p className="font-mono-tabular mt-1 text-[11px] text-slate-300">
              {segments.length} clips · <span className="text-emerald-300">{clipStats.ready} ready</span>
              {clipStats.failed > 0 && (
                <> · <span className="text-rose-300">{clipStats.failed} failed</span></>
              )}
              {clipStats.pending > 0 && (
                <> · <span className="text-slate-400">{clipStats.pending} waiting</span></>
              )}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {clipStats.retryable > 0 && onRetryAllFailed && (
            <button
              type="button"
              onClick={onRetryAllFailed}
              disabled={isBusy}
              className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 px-4 py-2 text-xs font-semibold text-slate-950 whitespace-nowrap shrink-0 shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry All Failed ({clipStats.retryable})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAddForm((prev) => !prev)}
            disabled={isBusy}
            className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/15 px-4 py-2 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-violet-500/25 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{showAddForm ? 'Close Form' : 'Add Segment'}</span>
          </button>
        </div>
      </div>

      {/* Add Manual Segment Drawer */}
      {showAddForm && (
        <form
          onSubmit={handleCreateManual}
          className="mt-4 rounded-xl border border-violet-400/30 bg-black/35 p-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="new-seg-speaker" className="mb-1 block text-xs text-slate-300">
                Speaker
              </label>
              <input
                id="new-seg-speaker"
                type="text"
                value={newSpeaker}
                onChange={(e) => setNewSpeaker(e.target.value)}
                className="min-h-[42px] w-full rounded-lg border border-white/10 bg-black/40 px-3 text-sm text-white"
              />
            </div>
            <div>
              <label htmlFor="new-seg-gender" className="mb-1 block text-xs text-slate-300">
                Voice Gender
              </label>
              <select
                id="new-seg-gender"
                value={newGender}
                onChange={(e) => setNewGender(e.target.value as VoiceGender)}
                className="min-h-[42px] w-full rounded-lg border border-white/10 bg-[#121022] px-3 text-sm text-white"
              >
                <option value="male">Male Voice</option>
                <option value="female">Female Voice</option>
              </select>
            </div>
            <div>
              <label htmlFor="new-seg-zh" className="mb-1 block text-xs text-slate-300">
                Chinese Text (optional)
              </label>
              <input
                id="new-seg-zh"
                type="text"
                value={newChinese}
                onChange={(e) => setNewChinese(e.target.value)}
                placeholder="中文台词..."
                className="min-h-[42px] w-full rounded-lg border border-white/10 bg-black/40 px-3 text-sm text-white"
              />
            </div>
          </div>

          <div className="mt-3">
            <label htmlFor="new-seg-kh" className="mb-1 block text-xs text-slate-300">
              Khmer Translation
            </label>
            <textarea
              id="new-seg-kh"
              rows={2}
              required
              value={newKhmer}
              onChange={(e) => setNewKhmer(e.target.value)}
              placeholder="សរសេរការបកប្រែជាភាសាខ្មែរនៅទីនេះ..."
              className="font-khmer w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-sm text-white"
            />
          </div>

          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="min-h-[40px] rounded-lg border border-white/10 px-4 text-xs font-medium text-slate-300 hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="min-h-[40px] rounded-lg bg-sky-500 px-4 text-xs font-semibold text-white hover:bg-sky-400"
            >
              Save Segment at {formatTimecode(currentTime)}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter Row */}
      {segments.length > 0 && (
        <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Chinese, Khmer, or speaker..."
              aria-label="Search subtitle segments"
              className="min-h-[42px] w-full rounded-xl border border-white/10 bg-black/35 pl-9 pr-3 text-sm text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by speaker"
            value={speakerFilter}
            onChange={(e) => setSpeakerFilter(e.target.value)}
            className="min-h-[42px] rounded-xl border border-white/10 bg-[#121022] px-3 text-sm text-slate-200 focus:border-sky-400 focus:outline-none"
          >
            <option value="all">All Speakers ({segments.length})</option>
            {speakers.map((sp) => (
              <option key={sp} value={sp}>
                {sp}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Empty State */}
      {segments.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-white/10 bg-black/20 px-5 py-10 text-center">
          <Volume2 className="mx-auto h-8 w-8 text-violet-400/70" aria-hidden="true" />
          <h3 className="mt-3 text-sm font-semibold text-white">
            No Dialogue Segments Yet
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">
            Click &ldquo;Analyze &amp; Dub to Khmer&rdquo; to transcribe Chinese speech, detect
            speakers, translate into Cambodian Khmer, and synthesize voices automatically.
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          {filteredSegments.map((seg, idx) => {
            const isActive = currentTime >= seg.startTime && currentTime <= seg.endTime;
            const isRegenerating =
              regeneratingIds.has(seg.id) || seg.audioStatus === 'generating';

            return (
              <SegmentRow
                key={seg.id}
                index={idx}
                segment={seg}
                activeTtsProvider={activeTtsProvider}
                isActive={isActive}
                isBusy={isBusy}
                isRegenerating={isRegenerating}
                isPlayingAudio={playingSegId === seg.id}
                onSeekTo={() => onSeekTo(seg.startTime)}
                onUpdate={(updates) => onUpdateSegment(seg.id, updates)}
                onRegenerate={() => handleRegenerate(seg.id)}
                onPlayAudio={() => handlePlaySegmentAudio(seg)}
                onDelete={() => onDeleteSegment(seg.id)}
              />
            );
          })}
        </div>
      )}
    </section>
  );
}

interface SegmentRowProps {
  index: number;
  segment: SubtitleSegment;
  activeTtsProvider?: string;
  isActive: boolean;
  isBusy: boolean;
  isRegenerating: boolean;
  isPlayingAudio: boolean;
  onSeekTo: () => void;
  onUpdate: (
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
  ) => Promise<void>;
  onRegenerate: () => Promise<void>;
  onPlayAudio: () => void;
  onDelete: () => Promise<void>;
}

function SegmentRow({
  index,
  segment,
  activeTtsProvider,
  isActive,
  isBusy,
  isRegenerating,
  isPlayingAudio,
  onSeekTo,
  onUpdate,
  onRegenerate,
  onPlayAudio,
  onDelete,
}: SegmentRowProps) {
  const [startInput, setStartInput] = useState(formatTimecode(segment.startTime));
  const [endInput, setEndInput] = useState(formatTimecode(segment.endTime));
  const [khmerDraft, setKhmerDraft] = useState(segment.khmerText);
  const [chineseDraft, setChineseDraft] = useState(segment.chineseText);

  useEffect(() => {
    setStartInput(formatTimecode(segment.startTime));
    setEndInput(formatTimecode(segment.endTime));
  }, [segment.startTime, segment.endTime]);

  useEffect(() => {
    setKhmerDraft(segment.khmerText);
  }, [segment.khmerText]);

  useEffect(() => {
    setChineseDraft(segment.chineseText);
  }, [segment.chineseText]);

  const commitStart = () => {
    const parsed = parseTimecode(startInput);
    if (parsed !== null && Math.abs(parsed - segment.startTime) > 0.01) {
      void onUpdate({ startTime: parsed });
    } else {
      setStartInput(formatTimecode(segment.startTime));
    }
  };

  const commitEnd = () => {
    const parsed = parseTimecode(endInput);
    if (parsed !== null && Math.abs(parsed - segment.endTime) > 0.01) {
      void onUpdate({ endTime: parsed });
    } else {
      setEndInput(formatTimecode(segment.endTime));
    }
  };

  const slotDuration = Math.max(0.1, segment.endTime - segment.startTime);
  const providerDisplay =
    segment.ttsProvider || getTtsProviderDisplayLabel(activeTtsProvider);
  const edgeMappedVoice = getEdgeKhmerVoiceForSegment(segment.gender, segment.voiceName).voiceId;
  const voiceDisplay =
    segment.ttsVoiceId ||
    ((activeTtsProvider || 'edge-km-neural') === 'edge-km-neural'
      ? edgeMappedVoice
      : segment.voiceName);
  const isError = segment.audioStatus === 'error';

  return (
    <article
      className={`rounded-xl border p-3.5 transition-colors sm:p-4 ${
        isError
          ? 'border-rose-500/45 bg-rose-950/20'
          : isActive
            ? 'border-sky-400/60 bg-violet-950/35'
            : 'border-white/[0.08] bg-black/30 hover:border-white/15'
      }`}
    >
      {/* Top Meta & Timing Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSeekTo}
            title="Jump video playhead to this sentence"
            className="min-h-[36px] rounded-lg bg-white/[0.07] px-2.5 py-1 text-xs font-semibold text-sky-300 font-mono-tabular hover:bg-white/[0.14]"
          >
            Clip #{index + 1} · Jump
          </button>

          <div className="flex items-center gap-1 text-xs font-mono-tabular">
            <label className="sr-only" htmlFor={`start-${segment.id}`}>
              Start time for segment {index + 1}
            </label>
            <input
              id={`start-${segment.id}`}
              type="text"
              value={startInput}
              onChange={(e) => setStartInput(e.target.value)}
              onBlur={commitStart}
              className="min-h-[36px] w-[76px] rounded-lg border border-white/10 bg-black/50 px-2 text-center text-xs text-white"
            />
            <span className="text-slate-500">→</span>
            <label className="sr-only" htmlFor={`end-${segment.id}`}>
              End time for segment {index + 1}
            </label>
            <input
              id={`end-${segment.id}`}
              type="text"
              value={endInput}
              onChange={(e) => setEndInput(e.target.value)}
              onBlur={commitEnd}
              className="min-h-[36px] w-[76px] rounded-lg border border-white/10 bg-black/50 px-2 text-center text-xs text-white"
            />
          </div>

          <span className="text-xs text-slate-400 font-mono-tabular">
            {slotDuration.toFixed(1)}s slot
            {segment.audioDuration ? ` · Clip ${segment.audioDuration}s` : ''}
            {segment.appliedTempo ? ` · Fit ${segment.appliedTempo}x` : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onPlayAudio}
            disabled={!segment.audioUrl || isRegenerating}
            aria-label={`Play Khmer voice for clip ${index + 1}`}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-100 hover:bg-sky-500/25 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isPlayingAudio ? 'Playing...' : 'Play Khmer'}</span>
          </button>

          <button
            type="button"
            onClick={() => void onRegenerate()}
            disabled={isBusy || isRegenerating}
            aria-label={`${isError ? 'Retry' : 'Regenerate'} Khmer voice for clip ${index + 1}`}
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-40 ${
              isError
                ? 'border-amber-400/60 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                : 'border-violet-400/35 bg-violet-500/15 text-violet-100 hover:bg-violet-500/25'
            }`}
          >
            {isRegenerating ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isRegenerating ? 'Synthesizing...' : isError ? 'Retry Clip' : 'Regenerate'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void onDelete()}
            disabled={isBusy}
            aria-label={`Delete clip ${index + 1}: ${segment.speaker}`}
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-white/10 text-slate-400 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* TTS Provider & Voice Metadata Row */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            Provider: <span className="text-slate-200">{providerDisplay}</span>
          </span>
          <span>
            Voice: <span className="font-mono-tabular text-sky-300">{voiceDisplay}</span>
          </span>
          {segment.audioSizeBytes ? (
            <span className="font-mono-tabular text-slate-400">
              {(segment.audioSizeBytes / 1024).toFixed(1)} KB WAV
            </span>
          ) : null}
        </div>
        <span
          className={`font-mono-tabular font-medium ${
            segment.audioStatus === 'ready'
              ? 'text-emerald-300'
              : segment.audioStatus === 'generating'
                ? 'text-sky-300'
                : segment.audioStatus === 'error'
                  ? 'text-rose-300'
                  : 'text-slate-400'
          }`}
        >
          Status:{' '}
          {segment.audioStatus === 'ready'
            ? 'Completed'
            : segment.audioStatus === 'generating'
              ? 'Processing'
              : segment.audioStatus === 'error'
                ? 'Failed'
                : 'Waiting'}
        </span>
      </div>

      {/* Speaker, Gender, Voice & Speed Controls */}
      <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-4">
        <div>
          <label
            htmlFor={`speaker-${segment.id}`}
            className="mb-1 block text-[11px] font-medium text-slate-400"
          >
            Speaker
          </label>
          <input
            id={`speaker-${segment.id}`}
            type="text"
            defaultValue={segment.speaker}
            onBlur={(e) => {
              if (e.target.value.trim() !== segment.speaker) {
                void onUpdate({ speaker: e.target.value });
              }
            }}
            className="min-h-[40px] w-full rounded-lg border border-white/10 bg-black/40 px-2.5 text-xs text-white"
          />
        </div>

        <div>
          <span className="mb-1 block text-[11px] font-medium text-slate-400">
            Voice Gender
          </span>
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/10 bg-black/40 p-1">
            <button
              type="button"
              onClick={() =>
                void onUpdate({
                  gender: 'male',
                  voiceName:
                    segment.gender === 'male' ? segment.voiceName : 'Charon',
                })
              }
              className={`min-h-[32px] rounded-md text-xs font-medium transition-colors ${
                segment.gender === 'male'
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Male
            </button>
            <button
              type="button"
              onClick={() =>
                void onUpdate({
                  gender: 'female',
                  voiceName:
                    segment.gender === 'female' ? segment.voiceName : 'Kore',
                })
              }
              className={`min-h-[32px] rounded-md text-xs font-medium transition-colors ${
                segment.gender === 'female'
                  ? 'bg-sky-500 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Female
            </button>
          </div>
        </div>

        <div>
          <label
            htmlFor={`voice-${segment.id}`}
            className="mb-1 block text-[11px] font-medium text-slate-400"
          >
            Khmer AI Voice
          </label>
          <select
            id={`voice-${segment.id}`}
            value={segment.voiceName}
            onChange={(e) => {
              const voice = e.target.value as GeminiVoiceName;
              const opt = VOICE_OPTIONS.find((v) => v.value === voice);
              void onUpdate({
                voiceName: voice,
                gender: opt?.gender ?? segment.gender,
              });
            }}
            className="min-h-[40px] w-full rounded-lg border border-white/10 bg-[#121022] px-2.5 text-xs text-white"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.value} value={v.value}>
                {v.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor={`speed-${segment.id}`}
            className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-400"
          >
            <span>Speaking Speed</span>
            <span className="font-mono-tabular text-sky-300">
              {segment.speed.toFixed(2)}x
            </span>
          </label>
          <input
            id={`speed-${segment.id}`}
            type="range"
            min={75}
            max={145}
            step={5}
            value={Math.round(segment.speed * 100)}
            onChange={(e) =>
              void onUpdate({ speed: Number(e.target.value) / 100 })
            }
            className="mt-2 h-2 w-full cursor-pointer accent-sky-400"
          />
        </div>
      </div>

      {/* Text Editors: Original Chinese & Khmer Translation */}
      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div>
          <label
            htmlFor={`zh-${segment.id}`}
            className="mb-1 block text-[11px] font-medium text-slate-400"
          >
            Original Chinese Speech
          </label>
          <textarea
            id={`zh-${segment.id}`}
            rows={2}
            value={chineseDraft}
            onChange={(e) => setChineseDraft(e.target.value)}
            onBlur={() => {
              if (chineseDraft !== segment.chineseText) {
                void onUpdate({ chineseText: chineseDraft });
              }
            }}
            className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-xs leading-relaxed text-slate-200 focus:border-sky-400 focus:outline-none sm:text-sm"
          />
        </div>

        <div>
          <label
            htmlFor={`kh-${segment.id}`}
            className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-300"
          >
            <span>Cambodian Khmer Translation</span>
            <span
              className={`font-mono-tabular ${
                segment.audioStatus === 'ready'
                  ? 'text-emerald-400'
                  : segment.audioStatus === 'error'
                    ? 'text-rose-400'
                    : 'text-slate-400'
              }`}
            >
              {segment.audioStatus === 'ready'
                ? `Voice Ready (${segment.audioDuration ?? '?'}s)`
                : segment.audioStatus === 'error'
                  ? 'Voice Error — Click Regenerate'
                  : 'Pending Voice'}
            </span>
          </label>
          <textarea
            id={`kh-${segment.id}`}
            rows={2}
            value={khmerDraft}
            onChange={(e) => setKhmerDraft(e.target.value)}
            onBlur={() => {
              if (khmerDraft !== segment.khmerText) {
                void onUpdate({ khmerText: khmerDraft });
              }
            }}
            className="font-khmer w-full rounded-lg border border-violet-400/25 bg-black/45 px-3 py-2 text-sm text-white focus:border-sky-400 focus:outline-none"
          />
        </div>
      </div>

      {segment.errorMessage && (
        <div
          role="alert"
          className="mt-2.5 flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-950/35 px-3 py-2 text-xs text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
          <span>{segment.errorMessage}</span>
        </div>
      )}
    </article>
  );
}
