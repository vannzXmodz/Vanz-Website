import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { IMPORT_ERRORS } from '../shared/videoUrlUtils.ts';
import { MediaValidationError, probeVideo } from './ffmpeg.ts';
import { importVideoFromExternalUrl, UrlImportError } from './urlImportService.ts';
import type { DubbingJob } from '../shared/types.ts';

const PUBLIC_DNS = async () => [{ address: '93.184.216.34', family: 4 }];
const SAMPLE_VIDEO_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/6358177821249863166_83701c3e.mp4',
);

test('probeVideo rejects URL inputs, missing files, empty files, and HTML files without opaque unknown error', async () => {
  await assert.rejects(
    () => probeVideo('https://www.tiktok.com/@creator/video/123', 'tiktok.mp4'),
    (err: unknown) => {
      assert.ok(err instanceof MediaValidationError);
      assert.equal(err.message, IMPORT_ERRORS.FFPROBE_FAILED);
      return true;
    },
  );

  await assert.rejects(
    () => probeVideo('/tmp/does-not-exist-khmerdub-test.mp4', 'missing.mp4'),
    (err: unknown) => {
      assert.ok(err instanceof MediaValidationError);
      assert.equal(err.message, IMPORT_ERRORS.FFPROBE_FAILED);
      return true;
    },
  );

  const tmpDir = await fs.mkdtemp('/tmp/khmerdub-probe-test-');
  try {
    const emptyFile = path.join(tmpDir, 'empty.mp4');
    await fs.writeFile(emptyFile, Buffer.alloc(0));
    await assert.rejects(
      () => probeVideo(emptyFile, 'empty.mp4'),
      (err: unknown) => err instanceof MediaValidationError && err.message === IMPORT_ERRORS.FFPROBE_FAILED,
    );

    const htmlAsMp4 = path.join(tmpDir, 'fake_tiktok.mp4');
    await fs.writeFile(htmlAsMp4, '<!DOCTYPE html><html><body>TikTok Page</body></html>', 'utf8');
    await assert.rejects(
      () => probeVideo(htmlAsMp4, 'fake_tiktok.mp4'),
      (err: unknown) => err instanceof MediaValidationError && err.message === IMPORT_ERRORS.UNSUPPORTED_FORMAT,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('importVideoFromExternalUrl blocks DNS SSRF and SSRF redirect targets', async () => {
  await assert.rejects(
    () =>
      importVideoFromExternalUrl('https://rebind.example.com/video.mp4', {
        deps: {
          lookupDns: async () => [{ address: '127.0.0.1', family: 4 }],
          fetchFn: async () => {
            throw new Error('fetch should not be called');
          },
        },
      }),
    (err: unknown) => err instanceof UrlImportError && err.errorCode === 'ssrf_blocked',
  );

  await assert.rejects(
    () =>
      importVideoFromExternalUrl('https://cdn.example.com/start.mp4', {
        deps: {
          lookupDns: async (host) =>
            host === 'internal.secret'
              ? [{ address: '169.254.169.254', family: 4 }]
              : [{ address: '93.184.216.34', family: 4 }],
          fetchFn: async () =>
            new Response(null, {
              status: 302,
              headers: { location: 'http://169.254.169.254/latest/meta-data/' },
            }),
        },
      }),
    (err: unknown) => err instanceof UrlImportError && err.errorCode === 'ssrf_blocked',
  );
});

test('importVideoFromExternalUrl handles TikTok share redirects without passing HTML to ffprobe', async () => {
  let probeCalled = false;
  await assert.rejects(
    () =>
      importVideoFromExternalUrl('https://vm.tiktok.com/ZM6test123/', {
        deps: {
          lookupDns: PUBLIC_DNS,
          validateMediaFile: async () => {
            probeCalled = true;
            throw new Error('Should never probe TikTok HTML');
          },
          fetchFn: async (input) => {
            const url = String(input);
            if (url.includes('vm.tiktok.com')) {
              return new Response(null, {
                status: 302,
                headers: { location: 'https://www.tiktok.com/@creator/video/7345678901234567890' },
              });
            }
            if (url.includes('tiktok.com/oembed')) {
              return new Response(JSON.stringify({ title: 'Test TikTok' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response('<!DOCTYPE html><html><body>TikTok</body></html>', {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8' },
            });
          },
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof UrlImportError);
      assert.equal(err.errorCode, 'tiktok_unsupported');
      assert.equal(err.isTikTokUnsupported, true);
      assert.equal(err.message, IMPORT_ERRORS.TIKTOK_UNSUPPORTED);
      return true;
    },
  );
  assert.equal(probeCalled, false);
});

test('importVideoFromExternalUrl reports private/inaccessible message on HTTP 403', async () => {
  await assert.rejects(
    () =>
      importVideoFromExternalUrl('https://cdn.example.com/private.mp4', {
        deps: {
          lookupDns: PUBLIC_DNS,
          fetchFn: async () => new Response('Forbidden', { status: 403 }),
        },
      }),
    (err: unknown) =>
      err instanceof UrlImportError &&
      err.errorCode === 'private_video' &&
      err.message === IMPORT_ERRORS.PRIVATE_OR_INACCESSIBLE,
  );
});

test('importVideoFromExternalUrl rejects HTML body masquerading behind direct .mp4 URL before ffprobe', async () => {
  const tmpDir = await fs.mkdtemp('/tmp/khmerdub-html-import-');
  try {
    await assert.rejects(
      () =>
        importVideoFromExternalUrl('https://cdn.example.com/video.mp4', {
          deps: {
            uploadTempDir: tmpDir,
            lookupDns: PUBLIC_DNS,
            fetchFn: async () =>
              new Response('<!DOCTYPE html><html><body>Not a real video file</body></html>', {
                status: 200,
                headers: { 'content-type': 'application/octet-stream' },
              }),
          },
        }),
      (err: unknown) =>
        err instanceof UrlImportError &&
        err.errorCode === 'unsupported_format' &&
        err.message === IMPORT_ERRORS.UNSUPPORTED_FORMAT,
    );

    const remaining = await fs.readdir(tmpDir);
    assert.equal(remaining.length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('importVideoFromExternalUrl downloads, validates, probes real MP4 stream, and cleans temp storage', async () => {
  const sampleBytes = await fs.readFile(SAMPLE_VIDEO_PATH);
  const tmpDir = await fs.mkdtemp('/tmp/khmerdub-mp4-import-');
  const updates: number[] = [];

  try {
    const job = await importVideoFromExternalUrl('https://cdn.example.com/clips/drama_clip.mp4', {
      onProgress: (u) => {
        if (typeof u.progress === 'number') updates.push(u.progress);
      },
      deps: {
        uploadTempDir: tmpDir,
        lookupDns: PUBLIC_DNS,
        fetchFn: async () =>
          new Response(sampleBytes, {
            status: 200,
            headers: {
              'content-type': 'video/mp4',
              'content-length': String(sampleBytes.byteLength),
            },
          }),
        createJob: async (tempPath, filename) => {
          const meta = await probeVideo(tempPath, filename);
          assert.equal(meta.filename, 'drama_clip.mp4');
          assert.ok(meta.width > 0 && meta.height > 0 && meta.duration > 1);
          return {
            jobId: 'job_test_url_1',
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
            videoUrl: '/api/jobs/job_test_url_1/media/source',
            metadata: meta,
            waveform: [0.5],
            segments: [],
            dubbingMode: 'khmer_dub_sub',
            originalVolume: 0.15,
            khmerVolume: 1.0,
            dualSubUseKhmerVoice: true,
          } satisfies DubbingJob;
        },
      },
    });

    assert.equal(job.jobId, 'job_test_url_1');
    assert.ok(updates.includes(100));
    const remaining = await fs.readdir(tmpDir);
    assert.equal(remaining.length, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
