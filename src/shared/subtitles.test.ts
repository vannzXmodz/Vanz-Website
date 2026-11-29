import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAtempoFilterChain,
  computeTempoForSlot,
  formatAssTime,
  formatTimecode,
  generateAssSubtitleContent,
  parseTimecode,
  resolveTimelineConflicts,
  validateExternalVideoUrl,
  validateVideoUpload,
} from './subtitles.ts';
import type { SubtitleSegment } from './types.ts';

test('formatTimecode and parseTimecode roundtrip accurately', () => {
  assert.equal(formatTimecode(0), '00:00.00');
  assert.equal(formatTimecode(65.43), '01:05.43');
  assert.equal(parseTimecode('01:05.43'), 65.43);
  assert.equal(parseTimecode('12.5'), 12.5);
  assert.equal(parseTimecode('invalid'), null);
});

test('formatAssTime produces H:MM:SS.cc format', () => {
  assert.equal(formatAssTime(0), '0:00:00.00');
  assert.equal(formatAssTime(3661.25), '1:01:01.25');
});

test('computeTempoForSlot speeds up long Khmer TTS to fit dialogue slot without overlap', () => {
  const fitShort = computeTempoForSlot(2.0, 4.0, 1.0);
  assert.equal(fitShort.targetSpeed, 1.0);
  assert.equal(fitShort.fittedDuration, 2.0);

  const fitLong = computeTempoForSlot(4.5, 3.0, 1.0);
  assert.equal(fitLong.targetSpeed, 1.5);
  assert.equal(fitLong.fittedDuration, 3.0);
});

test('buildAtempoFilterChain chains filters when tempo exceeds 2.0', () => {
  assert.equal(buildAtempoFilterChain(1.5), 'atempo=1.500');
  assert.equal(buildAtempoFilterChain(2.4), 'atempo=2.0,atempo=1.200');
});

test('resolveTimelineConflicts sorts and prevents overlapping segments', () => {
  const raw: SubtitleSegment[] = [
    {
      id: '2',
      startTime: 4.0,
      endTime: 6.5,
      speaker: 'Guard',
      gender: 'male',
      voiceName: 'Fenrir',
      emotion: 'stern',
      chineseText: '快走',
      khmerText: 'ដើរឱ្យលឿន',
      speed: 1.0,
      audioStatus: 'ready',
    },
    {
      id: '1',
      startTime: 1.0,
      endTime: 4.2,
      speaker: 'Qin He',
      gender: 'male',
      voiceName: 'Charon',
      emotion: 'shocked',
      chineseText: '不是吧',
      khmerText: 'មិនអាចទេ',
      speed: 1.0,
      audioStatus: 'ready',
    },
  ];

  const resolved = resolveTimelineConflicts(raw);
  assert.equal(resolved[0].id, '1');
  assert.ok(resolved[0].endTime <= resolved[1].startTime - 0.05);
});

test('generateAssSubtitleContent emits Khmer and Dual Language dialogue lines', () => {
  const segs: SubtitleSegment[] = [
    {
      id: 's1',
      startTime: 1.2,
      endTime: 3.4,
      speaker: 'Qin He',
      gender: 'male',
      voiceName: 'Charon',
      emotion: 'calm',
      chineseText: '不是吧',
      khmerText: 'មិនអាចទេដឹង',
      speed: 1.0,
      audioStatus: 'ready',
    },
  ];
  const khmerAss = generateAssSubtitleContent(segs, 'khmer_sub', 1280, 720);
  assert.match(khmerAss, /Style: KhmerMain,Noto Sans Khmer/);
  assert.match(khmerAss, /មិនអាចទេដឹង/);
  assert.doesNotMatch(khmerAss, /Dialogue: 0,0:00:01\.20,0:00:03\.40,ChineseSub/);

  const dualAss = generateAssSubtitleContent(segs, 'dual_sub', 1280, 720);
  assert.match(dualAss, /ChineseSub,Qin He.*不是吧/);
  assert.match(dualAss, /KhmerMain,Qin He.*មិនអាចទេដឹង/);
});

test('validateVideoUpload enforces format and size bounds', () => {
  assert.equal(validateVideoUpload('drama.mp4', 1024 * 1024, 'video/mp4').valid, true);
  assert.equal(validateVideoUpload('clip.mov', 1024 * 1024, 'video/quicktime').valid, true);
  assert.equal(validateVideoUpload('clip.webm', 1024 * 1024, 'video/webm').valid, true);
  assert.equal(validateVideoUpload('script.exe', 1024, 'application/octet-stream').valid, false);
  assert.equal(validateVideoUpload('huge.mp4', 600 * 1024 * 1024, 'video/mp4').valid, false);
});

test('validateExternalVideoUrl blocks private/loopback SSRF targets', () => {
  assert.equal(validateExternalVideoUrl('https://cdn.example.com/video.mp4').valid, true);
  assert.equal(validateExternalVideoUrl('http://127.0.0.1:3000/secret.mp4').valid, false);
  assert.equal(validateExternalVideoUrl('http://169.254.169.254/latest').valid, false);
  assert.equal(validateExternalVideoUrl('ftp://example.com/video.mp4').valid, false);
});
