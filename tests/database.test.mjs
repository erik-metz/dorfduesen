import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';
import { loadTs } from './load-ts.mjs';

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test')) {
    throw new Error('Integration tests require a local database ending in _test');
  }
}
const db = url ? new PrismaClient({ datasources: { db: { url } } }) : null;
const users = [];
after(async () => {
  if (db) {
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.$disconnect();
  }
});
async function user() {
  const result = await db.user.create({ data: { stravaAthleteId: `test-${crypto.randomUUID()}` } });
  users.push(result.id); return result;
}
const planData = userId => ({ userId, title: 'Test', goalType: '5K', startDate: new Date('2026-01-01'), endDate: new Date('2026-03-01'), totalWeeks: 8 });
const activityData = (userId, date, distance = 5000) => ({ userId, stravaId: `test-${crypto.randomUUID()}`, name: 'Testlauf', distance, movingTime: 1800, elapsedTime: 1800, totalElevationGain: 10, sportType: 'Run', startDate: new Date(date), startDateLocal: new Date(date) });

test('database: dashboard totals cover 246 activities and all pages remain reachable', { skip: !url }, async () => {
  const u = await user();
  await db.activity.createMany({ data: Array.from({ length: 246 }, (_, i) => ({
    ...activityData(u.id, '2026-01-01T10:00:00Z', 1000), sportType: i < 120 ? 'Run' : 'Ride',
  })) });
  const { getDashboardActivities } = loadTs('lib/data/dashboard.ts', { '@/lib/db': { db } });
  const pages = await Promise.all(['1', '2', '3'].map(page => getDashboardActivities(u.id, page, 'all', '100')));
  assert.deepEqual(pages.map(p => p.activities.length), [100, 100, 46]);
  assert.equal(new Set(pages.flatMap(p => p.activities.map(a => a.id))).size, 246);
  for (const page of pages) {
    assert.equal(page.stats.activityCount, 246);
    assert.equal(page.stats.totalDistanceKm, 246);
  }
  const runs = await getDashboardActivities(u.id, '2', 'run', '100');
  assert.equal(runs.pagination.filteredCount, 120);
  assert.equal(runs.activities.length, 20);
  assert.ok(runs.activities.every(a => a.sportType === 'Run'));
  assert.equal(runs.stats.activityCount, 246);
  assert.equal((await getDashboardActivities(u.id, '999', 'all', '100')).pagination.page, 3);
  for (const [size, expectedPages, lastCount] of [['20', 13, 6], ['50', 5, 46], ['100', 3, 46]]) {
    const first = await getDashboardActivities(u.id, '1', 'all', size);
    const last = await getDashboardActivities(u.id, '999', 'all', size);
    assert.equal(first.activities.length, Number(size));
    assert.equal(first.pagination.pageCount, expectedPages);
    assert.equal(last.activities.length, lastCount);
    assert.equal(last.stats.activityCount, 246);
  }
  assert.equal((await getDashboardActivities(u.id)).activities.length, 20);
  assert.equal((await getDashboardActivities(u.id, '1', 'all', '99999')).activities.length, 20);
});

test('database: arena feed combines all members and returns the newest 20 activities', { skip: !url }, async () => {
  const members = await Promise.all([user(), user()]);
  await db.activity.createMany({ data: Array.from({ length: 22 }, (_, index) => ({
    ...activityData(members[index % 2].id, new Date(Date.UTC(2030, 0, 1, 0, index)).toISOString()),
    name: `Feed ${index}`,
  })) });
  const { getRecentArenaActivities } = loadTs('lib/arena/recent-activities.ts', {
    '@/lib/db': { db }, 'next/cache': { cacheLife() {}, cacheTag() {} },
  });
  const feed = await getRecentArenaActivities();
  assert.equal(feed.length, 20);
  assert.equal(feed[0].name, 'Feed 21');
  assert.equal(feed[19].name, 'Feed 2');
  assert.equal(new Set(feed.map(activity => activity.userId)).size, 2);
  assert.ok(feed.every(activity => activity.distanceKm === 5));
  assert.ok(feed.every(activity => !('detailJson' in activity)));
});

