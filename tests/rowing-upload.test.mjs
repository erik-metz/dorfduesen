import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load-ts.mjs';

const { buildRowingTcx, strokePoints, rowingDescription, isOpenRowAppSource } = loadTs('lib/strava/rowing-tcx.ts');
const plain = value => JSON.parse(JSON.stringify(value));
const start = new Date('2026-12-27T10:00:00Z');
const all = (text, tag) => [...text.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map(match => match[1]);

test('Only OpenRowApp workouts are passed on', () => {
  assert.equal(isOpenRowAppSource('app.openrowapp'), true);
  assert.equal(isOpenRowAppSource('app.openrowapp.watchkitapp'), true);
  assert.equal(isOpenRowAppSource('app.openrowapple'), false);
  assert.equal(isOpenRowAppSource('com.apple.health.1234'), false);
  assert.equal(isOpenRowAppSource(null), false);
});

test('Malformed and backward points are dropped', () => {
  assert.deepEqual(plain(strokePoints([[10, 30, 90, 20], [10, 40, 90, 20], [20, 20, 90, 20], ['a', 1, 2, 3], [30, 90, -5, 20], [40, 130, 100, 22]])),
    [[10, 30, 90, 20], [40, 130, 100, 22]]);
  assert.deepEqual(plain(strokePoints('x')), []);
});

test('TCX carries distance, pulse, stroke rate and watts per trackpoint', () => {
  const heart = [0, 5, 10, 15, 20].map(second => ({ time: start.getTime() + second * 1000, bpm: 120 + second }));
  const tcx = buildRowingTcx({ start, durationSeconds: 60, distanceMeters: 200, calories: 12.4, heart, strokes: [[10, 30, 90, 20], [20, 70, 110, 24], [50, 190, 0, 0]] });
  assert.equal(all(tcx, 'Time').length, 13);
  assert.equal(all(tcx, 'Time')[0], '2026-12-27T10:00:00.000Z');
  assert.equal(all(tcx, 'Time').at(-1), '2026-12-27T10:01:00.000Z');
  const metres = all(tcx.split('<Track>')[1], 'DistanceMeters').map(Number);
  assert.deepEqual(metres.slice(0, 5), [0, 15, 30, 50, 70]);
  assert.equal(metres.at(-1), 200);
  assert.ok(metres.every((value, index) => index === 0 || value >= metres[index - 1]));
  assert.deepEqual(all(tcx, 'Watts').slice(0, 6), ['90', '90', '90', '110', '110', '0']);
  assert.deepEqual(all(tcx, 'Cadence').slice(0, 4), ['20', '20', '20', '24']);
  // An old pulse is not carried on
  assert.equal(all(tcx, 'Value').length, 9);
  assert.equal(all(tcx, 'Calories')[0], '12');
});

test('Without a course only the total distance is claimed', () => {
  const tcx = buildRowingTcx({ start, durationSeconds: 60, distanceMeters: 200, calories: null, heart: [], strokes: [] });
  assert.deepEqual(all(tcx, 'DistanceMeters'), ['200.0']);
  assert.equal(all(tcx, 'Watts').length, 0);
});

test('The description names the averages over the time rowed', () => {
  assert.equal(rowingDescription([[10, 30, 100, 20], [20, 30, 0, 0], [30, 70, 120, 24]].map(point => point)), 'Mit OpenRowApp gerudert · Ø 110 W · Ø 22 Schläge/min');
  assert.equal(rowingDescription([]), 'Mit OpenRowApp gerudert');
});

function setup({ account, uploads = [], heart = true, linked = [], ageMinutes = 5, response } = {}) {
  const end = new Date(Date.now() - ageMinutes * 60_000), begin = new Date(end.getTime() - 1800_000);
  const workout = { id: 'w1', provider: 'APPLE_HEALTH', recordId: 'r1', sourceId: 'app.openrowapp', startAt: begin, endAt: end,
    value: { activityType: 35, totalDistance: { quantity: 6000, unit: 'm' }, rowingStrokes: [[10, 30, 100, 20]] } };
  const sent = [], requests = [];
  const db = {
    account: { findUnique: async () => account },
    mobileHealthRecord: { findMany: async ({ where }) => where.recordType === 'workout' ? (begin >= where.startAt.gte ? [workout] : []) : [{ startAt: begin, value: { quantity: 130 } }],
      findFirst: async () => heart ? { id: 'h' } : null, findUnique: async () => workout },
    stravaUpload: { findMany: async () => uploads, createMany: async ({ data }) => { uploads.push(data[0]); return { count: 1 }; }, deleteMany: async () => { uploads.length = 0; } },
    activity: { findMany: async () => linked, findUnique: async () => null },
  };
  const lib = loadTs('lib/strava/rowing-upload.ts', {
    '@/lib/db': { db }, '@/lib/inngest/client': { inngest: { send: async event => sent.push(event) } },
    './tokens': { getValidStravaToken: async () => 'token' },
    fetch: async (url, init) => { requests.push({ url, init }); return response ?? Response.json({ id_str: '77', activity_id: null, error: null }, { status: 201 }); },
  });
  return { lib, sent, requests, uploads };
}
const on = { scope: 'read,activity:read_all,activity:write', rowingUploadSince: new Date(0) };

test('A workout is queued once, and only when switched on and permitted', async () => {
  const { lib, sent } = setup({ account: on });
  assert.equal(await lib.queueRowingUploads('u'), 1);
  assert.equal(await lib.queueRowingUploads('u'), 0);
  assert.equal(sent.length, 1);
  assert.equal(await setup({ account: { ...on, rowingUploadSince: null } }).lib.queueRowingUploads('u'), 0);
  assert.equal(await setup({ account: { ...on, scope: 'read,activity:read_all' } }).lib.queueRowingUploads('u'), 0);
  assert.equal(await setup({ account: { ...on, rowingUploadSince: new Date() } }).lib.queueRowingUploads('u'), 0);
  assert.equal(await setup({ account: on, linked: [{ healthRecordId: 'w1' }] }).lib.queueRowingUploads('u'), 0);
});

test('It waits for the pulse, but not forever', async () => {
  assert.equal(await setup({ account: on, heart: false }).lib.queueRowingUploads('u'), 0);
  assert.equal(await setup({ account: on, heart: false, ageMinutes: 90 }).lib.queueRowingUploads('u'), 1);
});

test('A duplicate on Strava counts as uploaded, other errors are kept', () => {
  const { lib } = setup({ account: on });
  assert.equal(lib.readUpload({ id: 5, error: "rowapp-1.tcx duplicate of <a href='/activities/123'>Rudern</a>" }).activityId, '123');
  assert.equal(lib.readUpload({ id: 5, error: 'The file is malformed.' }).error, 'The file is malformed.');
  assert.deepEqual(plain(lib.readUpload({ id_str: '9', activity_id: 42, error: null })), { uploadId: '9', activityId: '42', error: null });
});

test('The upload is sent as rowing with a stable id', async () => {
  const { lib, requests } = setup({ account: on });
  const state = await lib.sendRowingUpload('u', 'r1');
  assert.equal(state.uploadId, '77');
  const { url, init } = requests[0];
  assert.equal(url, 'https://www.strava.com/api/v3/uploads');
  assert.equal(init.body.get('sport_type'), 'Rowing');
  assert.equal(init.body.get('external_id'), 'rowapp-r1');
  assert.match(await init.body.get('file').text(), /<Watts>100<\/Watts>/);
  await assert.rejects(setup({ account: on, response: Response.json({}, { status: 401 }) }).lib.sendRowingUpload('u', 'r1'), /401/);
});
