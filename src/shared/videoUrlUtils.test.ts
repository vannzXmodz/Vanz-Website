import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyAndValidateVideoUrl,
  detectVideoContainerFromMagicBytes,
  IMPORT_ERRORS,
  isPrivateOrLoopbackHost,
  isPrivateOrLoopbackIp,
  isSupportedVideoContentType,
} from './videoUrlUtils.ts';

test('isPrivateOrLoopbackIp blocks IPv4, IPv6, and IPv4-mapped internal addresses', () => {
  assert.equal(isPrivateOrLoopbackIp('127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('10.0.5.2'), true);
  assert.equal(isPrivateOrLoopbackIp('172.16.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('192.168.1.50'), true);
  assert.equal(isPrivateOrLoopbackIp('169.254.169.254'), true);
  assert.equal(isPrivateOrLoopbackIp('::1'), true);
  assert.equal(isPrivateOrLoopbackIp('fe80::1'), true);
  assert.equal(isPrivateOrLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrLoopbackIp('::ffff:7f00:0001'), true);

  assert.equal(isPrivateOrLoopbackIp('8.8.8.8'), false);
  assert.equal(isPrivateOrLoopbackIp('104.21.44.12'), false);
});

test('isPrivateOrLoopbackHost blocks internal domains and single-label hostnames', () => {
  assert.equal(isPrivateOrLoopbackHost('localhost'), true);
  assert.equal(isPrivateOrLoopbackHost('sub.localhost'), true);
  assert.equal(isPrivateOrLoopbackHost('metadata.google.internal'), true);
  assert.equal(isPrivateOrLoopbackHost('printer.local'), true);
  assert.equal(isPrivateOrLoopbackHost('redis'), true);
  assert.equal(isPrivateOrLoopbackHost('cdn.example.com'), false);
});

test('classifyAndValidateVideoUrl detects direct video, TikTok, and rejects invalid/unsafe URLs', () => {
  const direct = classifyAndValidateVideoUrl('https://cdn.example.com/drama/ep1.mp4#t=2');
  assert.equal(direct.valid, true);
  assert.equal(direct.sourceKind, 'direct_video');
  assert.equal(direct.normalizedUrl, 'https://cdn.example.com/drama/ep1.mp4');

  const tiktokStd = classifyAndValidateVideoUrl('https://www.tiktok.com/@creator/video/7345678901234567890');
  assert.equal(tiktokStd.valid, true);
  assert.equal(tiktokStd.sourceKind, 'tiktok');

  const tiktokShort = classifyAndValidateVideoUrl('vm.tiktok.com/ZM6abc123/');
  assert.equal(tiktokShort.valid, true);
  assert.equal(tiktokShort.sourceKind, 'tiktok');
  assert.equal(tiktokShort.normalizedUrl, 'https://vm.tiktok.com/ZM6abc123/');

  const invalid = classifyAndValidateVideoUrl('not a valid link');
  assert.equal(invalid.valid, false);
  assert.equal(invalid.error, IMPORT_ERRORS.INVALID_URL);

  const jsUrl = classifyAndValidateVideoUrl('javascript:alert(1)');
  assert.equal(jsUrl.valid, false);
  assert.equal(jsUrl.error, IMPORT_ERRORS.INVALID_URL);

  const fileUrl = classifyAndValidateVideoUrl('file:///etc/passwd');
  assert.equal(fileUrl.valid, false);
  assert.equal(fileUrl.error, IMPORT_ERRORS.INVALID_URL);

  const credsUrl = classifyAndValidateVideoUrl('https://user:pass@cdn.example.com/video.mp4');
  assert.equal(credsUrl.valid, false);
  assert.equal(credsUrl.error, IMPORT_ERRORS.INVALID_URL);
});

test('isSupportedVideoContentType allows video containers and rejects HTML/JSON/executables', () => {
  assert.equal(isSupportedVideoContentType('video/mp4'), true);
  assert.equal(isSupportedVideoContentType('video/quicktime; charset=binary'), true);
  assert.equal(isSupportedVideoContentType('video/webm'), true);
  assert.equal(isSupportedVideoContentType('text/html; charset=utf-8'), false);
  assert.equal(isSupportedVideoContentType('application/json'), false);
  assert.equal(isSupportedVideoContentType('application/x-msdownload'), false);
});

test('detectVideoContainerFromMagicBytes distinguishes real media headers from HTML and executables', () => {
  const mp4Header = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  ]);
  assert.deepEqual(detectVideoContainerFromMagicBytes(mp4Header), {
    valid: true,
    ext: '.mp4',
    mime: 'video/mp4',
  });

  const movHeader = Buffer.from([
    0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0x00, 0x00, 0x00, 0x00,
  ]);
  assert.deepEqual(detectVideoContainerFromMagicBytes(movHeader), {
    valid: true,
    ext: '.mov',
    mime: 'video/quicktime',
  });

  const webmHeader = Buffer.from([
    0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01,
  ]);
  assert.deepEqual(detectVideoContainerFromMagicBytes(webmHeader), {
    valid: true,
    ext: '.webm',
    mime: 'video/webm',
  });

  const htmlBytes = Buffer.from('<!DOCTYPE html><html><head><title>TikTok</title></head></html>');
  assert.equal(detectVideoContainerFromMagicBytes(htmlBytes).valid, false);
  assert.equal(detectVideoContainerFromMagicBytes(htmlBytes).reason, 'html_or_text');

  const elfBytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0, 0, 0, 0]);
  assert.equal(detectVideoContainerFromMagicBytes(elfBytes).valid, false);
  assert.equal(detectVideoContainerFromMagicBytes(elfBytes).reason, 'executable');
});
