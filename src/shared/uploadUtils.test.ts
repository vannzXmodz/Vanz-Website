import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeUploadChunkPlan,
  computeUploadSpeedAndEta,
  DEFAULT_UPLOAD_CHUNK_BYTES,
  formatBytesMb,
  mapUploadHttpError,
  sanitizeUploadFilename,
  UPLOAD_ERRORS,
} from './uploadUtils.ts';

test('mapUploadHttpError maps 413, 408, 429, 5xx, and network errors to friendly messages', () => {
  const e413 = mapUploadHttpError(413);
  assert.equal(e413.message, UPLOAD_ERRORS.PAYLOAD_TOO_LARGE);
  assert.equal(e413.shouldShrinkChunk, true);
  assert.equal(e413.resumable, true);

  assert.equal(mapUploadHttpError(408).message, UPLOAD_ERRORS.TIMEOUT);
  assert.equal(mapUploadHttpError(429).message, UPLOAD_ERRORS.RATE_LIMITED);
  assert.equal(mapUploadHttpError(502).message, UPLOAD_ERRORS.UNAVAILABLE);
  assert.equal(mapUploadHttpError(503).message, UPLOAD_ERRORS.UNAVAILABLE);
  assert.equal(mapUploadHttpError(0).message, UPLOAD_ERRORS.NETWORK);

  // Never leak raw HTML proxy responses
  assert.equal(
    mapUploadHttpError(500, '<html><body>502 Bad Gateway</body></html>').message,
    UPLOAD_ERRORS.UNAVAILABLE,
  );
});

test('computeUploadChunkPlan computes bounded chunks for large video files', () => {
  const plan = computeUploadChunkPlan(250 * 1024 * 1024);
  assert.equal(plan.chunkSize, DEFAULT_UPLOAD_CHUNK_BYTES);
  assert.equal(plan.totalChunks, Math.ceil((250 * 1024 * 1024) / DEFAULT_UPLOAD_CHUNK_BYTES));
});

test('computeUploadSpeedAndEta formats MB/s and remaining seconds cleanly', () => {
  const metrics = computeUploadSpeedAndEta(20 * 1024 * 1024, 100 * 1024 * 1024, 5000);
  assert.equal(metrics.speedLabel, '4.0 MB/s');
  assert.equal(metrics.etaLabel, '~20s left');
  assert.equal(formatBytesMb(12.5 * 1024 * 1024), '12.5 MB');
});

test('sanitizeUploadFilename strips path traversal segments and unsafe characters', () => {
  assert.equal(sanitizeUploadFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeUploadFilename('C:\\Users\\demo\\My Drama (EP1).mp4'), 'My_Drama__EP1_.mp4');
});