test('database: concurrent requests reserve one plan; deleting plans retains quota', { skip: !url }, async () => {
  const u = await user();
  const { reservePlan } = loadTs('lib/training/plan-requests.ts', { '@/lib/db': { db } });
  const reservations = await Promise.all([reservePlan(u.id, planData(u.id)), reservePlan(u.id, planData(u.id))]);
  assert.equal(reservations.filter(r => r.kind === 'created').length, 1);
  assert.equal(reservations.filter(r => r.kind === 'pending').length, 1);
  for (let i = 1; i < 5; i++) {
    await db.trainingPlan.deleteMany({ where: { userId: u.id } });
    assert.equal((await reservePlan(u.id, planData(u.id))).kind, 'created');
  }
  await db.trainingPlan.deleteMany({ where: { userId: u.id } });
  assert.equal((await reservePlan(u.id, planData(u.id))).kind, 'limit');
});

test('database: concurrent matches complete only one workout', { skip: !url }, async () => {
  const u = await user();
  const plan = await db.trainingPlan.create({ data: { ...planData(u.id), status: 'ACTIVE' } });
  const week = await db.planWeek.create({ data: { planId: plan.id, weekNumber: 1, phase: 'BASE', targetDistance: 10 } });
  const workouts = await Promise.all([1, 2].map(() => db.planWorkout.create({ data: { weekId: week.id, scheduledDate: new Date('2026-01-02'), workoutType: 'EASY', title: 'Lauf', description: 'Locker' } })));
  const activity = await db.activity.create({ data: activityData(u.id, '2026-01-02') });
  const { completeWorkoutOnce } = loadTs('lib/training/match.ts', { '@/lib/db': { db } });
  const results = await Promise.all(workouts.map(w => completeWorkoutOnce(u.id, activity.id, w.id, 'Gut')));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await db.planWorkout.count({ where: { matchedActivityId: activity.id } }), 1);
});

test('database: failed replacement rolls back partial weeks and keeps the active plan', { skip: !url }, async () => {
  const u = await user();
  const active = await db.trainingPlan.create({ data: { ...planData(u.id), status: 'ACTIVE' } });
  const replacement = await db.trainingPlan.create({ data: { ...planData(u.id), status: 'QUEUED' } });
  const baseline = { estimatedVdot: 35, averageWeeklyKm: 20, measuredMaxHr: 185 };
  const skeleton = { totalWeeks: 1, startDate: new Date('2026-01-01'), targetDate: new Date('2026-02-01'), weeks: [] };
  const generated = [{ weekNumber: 1, phase: 'BASE', targetDistance: 5, isDeloadWeek: false, workouts: [{ date: 'invalid', workoutType: 'EASY', title: 'Lauf', description: 'Locker' }] }];
  const { generatePlanFunction } = loadTs('lib/inngest/functions/generatePlan.ts', {
    '../client': { inngest: { createFunction: (options, handler) => ({ options, handler }) } },
    '@/lib/db': { db },
    '../../training/baseline': { calculateAthleteBaseline: async () => baseline },
    '../../training/periodization': { buildPeriodizationSkeleton: () => skeleton },
    '../../ai/generator': { generatePlanWithGrok: async () => generated },
  });
  const event = { data: { userId: u.id, planId: replacement.id, goalType: '5K' } };
  await assert.rejects(generatePlanFunction.handler({ event, step: { run: async (_id, fn) => fn() } }));
  assert.equal((await db.trainingPlan.findUnique({ where: { id: active.id } })).status, 'ACTIVE');
  assert.equal(await db.planWeek.count({ where: { planId: replacement.id } }), 0);
  await generatePlanFunction.options.onFailure({ event: { data: { event } } });
  assert.equal((await db.trainingPlan.findUnique({ where: { id: replacement.id } })).status, 'FAILED');
  generated[0].workouts[0].date = '2026-01-02';
  await db.trainingPlan.update({ where: { id: replacement.id }, data: { status: 'QUEUED' } });
  await generatePlanFunction.handler({ event, step: { run: async (_id, fn) => fn() } });
  assert.equal((await db.trainingPlan.findUnique({ where: { id: replacement.id } })).status, 'ACTIVE');
  assert.equal((await db.trainingPlan.findUnique({ where: { id: active.id } })).status, 'PAUSED');
});

