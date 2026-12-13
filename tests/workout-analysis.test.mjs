import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load-ts.mjs';

const { analyzeWorkout, timeInZones, minuteSeries, healthSportType, generatedWorkoutName } = loadTs('lib/health/workout-analysis.ts');
const start = new Date('2026-11-29T08:00:00Z');
const at = seconds => new Date(start.getTime() + seconds * 1000);
const run = (seconds, meters) => ({
  id: 'w', provider: 'APPLE_HEALTH', recordId: 'w', recordType: 'workout', startAt: start, endAt: at(seconds), sourceName: 'Watch', sourceId: 'watch',
  value: { activityType: 37, duration: { unit: 's', quantity: seconds }, ...(meters ? { totalDistance: { unit: 'm', quantity: meters } } : {}) },
});
const hr = (second, bpm, sourceId = 'watch') => ({ id: `h${second}${sourceId}`, provider: 'APPLE_HEALTH', recordId: `h${second}`, recordType: 'heart_rate', startAt: at(second), endAt: at(second), sourceName: 'Watch', sourceId, value: { quantity: bpm, unit: 'count/min' } });
const dist = (from, to, meters) => ({ id: `d${from}`, provider: 'APPLE_HEALTH', recordId: `d${from}`, recordType: 'walking_running_distance', startAt: at(from), endAt: at(to), sourceName: 'Watch', sourceId: 'watch', value: { quantity: meters, unit: 'm' } });

test('A steady 10 km run gives average, max, splits and small drift', () => {
  const samples = [];
  for (let second = 0; second < 3600; second += 5) samples.push(hr(second, 150 + (second % 60 === 0 ? 2 : 0)));
  for (let second = 0; second < 3600; second += 60) samples.push(dist(second, second + 60, 10000 / 60));
  const result = analyzeWorkout(run(3600, 10000), samples);
  assert.equal(result.sportType, 'Run');
  assert.equal(result.distanceMeters, 10000);
  assert.ok(Math.abs(result.averageHeartrate - 150.2) < 0.5);
  assert.equal(result.maxHeartrate, 152);
  assert.equal(result.splits.length, 10);
  assert.ok(result.splits.every(split => Math.abs(split.seconds - 360) <= 15 && split.averageHeartrate >= 150));
  assert.ok(Math.abs(result.driftPercent) < 2);
  assert.equal(result.series.step, 15);
  assert.equal(result.series.hr.length, 240);
});

test('Pulse rising at the same pace shows as decoupling', () => {
  const samples = [];
  for (let second = 0; second < 3600; second += 5) samples.push(hr(second, second < 1800 ? 140 : 154));
  for (let second = 0; second < 3600; second += 60) samples.push(dist(second, second + 60, 10000 / 60));
  const result = analyzeWorkout(run(3600, 10000), samples);
  assert.ok(result.driftPercent > 5, `drift ${result.driftPercent}`);
});

test('Readings from another source are used only when the recording device has none', () => {
  const own = analyzeWorkout(run(1800, null), [hr(10, 120), hr(20, 90, 'phone')]);
  assert.equal(own.averageHeartrate, 120);
  const fallback = analyzeWorkout(run(1800, null), [hr(20, 90, 'phone')]);
  assert.equal(fallback.averageHeartrate, 90);
});

test('Health Connect sample arrays and daily distance totals', () => {
  const workout = { id: 'w', provider: 'HEALTH_CONNECT', recordId: 'w', recordType: 'workout', startAt: start, endAt: at(1800), sourceName: 'garmin', sourceId: 'garmin', value: { exerciseType: 56 } };
  const heart = { id: 'h', provider: 'HEALTH_CONNECT', recordId: 'h', recordType: 'heart_rate', startAt: at(0), endAt: at(1800), sourceName: 'garmin', sourceId: 'garmin',
    value: { samples: [{ time: at(60).toISOString(), beatsPerMinute: 140 }, { time: at(900).toISOString(), beatsPerMinute: 160 }, { time: at(4000).toISOString(), beatsPerMinute: 200 }] } };
  const daily = { id: 'd', provider: 'HEALTH_CONNECT', recordId: 'd', recordType: 'distance', startAt: new Date('2026-11-28T23:00:00Z'), endAt: new Date('2026-11-29T22:59:59Z'), sourceName: 'garmin', sourceId: 'garmin', value: { distance: { inMeters: 9000 } } };
  const result = analyzeWorkout(workout, [heart, daily]);
  assert.equal(result.sportType, 'Run');
  assert.equal(result.averageHeartrate, 150);
  assert.equal(result.maxHeartrate, 160);
  assert.equal(result.distanceMeters, null);
});

