import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { MAX_VIDEO_SIZE_BYTES } from '../shared/subtitles.ts';
import type { DubbingJob } from '../shared/types.ts';
import { MAX_UPLOAD_CHUNK_BYTES, UPLOAD_ERRORS } from '../shared/uploadUtils.ts';
import { IMPORT_ERRORS } from '../shared/videoUrlUtils.ts';
import {
  cancelChunkUploadSession,
  ChunkUploadError,
  completeChunkUploadSession,
  getChunkUploadStatus,
  initChunkUploadSession,
  writeUploadChunkStream,
} from './chunkUploadService.ts';
import { probeVideo } from './ffmpeg.ts';

const SAMPLE_VIDEO_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/6358177821249863166_83701c3e.mp4',
);

test('chunkUploadService streams multi-MB chunks, supports resume & retry, runs ffprobe, and cleans up temp dir', async () => {
  const uploadsRoot = await fs.mkdtemp('/tmp/khmerdub-chunk-test-');
  const sampleBytes = await fs.readFile(SAMPLE_VIDEO_PATH);
  const chunkSize = 2 * 1024 * 1024; // 2 MB binary chunks

  try {
    const session = await initChunkUploadSession(
      {
        filename: 'chinese_drama.mp4',
        sizeBytes: sampleBytes.byteLength,
        mimeType: 'video/mp4',
        requestedChunkSize: chunkSize,
      },
      { uploadsRoot },
    );

    assert.equal(session.totalBytes, sampleBytes.byteLength);
    assert.equal(session.uploadedBytes, 0);

    let offset = 0;
    let chunkIndex = 0;
    while (offset < sampleBytes.byteLength) {
      const end = Math.min(sampleBytes.byteLength, offset + chunkSize);
      const slice = sampleBytes.subarray(offset, end);

      const updated = await writeUploadChunkStream(
        {
          uploadId: session.uploadId,
          offset,
          stream: Readable.from([slice]),
          declaredLength: slice.byteLength,
        },
        { uploadsRoot },
      );

      assert.equal(updated.uploadedBytes, end);

      // Simulate client interruption & resume query after chunk 1
      if (chunkIndex === 1) {
        const status = await getChunkUploadStatus(session.uploadId, { uploadsRoot });
        assert.equal(status.uploadedBytes, end);

        // Idempotent retry of already-persisted slice should succeed cleanly without duplication
        const retried = await writeUploadChunkStream(
          {
            uploadId: session.uploadId,
            offset,
            stream: Readable.from([slice]),
            declaredLength: slice.byteLength,
          },
          { uploadsRoot },
        );
        assert.equal(retried.uploadedBytes, end);
      }

      offset = end;
      chunkIndex++;
    }

    const job = await completeChunkUploadSession(session.uploadId, {
      uploadsRoot,
      createJob: async (tempPath, filename) => {
        const meta = await probeVideo(tempPath, filename);
        assert.equal(meta.sizeBytes, sampleBytes.byteLength);
        assert.ok(meta.width > 0 && meta.height > 0 && meta.duration > 1);
        await fs.unlink(tempPath).catch(() => {});
        return {
          jobId: 'job_chunk_ok',
          stage: 'idle',
          progress: 24,
          statusMessage: 'Ready',
          steps: [],
          modelConfig: {
            transcribePrimary: 'gemini-3-flash-preview',
            transcribeFallback: 'gemini-2.5-flash',
            analysisPrimary: 'gemini-3-flash-preview',
            analysisFallback: 'gemini-2.5-flash',
            ttsPrimary: 'edge-km-neural',
            ttsFallback: 'google-km-tts',
          },
          videoUrl: '/api/jobs/job_chunk_ok/media/source',
          metadata: meta,
          waveform: [0.5],
          segments: [],
          dubbingMode: 'khmer_dub_sub',
          originalVolume: 0.15,
          khmerVolume: 1.0,
          dualSubUseKhmerVoice: true,
        } satisfies DubbingJob;
      },
    });

    assert.equal(job.jobId, 'job_chunk_ok');
    const remainingEntries = await fs.readdir(uploadsRoot);
    assert.equal(remainingEntries.length, 0);
  } finally {
    await fs.rm(uploadsRoot, { recursive: true, force: true });
  }
});

test('chunkUploadService enforces max file size (413), chunk size (413), concurrent limit (429), and magic-byte validation', async () => {
  const uploadsRoot = await fs.mkdtemp('/tmp/khmerdub-chunk-sec-');
  try {
    // > 500 MB -> 413
    await assert.rejects(
      () =>
        initChunkUploadSession(
          {
            filename: 'huge.mp4',
            sizeBytes: MAX_VIDEO_SIZE_BYTES + 1024,
            mimeType: 'video/mp4',
          },
          { uploadsRoot },
        ),
      (err: unknown) => err instanceof ChunkUploadError && err.httpStatus === 413,
    );

    // Concurrent upload limit -> 429
    const active = await initChunkUploadSession(
      {
        filename: 'one.mp4',
        sizeBytes: 1024 * 1024,
        mimeType: 'video/mp4',
      },
      { uploadsRoot, maxConcurrentUploads: 1 },
    );

    await assert.rejects(
      () =>
        initChunkUploadSession(
          {
            filename: 'two.mp4',
            sizeBytes: 1024 * 1024,
            mimeType: 'video/mp4',
          },
          { uploadsRoot, maxConcurrentUploads: 1 },
        ),
      (err: unknown) =>
        err instanceof ChunkUploadError &&
        err.httpStatus === 429 &&
        err.message === UPLOAD_ERRORS.RATE_LIMITED,
    );

    // Oversized chunk -> 413
    await assert.rejects(
      () =>
        writeUploadChunkStream(
          {
            uploadId: active.uploadId,
            offset: 0,
            stream: Readable.from([Buffer.alloc(16)]),
            declaredLength: MAX_UPLOAD_CHUNK_BYTES + 1,
          },
          { uploadsRoot },
        ),
      (err: unknown) =>
        err instanceof ChunkUploadError &&
        err.httpStatus === 413 &&
        err.message === UPLOAD_ERRORS.PAYLOAD_TOO_LARGE,
    );

    // HTML disguised as .mp4 rejected on chunk 0 and cleaned up
    const htmlBuf = Buffer.from('<!DOCTYPE html><html><body>Not a video file at all</body></html>');
    await assert.rejects(
      () =>
        writeUploadChunkStream(
          {
            uploadId: active.uploadId,
            offset: 0,
            stream: Readable.from([htmlBuf]),
            declaredLength: htmlBuf.byteLength,
          },
          { uploadsRoot },
        ),
      (err: unknown) =>
        err instanceof ChunkUploadError &&
        err.httpStatus === 400 &&
        err.message === IMPORT_ERRORS.UNSUPPORTED_FORMAT,
    );

    const remainingAfterReject = await fs.readdir(uploadsRoot);
    assert.equal(remainingAfterReject.length, 0);

    // Cancel cleanup verification
    const toCancel = await initChunkUploadSession(
      { filename: 'cancel.mp4', sizeBytes: 1024 * 1024, mimeType: 'video/mp4' },
      { uploadsRoot },
    );
    await cancelChunkUploadSession(toCancel.uploadId, { uploadsRoot });
    assert.equal((await fs.readdir(uploadsRoot)).length, 0);
  } finally {
    await fs.rm(uploadsRoot, { recursive: true, force: true });
  }
});