test('database: previous-week awards exclude the current week and are idempotent', { skip: !url }, async () => {
  const previousWinner = await user();
  const currentWinner = await user();
  await db.activity.create({ data: activityData(previousWinner.id, '2026-10-01T10:00:00Z', 10000) });
  await db.activity.create({ data: activityData(currentWinner.id, '2026-10-04T22:01:00Z', 30000) });
  const { finalizeWeeklyAwards } = loadTs('lib/arena/awards-finalizer.ts', {
    '@/lib/db': { db }, 'next/cache': { cacheLife() {}, cacheTag() {} },
  });
  const reference = new Date('2026-10-04T22:05:00Z');
  await Promise.all([finalizeWeeklyAwards(reference), finalizeWeeklyAwards(reference)]);
  const holder = await db.weeklyTitleHolder.findUnique({ where: { weekKey_titleId: { weekKey: '2026-09-28', titleId: 'distance' } } });
  assert.equal(holder.userId, previousWinner.id);
  const badge = await db.userBadge.findFirst({ where: { userId: previousWinner.id, badge: { code: 'WEEKLY_DISTANCE' } } });
  assert.equal(badge.level, 1);
  assert.equal(badge.metadata.history.length, 1);
  assert.equal(await db.notification.count({ where: { userId: previousWinner.id, metadata: { path: ['titleId'], equals: 'distance' }, type: 'WEEKLY_CHAMPION' } }), 1);
});

test('database: sync leases prevent overlap and page progress survives rate limits', { skip: !url }, async () => {
  const u = await user();
  const id = Date.now();
  const raw = n => ({ id: id + n, name: 'Test', distance: 5000, moving_time: 1800, elapsed_time: 1800,
    total_elevation_gain: 10, sport_type: 'Run', start_date: '2026-01-02T10:00:00Z', start_date_local: '2026-01-02T11:00:00Z' });
  let release;
  let started;
  const fetched = new Promise(resolve => { started = resolve; });
  let nextResponse = null;
  const { syncUserActivities } = loadTs('lib/strava/sync.ts', {
    '@/lib/db': { db }, './tokens': { getValidStravaToken: async () => 'test' },
    '@/lib/inngest/client': { inngest: { send: async () => { throw new Error('Unexpected event without active plan'); } } },
    fetch: async () => {
      if (nextResponse) return nextResponse;
      started(); return new Promise(resolve => { release = resolve; });
    },
  });
  const first = syncUserActivities(u.id, 2, { page: 1, historical: true });
  await fetched;
  const overlap = await syncUserActivities(u.id, 2, { page: 1, historical: true });
  assert.equal(overlap.success, false);
  assert.ok(overlap.retryAt);
  release(Response.json([raw(1), raw(2)]));
  assert.equal((await first).hasMore, true);
  assert.equal((await db.syncState.findUnique({ where: { userId: u.id } })).historicalPage, 2);
  nextResponse = new Response('', { status: 429, headers: { 'retry-after': '60' } });
  const rateLimit = await syncUserActivities(u.id, 2, { page: 2, historical: true });
  assert.equal(rateLimit.success, false);
  assert.ok(rateLimit.retryAt);
  assert.equal((await db.syncState.findUnique({ where: { userId: u.id } })).historicalPage, 2);
  nextResponse = Response.json([raw(3)]);
  assert.equal((await syncUserActivities(u.id, 2, { page: 2, historical: true })).hasMore, false);
  const state = await db.syncState.findUnique({ where: { userId: u.id } });
  assert.ok(state.historyCompletedAt);
  assert.equal(state.lockOwner, null);
  assert.equal(await db.activity.count({ where: { userId: u.id } }), 3);
});

test('database: parallel token refreshes use the single rotated token', { skip: !url }, async () => {
  const u = await user();
  await db.account.create({ data: { userId: u.id, accessToken: 'old', refreshToken: 'refresh', expiresAt: 0 } });
  const previousId = process.env.STRAVA_CLIENT_ID;
  const previousSecret = process.env.STRAVA_CLIENT_SECRET;
  process.env.STRAVA_CLIENT_ID = 'test'; process.env.STRAVA_CLIENT_SECRET = 'test';
  let refreshes = 0;
  const { getValidStravaToken } = loadTs('lib/strava/tokens.ts', {
    '@/lib/db': { db }, fetch: async () => {
      refreshes++;
      return Response.json({ access_token: 'new', refresh_token: 'rotated', expires_at: Math.floor(Date.now() / 1000) + 3600 });
    },
  });
  try {
    assert.deepEqual(await Promise.all([getValidStravaToken(u.id), getValidStravaToken(u.id)]), ['new', 'new']);
    assert.equal(refreshes, 1);
  } finally {
    if (previousId === undefined) delete process.env.STRAVA_CLIENT_ID; else process.env.STRAVA_CLIENT_ID = previousId;
    if (previousSecret === undefined) delete process.env.STRAVA_CLIENT_SECRET; else process.env.STRAVA_CLIENT_SECRET = previousSecret;
  }
});