test('Zones, minute series and sport names', () => {
  const series = { step: 15, hr: [90, 100, 130, 150, 150, null, 185], distance: null };
  const zones = timeInZones(series, [{ zone: 1, minHr: 95, maxHr: 114 }, { zone: 2, minHr: 114, maxHr: 133 }, { zone: 3, minHr: 133, maxHr: 152 }, { zone: 4, minHr: 152, maxHr: 171 }, { zone: 5, minHr: 171, maxHr: 190 }]);
  assert.equal(JSON.stringify(zones.map(zone => zone.seconds)), '[15,15,15,30,0,15]');
  const minutes = minuteSeries({ step: 15, hr: [100, 110, 120, 130, 140, 150, 160, 170], distance: [10, 20, 30, 40, 50, 60, 70, 80] });
  assert.equal(JSON.stringify(minutes.map(point => [point.minute, point.hr, point.distanceMeters])), '[[1,115,40],[2,155,80]]');
  assert.equal(healthSportType({ provider: 'APPLE_HEALTH', value: { activityType: 35 } }), 'Rowing');
  assert.equal(healthSportType({ provider: 'HEALTH_CONNECT', value: { exerciseType: 70 } }), 'WeightTraining');
  assert.equal(generatedWorkoutName('Run', new Date('2026-10-18T07:06:00Z'), 9951), 'Sonntagsrunde, 10,0 km');
  assert.equal(generatedWorkoutName('Rowing', new Date('2026-12-11T16:55:00Z'), null), 'Rudern am Freitagabend');
});

test('Strava sync keeps Health values and the own title of a linked activity', async () => {
  const upserts = [];
  const { syncUserActivities } = loadTs('lib/strava/sync.ts', {
    '@/lib/db': { db: {
      syncState: { upsert: async () => ({}), updateMany: async () => ({ count: 1 }) },
      trainingPlan: { findFirst: async () => null },
      territorySettings: { findUnique: async () => null },
      activity: {
        findMany: async () => [{ stravaId: '123', healthRecordId: 'w1', customName: 'No rain no gain' }],
        upsert: async args => { upserts.push(args); return { id: 'a' }; },
      },
      syncLog: { create: async () => ({}) },
    } },
    './tokens': { getValidStravaToken: async () => 'test' },
    '@/lib/inngest/client': { inngest: { send: async () => {} } },
    '@/lib/mobile/health-activities': { reconcileHealthActivities() {} },
    '@/lib/cache-tags': { cacheTags: {}, invalidateCacheTags() {} },
    fetch: async () => Response.json([{ id: 123, name: 'Morning Run', distance: 10050, moving_time: 3500, elapsed_time: 3600, average_heartrate: 158,
      total_elevation_gain: 40, type: 'Run', start_date: '2026-11-29T08:07:00Z', start_date_local: '2026-11-29T09:07:00Z' }]),
  });
  await syncUserActivities('runner');
  const update = upserts[0].update;
  assert.equal(update.name, undefined);
  assert.equal(update.distance, undefined);
  assert.equal(update.averageHeartrate, undefined);
  assert.equal(update.stravaValues.distance, 10050);
  assert.equal(update.stravaValues.averageHeartrate, 158);
  assert.equal(update.stravaValues.title, 'Morning Run');
  assert.equal(update.totalElevationGain, undefined);
  assert.equal(update.stravaValues.totalElevationGain, 40);
});

test('App route encoding round-trips into distance, altitude and climb on the server', () => {
  const { encodeRoute } = loadTs('apps/mobile/src/health/route.ts');
  const { healthRoute } = loadTs('lib/health/workout-analysis.ts');
  // 30 minutes north along a meridian at ~2.8 m/s, climbing 30 m and descending again.
  const points = Array.from({ length: 1801 }, (_, second) => ({
    latitude: 49 + (second * 2.8) / 111195, longitude: 8.4, altitude: 100 + 30 * Math.sin(Math.PI * second / 1800),
    time: start.getTime() + second * 1000, accuracy: 5,
  }));
  const encoded = encodeRoute(points);
  assert.ok(JSON.stringify(encoded).length < 20000, 'fits one Health record');
  const workout = { ...run(1800, null), recordId: 'w1', value: { activityType: 37, duration: 1800 } };
  const route = { id: 'r', provider: 'APPLE_HEALTH', recordId: 'w1:route', recordType: 'workout_route', startAt: start, endAt: at(1800), sourceName: 'Watch', sourceId: 'watch', value: { workoutRecordId: 'w1', ...encoded } };
  assert.equal(healthRoute(route).points.length, encoded.times.length);
  const result = analyzeWorkout(workout, [route]);
  assert.ok(Math.abs(result.distanceMeters - 5040) < 60, `distance ${result.distanceMeters}`);
  assert.ok(Math.abs(result.elevationGain - 30) < 3, `climb ${result.elevationGain}`);
  assert.equal(result.splits.length, 5);
  assert.ok(result.series.altitude.filter(value => value !== null).length > 100);
  assert.equal(result.polyline, encoded.polyline);
});

test('The device elevation total wins over the route estimate', () => {
  const workout = { ...run(1800, 5000), value: { activityType: 37, duration: 1800, totalDistance: { unit: 'm', quantity: 5000 }, totalElevationGain: 42.5 } };
  assert.equal(analyzeWorkout(workout, []).elevationGain, 42.5);
  assert.equal(analyzeWorkout(run(1800, 5000), []).elevationGain, null);
});
