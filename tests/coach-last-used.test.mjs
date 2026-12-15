import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load-ts.mjs';
const { formatLastUsed } = loadTs('apps/mobile/src/coach/last-used.ts');

test('coach conversations show when they were last used', () => {
  const now = new Date('2026-12-15T15:00:00Z'); // 16:00 Berlin
  assert.equal(formatLastUsed('2026-12-15T14:59:40Z', now), 'gerade eben');
  assert.equal(formatLastUsed('2026-12-15T14:35:00Z', now), 'vor 25 Min.');
  assert.equal(formatLastUsed('2026-12-15T07:05:00Z', now), 'heute, 08:05');
  assert.equal(formatLastUsed('2026-12-14T22:30:00Z', now), 'gestern, 23:30');
  assert.equal(formatLastUsed('2026-12-11T10:00:00Z', now), 'vor 4 Tagen');
  assert.match(formatLastUsed('2026-11-02T10:00:00Z', now), /^2\. Nov\.?$/);
  assert.match(formatLastUsed('2025-11-02T10:00:00Z', now), /^2\. Nov\.? 2025$/);
  assert.equal(formatLastUsed('kaputt', now), '');
});