test('database: coach health data covers every day despite thousands of watch samples', { skip: !url }, async () => {
  const u = await user();
  const provider = 'APPLE_HEALTH';
  await db.mobileHealthConnection.create({
    data: { userId: u.id, provider, consentedAt: new Date(), consentedTypes: ['heart_rate', 'step_count', 'sleep', 'workout'] },
  });
  const record = (recordType, startAt, value, sourceId = 'watch', minutes = 1) => ({
    userId: u.id, provider, recordId: crypto.randomUUID(), recordType, sourceId, value,
    startAt: new Date(startAt), endAt: new Date(Date.parse(startAt) + minutes * 60000),
  });
  const days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
  await db.mobileHealthRecord.createMany({ data: days.flatMap(day => [
    ...Array.from({ length: 200 }, (_, i) => record('heart_rate', `${day}T10:${String(i % 60).padStart(2, '0')}:00Z`, { quantity: 60 + i % 2 * 20, unit: 'count/min' })),
    record('step_count', `${day}T10:00:00Z`, { quantity: 5000, unit: 'count' }),
    record('step_count', `${day}T12:00:00Z`, { quantity: 3000, unit: 'count' }),
    record('step_count', `${day}T10:00:00Z`, { quantity: 6000, unit: 'count' }, 'phone'),
    record('vo2_max', `${day}T10:00:00Z`, { quantity: 46, unit: 'mL/min·kg' }),
  ]).concat([
    record('sleep', '2026-01-05T21:00:00Z', { value: 3 }, 'watch', 120),
    record('sleep', '2026-01-05T23:00:00Z', { value: 4 }, 'watch', 300),
    record('sleep', '2026-01-05T21:00:00Z', { value: 0 }, 'watch', 480),
    record('workout', '2026-01-06T10:00:00Z', { activityType: 20 }, 'watch', 30),
  ]) });
  const { readCoachData } = loadTs('lib/coach/chat-data.ts', { '@/lib/db': { db } });
  const read = async input => JSON.parse(JSON.stringify((await readCoachData(u.id, { dataset: 'health', to: '2026-01-08', ...input })).data));
  const data = await read({});
  assert.deepEqual(data.summary.map(item => item.date), days);
  assert.deepEqual(data.summary[1], { date: '2026-01-06', heart_rate: { avg: 70, min: 60, max: 80 }, sleep: 7, step_count: 8000 });
  assert.equal(data.events[0].activityType, 20);
  const year = await read({ from: '2025-02-01' });
  assert.equal(year.granularity, 'month');
  assert.equal(year.summary[0].daysWithData, 4);
  assert.equal(year.summary[0].step_count, 8000);
  await db.mobileHealthConnection.updateMany({ where: { userId: u.id }, data: { revokedAt: new Date() } });
  assert.deepEqual((await read({})).summary, []);
});

