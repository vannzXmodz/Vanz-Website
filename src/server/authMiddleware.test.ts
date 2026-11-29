import test from 'node:test';
import assert from 'node:assert/strict';
import type express from 'express';
import {
  canAccessJob,
  extractRequestAuthToken,
  isAdminEmail,
  PRIMARY_ADMIN_EMAIL,
  signMediaToken,
  verifyMediaToken,
} from './authMiddleware';

test('signMediaToken and verifyMediaToken enforce jobId, ownerUid, kind, and expiry', () => {
  const { token, expires } = signMediaToken('job_abc123', 'user_1', 'output', 600);
  assert.equal(verifyMediaToken(token, expires, 'job_abc123', 'user_1', 'output'), true);
  assert.equal(verifyMediaToken(token, expires, 'job_other', 'user_1', 'output'), false);
  assert.equal(verifyMediaToken(token, expires, 'job_abc123', 'user_2', 'output'), false);
  assert.equal(verifyMediaToken(token, expires, 'job_abc123', 'user_1', 'source'), false);
  assert.equal(verifyMediaToken('tampered', expires, 'job_abc123', 'user_1', 'output'), false);
  assert.equal(verifyMediaToken(token, Math.floor(Date.now() / 1000) - 10, 'job_abc123', 'user_1', 'output'), false);
});

test('canAccessJob enforces strict owner isolation unless verified admin', () => {
  assert.equal(
    canAccessJob('uid_1', {
      uid: 'uid_1',
      email: 'a@example.com',
      emailVerified: true,
      displayName: 'A',
      isAdmin: false,
    }),
    true,
  );
  assert.equal(
    canAccessJob('uid_1', {
      uid: 'uid_2',
      email: 'b@example.com',
      emailVerified: true,
      displayName: 'B',
      isAdmin: false,
    }),
    false,
  );
  assert.equal(
    canAccessJob('uid_1', {
      uid: 'admin_1',
      email: PRIMARY_ADMIN_EMAIL,
      emailVerified: true,
      displayName: 'Admin',
      isAdmin: true,
    }),
    true,
  );
  assert.equal(isAdminEmail(PRIMARY_ADMIN_EMAIL, false), false);
  assert.equal(isAdminEmail(PRIMARY_ADMIN_EMAIL, true), true);
  assert.equal(isAdminEmail('vansim123321@gmail.com', true), true);
  assert.equal(isAdminEmail('VANSIM123321@gmail.com ', true), true);
  assert.equal(isAdminEmail('other@example.com', true), false);
});

test('extractRequestAuthToken supports X-Firebase-Auth and Authorization Bearer headers', () => {
  assert.equal(
    extractRequestAuthToken({ headers: { 'x-firebase-auth': 'tok_123' } } as unknown as express.Request),
    'tok_123',
  );
  assert.equal(
    extractRequestAuthToken({ headers: { 'x-firebase-auth': 'Bearer tok_456' } } as unknown as express.Request),
    'tok_456',
  );
  assert.equal(
    extractRequestAuthToken({ headers: { authorization: 'Bearer tok_789' } } as unknown as express.Request),
    'tok_789',
  );
  assert.equal(
    extractRequestAuthToken({ headers: {} } as unknown as express.Request),
    null,
  );
});
