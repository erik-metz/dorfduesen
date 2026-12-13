import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load-ts.mjs';

const { buildHealthOverview } = loadTs('lib/mobile/health-overview.ts');
const workout = (id, start, seconds, meters, activityType = 37) => ({
  id, provider: 'APPLE_HEALTH', recordId: id, recordType: 'workout', startAt: new Date(start),
  endAt: new Date(new Date(start).getTime() + seconds * 1000), sourceName: 'Apple Watch', sourceId: 'watch',
  value: { activityType, duration: { unit: 's', quantity: seconds }, ...(meters ? { totalDistance: { unit: 'meters', quantity: meters } } : {}) },
});
const strava = (id, sportType, start, elapsedTime) => ({ id, stravaId: `s-${id}`, name: 'x', sportType, startDate: new Date(start), elapsedTime, distance: 0 });
const now = new Date('2026-12-13T00:00:00Z');

test('Health runs are matched to their Strava twin, others stay Health-only', () => {
  const records = [workout('a', '2026-11-24T07:00:00Z', 2400, 5000), workout('b', '2026-11-26T07:00:00Z', 2700, 5400)];
  const { activityMatches } = buildHealthOverview(records, [strava('act-1', 'Run', '2026-11-26T07:01:00Z', 2800)], now);
  const byId = Object.fromEntries(activityMatches.map(match => [match.healthRecordId, match]));
  assert.equal(byId.a.strava, null);
  assert.equal(byId.b.strava.activityId, 'act-1');
});

test('Rowing and strength workouts match Strava rows of the same kind', () => {
  const records = [workout('row', '2026-12-11T16:55:00Z', 3730, null, 35), workout('kraft', '2026-12-10T18:09:00Z', 1500, null, 50)];
  const rows = [strava('r', 'Rowing', '2026-12-11T16:55:30Z', 3740), strava('k', 'WeightTraining', '2026-12-10T18:09:10Z', 1510)];
  const { activityMatches } = buildHealthOverview(records, rows, now);
  const byId = Object.fromEntries(activityMatches.map(match => [match.healthRecordId, match.strava?.activityId]));
  assert.equal(JSON.stringify(byId), JSON.stringify({ kraft: 'k', row: 'r' }));
});

test('A different sport at the same time is not merged', () => {
  const { activityMatches } = buildHealthOverview([workout('row', '2026-12-11T16:55:00Z', 3600, null, 35)], [strava('r', 'Run', '2026-12-11T16:56:00Z', 3600)], now);
  assert.equal(activityMatches[0].strava, null);
});

test('A generic workout written by another app matches only when it starts together', () => {
  const generic = workout('g', '2026-11-17T11:00:00Z', 3600, null, 3000);
  assert.equal(buildHealthOverview([generic], [strava('w', 'WeightTraining', '2026-11-17T11:01:00Z', 3600)], now).activityMatches[0].strava.activityId, 'w');
  assert.equal(buildHealthOverview([generic], [strava('w', 'WeightTraining', '2026-11-17T11:06:00Z', 3600)], now).activityMatches[0].strava, null);
});