test('database: mobile coach streams owned data, saves the reply and accepts a proposal once', { skip: !url }, async () => {
  const [athlete, other] = await Promise.all([user(), user()]);
  // Strava activities must never reach the coach model.
  await db.activity.create({ data: { ...activityData(athlete.id, '2026-01-05T10:00:00Z'), manualDistance: 99000 } });
  const { readCoachData } = loadTs('lib/coach/chat-data.ts', { '@/lib/db': { db } });
  const provider = 'APPLE_HEALTH';
  const healthRange = { dataset: 'weekly_training', from: '2026-01-05', to: '2026-01-11' };
  const workout = userId => ({ userId, provider, recordId: crypto.randomUUID(), recordType: 'workout',
    startAt: new Date('2026-01-05T10:00:00Z'), endAt: new Date('2026-01-05T10:45:00Z'),
    value: { activityType: 37, duration: 2700, totalDistance: { quantity: 7500, unit: 'm' } } });
  await db.mobileHealthRecord.createMany({ data: [workout(athlete.id), workout(other.id)] });
  assert.equal((await readCoachData(athlete.id, healthRange)).data.weeks.length, 0);
  const consent = { userId_provider: { userId: athlete.id, provider } };
  await db.mobileHealthConnection.create({ data: { userId: athlete.id, provider, consentedAt: new Date(), consentedTypes: ['workout'] } });
  const { activities } = (await readCoachData(athlete.id, { ...healthRange, dataset: 'activities' })).data;
  assert.deepEqual([activities.length, activities[0].distanceMeters], [1, 7500]);
  assert.equal((await readCoachData(athlete.id, { dataset: 'fitness' })).data.history.length, 8);
  await db.mobileHealthConnection.update({ where: consent, data: { revokedAt: new Date() } });
  assert.equal((await readCoachData(athlete.id, healthRange)).data.weeks.length, 0);
  await db.mobileHealthConnection.update({ where: consent, data: { revokedAt: null } });

  let aiCalls = 0;
  let dispatched = 0;
  const mocks = {
    '@/lib/db': { db },
    '@/lib/auth/session': { getCurrentUser: async () => athlete },
    '@/lib/inngest/client': { inngest: { send: async () => { dispatched++; } } },
    'next/cache': { revalidateTag() {}, updateTag() {}, cacheLife() {}, cacheTag() {} },
    'next/server': { NextResponse: { json: Response.json }, after: task => { void task(); } },
    '@/lib/coach/models': { getCoachModels: async () => [{ id: 'test', effort: null }], chooseDefault: models => models[0], isPremium: () => false, modelOptions: () => [] },
    '@/lib/coach/spend': { CoachBudgetError: class extends Error {}, estimateCoachCost: () => 0, reserveCoachSpend: async () => async () => {} },
    '@/lib/ai/xai': {
      xai: { responses: { create: async function* ({ input, store }) {
        assert.equal(store, false);
        aiCalls++;
        if (aiCalls === 1) {
          yield { type: 'response.completed', response: { output: [
            { call_id: 'weekly', type: 'function_call', name: 'read_training_data', arguments: '{"dataset":"weekly_training","from":"2026-01-05","to":"2026-01-11"}' },
            { call_id: 'plan', type: 'function_call', name: 'propose_training_plan', arguments: '{"goalType":"5K","title":"Testplan","weeklyAvailability":3}' },
          ] } };
        } else {
          const result = JSON.parse(input.find(item => item.type === 'function_call_output' && item.call_id === 'weekly').output);
          assert.equal(result.weeks.length, 1);
          assert.equal(result.weeks[0].sessions, 1);
          assert.equal(result.weeks[0].meters, 7500);
          yield { type: 'response.output_text.delta', delta: 'Du bist 7,5 km gelaufen.' };
          yield { type: 'response.completed', response: { output: [] } };
        }
      } } },
    },
  };
  const coach = loadTs('app/api/mobile/coach/route.ts', mocks);
  const foreignCoach = loadTs('app/api/mobile/coach/route.ts', { ...mocks, '@/lib/auth/session': { getCurrentUser: async () => other } });
  const base = 'https://example.com/api/mobile/coach';
  const headers = { Authorization: 'Bearer ' + 'a'.repeat(43) };
  const post = data => new Request(base, { method: 'POST', headers, body: JSON.stringify(data) });
  const message = { requestId: crypto.randomUUID(), question: 'Wie lief die Woche? Erstelle mir einen 5-km-Plan.', consent: 'coach-xai-v1' };
  const previousKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = 'test';
  try {
    assert.equal((await coach.GET(new Request(base))).status, 401);
    const streamed = await coach.POST(post(message));
    assert.match(streamed.headers.get('content-type'), /application\/x-ndjson/);
    const events = (await streamed.text()).trim().split('\n').map(JSON.parse);
    const { conversation } = events[0];
    const { turn } = events.at(-1);
    assert.equal(turn.answer, 'Du bist 7,5 km gelaufen.');
    assert.equal(turn.proposal.weeklyAvailability, 3);
    const page = new Request(base + '?conversation=' + conversation.id, { headers });
    assert.equal((await (await coach.GET(page)).json()).turns[0].status, 'COMPLETE');
    assert.equal((await foreignCoach.GET(page)).status, 404);
    assert.equal((await (await coach.POST(post(message))).json()).turn.id, turn.id);
    assert.equal(aiCalls, 2);

    const confirm = { action: 'confirm', turnId: turn.id };
    assert.equal((await foreignCoach.POST(post(confirm))).status, 404);
    const confirmations = await Promise.all([coach.POST(post(confirm)), coach.POST(post(confirm))]);
    assert.ok(confirmations.every(response => response.ok));
    const plans = await Promise.all(confirmations.map(response => response.json()));
    assert.equal(plans[0].planId, plans[1].planId);
    assert.equal(dispatched, 1);
    const planPage = new Request(base + '?plan=' + plans[0].planId, { headers });
    assert.equal((await coach.GET(planPage)).status, 200);
    assert.equal((await foreignCoach.GET(planPage)).status, 404);

    const remove = () => new Request(page.url, { method: 'DELETE', headers });
    await foreignCoach.DELETE(remove());
    assert.equal((await coach.GET(page)).status, 200);
    await coach.DELETE(remove());
    assert.equal((await coach.GET(page)).status, 404);
    assert.equal((await db.coachChatQuota.findUnique({ where: { userId: athlete.id } })).count, 1);
  } finally {
    if (previousKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousKey;
  }
});
