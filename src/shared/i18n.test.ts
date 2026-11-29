import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_ROUTES,
  getTranslations,
  isValidAppRoute,
  MODE_LABELS,
  normalizeRoutePath,
} from './i18n';

test('APP_ROUTES covers all 14 required pages uniquely', () => {
  assert.equal(APP_ROUTES.length, 14);
  const paths = new Set(APP_ROUTES.map((r) => r.path));
  assert.equal(paths.size, 14);
  assert.equal(isValidAppRoute('/admin'), true);
  assert.equal(isValidAppRoute('/editor/translation'), true);
  assert.equal(isValidAppRoute('/editor/subtitles'), true);
  assert.equal(isValidAppRoute('/non-existent-route'), false);
  assert.equal(normalizeRoutePath('/dashboard/'), '/dashboard');
  assert.equal(normalizeRoutePath('/unknown'), '/');
});

test('English and Khmer dictionaries contain complete non-empty strings', () => {
  const en = getTranslations('en');
  const km = getTranslations('km');
  const keys = Object.keys(en) as Array<keyof typeof en>;
  for (const key of keys) {
    assert.ok(en[key].length > 0, `Missing EN key ${key}`);
    assert.ok(km[key].length > 0, `Missing KM key ${key}`);
  }
  assert.ok(MODE_LABELS.khmer_dub_sub.km.includes('សំឡេងខ្មែរ'));
});
