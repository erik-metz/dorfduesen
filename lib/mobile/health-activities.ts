import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { inngest } from '@/lib/inngest/client';
import { buildHealthOverview } from './health-overview';
import {
  analyzeWorkout, generatedWorkoutName, healthSportType, healthWorkoutDuration, workoutWindow,
  WORKOUT_SAMPLE_TYPES, type HealthWorkoutRecord,
} from '@/lib/health/workout-analysis';

const HEALTH_ACTIVITY_PREFIX = 'health:';
const recordSelect = { id: true, provider: true, recordId: true, recordType: true, startAt: true, endAt: true, value: true, sourceName: true, sourceId: true } as const;

/** Strava's own values of a linked row; kept so the row can be restored and the Revier keeps judging Strava's track. */
export type StravaValues = {
  distance: number; movingTime: number; elapsedTime: number; averageSpeed: number | null;
  averageHeartrate: number | null; maxHeartrate: number | null; totalElevationGain: number;
};
const STRAVA_VALUE_KEYS = ['distance', 'movingTime', 'elapsedTime', 'averageSpeed', 'averageHeartrate', 'maxHeartrate', 'totalElevationGain'] as const;

export function stravaValuesOf(activity: { stravaValues?: Prisma.JsonValue | null } & StravaValues): StravaValues {
  const stored = activity.stravaValues && typeof activity.stravaValues === 'object' && !Array.isArray(activity.stravaValues)
    ? activity.stravaValues as Record<string, unknown> : null;
  return Object.fromEntries(STRAVA_VALUE_KEYS.map(key => {
    const value = stored?.[key];
    return [key, stored && (typeof value === 'number' || value === null) ? value : activity[key]];
  })) as StravaValues;
}

/** Strava's own title, kept while the athlete uses a Dorfdüsen title. */
export function storedTitle(value: Prisma.JsonValue | null | undefined) {
  const title = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).title : null;
  return typeof title === 'string' ? title : null;
}

/**
 * Analyze Health workouts whose samples changed since the last analysis.
 * Bounded per call; the rest follows on the next sync.
 */
export async function refreshWorkoutDetails(userId: string, limit = 25) {
  const stale = await db.$queryRaw<Array<{ id: string }>>`
    SELECT w.id FROM "MobileHealthRecord" w
    LEFT JOIN "WorkoutHealthDetail" d ON d."healthRecordId" = w.id
    WHERE w."userId" = ${userId} AND w."recordType" = 'workout' AND (
      d.id IS NULL OR w."updatedAt" > d."computedAt" OR EXISTS (
        SELECT 1 FROM "MobileHealthRecord" s
        WHERE s."userId" = w."userId" AND s.provider = w.provider
          AND s."recordType" IN (${Prisma.join(WORKOUT_SAMPLE_TYPES)})
          AND s."startAt" >= w."startAt" - interval '1 minute'
          AND s."startAt" <= COALESCE(w."endAt", w."startAt" + interval '6 hours') + interval '1 minute'
          AND s."updatedAt" > d."computedAt"
      )
    )
    ORDER BY w."startAt" DESC
    LIMIT ${limit}
  `;
  if (!stale.length) return { refreshed: 0, pending: false };
  const workouts = await db.mobileHealthRecord.findMany({ where: { id: { in: stale.map(row => row.id) } }, select: recordSelect });
  for (const workout of workouts) {
    const { start, end } = workoutWindow(workout);
    const computedAt = new Date();
    const samples = end > start ? await db.mobileHealthRecord.findMany({
      where: {
        userId, provider: workout.provider, recordType: { in: WORKOUT_SAMPLE_TYPES },
        startAt: { gte: new Date(start - 60_000), lte: new Date(end + 60_000) },
      },
      select: recordSelect,
    }) : [];
    const analysis = analyzeWorkout(workout as HealthWorkoutRecord, samples as HealthWorkoutRecord[]);
    const data = analysis ? {
      sportType: analysis.sportType, startAt: analysis.startAt, durationSeconds: analysis.durationSeconds,
      distanceMeters: analysis.distanceMeters, averageHeartrate: analysis.averageHeartrate, maxHeartrate: analysis.maxHeartrate,
      heartRateSamples: analysis.heartRateSamples, driftPercent: analysis.driftPercent,
      elevationGain: analysis.elevationGain, polyline: analysis.polyline,
      series: analysis.series as Prisma.InputJsonObject, splits: analysis.splits as Prisma.InputJsonArray, computedAt,
    } : {
      // Too short to analyze; stored so it is not picked up again on every sync.
      sportType: healthSportType(workout), startAt: workout.startAt, durationSeconds: Math.round(healthWorkoutDuration(workout) ?? 0),
      distanceMeters: null, averageHeartrate: null, maxHeartrate: null, heartRateSamples: 0, driftPercent: null,
      elevationGain: null, polyline: null, series: { step: 15, hr: null, distance: null }, splits: [], computedAt,
    };
    await db.workoutHealthDetail.upsert({
      where: { healthRecordId: workout.id },
      create: { userId, healthRecordId: workout.id, ...data },
      update: data,
    });
  }
  return { refreshed: workouts.length, pending: stale.length === limit };
}

type Detail = { healthRecordId: string; sportType: string; startAt: Date; durationSeconds: number; distanceMeters: number | null; averageHeartrate: number | null; maxHeartrate: number | null; elevationGain: number | null; polyline: string | null };

function healthValues(detail: Detail, workout: { startAt: Date; endAt: Date | null }) {
  const span = workout.endAt && workout.endAt > workout.startAt ? Math.round((workout.endAt.getTime() - workout.startAt.getTime()) / 1000) : detail.durationSeconds;
  return {
    distance: detail.distanceMeters && detail.distanceMeters > 0 ? detail.distanceMeters : null,
    movingTime: detail.durationSeconds,
    elapsedTime: Math.max(detail.durationSeconds, span),
    averageHeartrate: detail.averageHeartrate,
    maxHeartrate: detail.maxHeartrate,
    totalElevationGain: detail.elevationGain,
  };
}

const sameNumber = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) < 0.01);

/**
 * Keep exactly one Activity row per session, with its training values taken from Health:
 * - a Health workout matching a Strava activity turns that Strava row into a Health-linked row
 *   (Health values in the columns, Strava's values kept in `stravaValues`),
 * - a Health workout without Strava twin becomes its own row,
 * - rows whose Health workout disappeared fall back to Strava or are removed.
 * Every existing consumer (dashboard, Arena, badges, plans) therefore reads Health values.
 */
export async function reconcileHealthActivities(userId: string, options: { detailLimit?: number } = {}) {
  const { pending } = await refreshWorkoutDetails(userId, options.detailLimit ?? 25);
  const prefix = `${HEALTH_ACTIVITY_PREFIX}${userId}:`;
  const [workouts, details, stravaRows, existingHealthRows] = await Promise.all([
    db.mobileHealthRecord.findMany({ where: { userId, recordType: 'workout' }, select: recordSelect, orderBy: { startAt: 'asc' } }),
    db.workoutHealthDetail.findMany({
      where: { userId },
      select: { healthRecordId: true, sportType: true, startAt: true, durationSeconds: true, distanceMeters: true, averageHeartrate: true, maxHeartrate: true, elevationGain: true, polyline: true },
    }),
    db.activity.findMany({
      where: { userId, NOT: { stravaId: { startsWith: HEALTH_ACTIVITY_PREFIX } } },
      select: {
        id: true, stravaId: true, name: true, sportType: true, startDate: true, distance: true, movingTime: true, elapsedTime: true,
        averageSpeed: true, averageHeartrate: true, maxHeartrate: true, totalElevationGain: true, healthRecordId: true, stravaValues: true, source: true,
      },
    }),
    db.activity.findMany({ where: { userId, stravaId: { startsWith: prefix } }, select: { id: true, stravaId: true, name: true, customName: true, healthRecordId: true, distance: true, movingTime: true, elapsedTime: true, averageHeartrate: true, maxHeartrate: true, sportType: true, totalElevationGain: true, summaryPolyline: true } }),
  ]);
  const detailById = new Map(details.map(detail => [detail.healthRecordId, detail]));
  // Match against Strava's own values, not the Health values already written into linked rows.
  const matchable = stravaRows.map(row => ({ ...row, ...stravaValuesOf(row) }));
  const matches = buildHealthOverview(workouts, matchable, new Date()).activityMatches;
  const workoutById = new Map(workouts.map(workout => [workout.id, workout]));

  const linkByStravaRow = new Map<string, string>();
  const healthOnly: typeof workouts = [];
  for (const match of matches) {
    const workout = workoutById.get(match.healthRecordId);
    if (!workout) continue;
    if (match.strava) linkByStravaRow.set(match.strava.activityId, workout.id);
    else healthOnly.push(workout);
  }

  const existingByStravaId = new Map(existingHealthRows.map(row => [row.stravaId, row]));
  const desiredHealthRows = healthOnly.flatMap(workout => {
    const detail = detailById.get(workout.id);
    if (!detail || detail.durationSeconds < 60) return [];
    const values = healthValues(detail, workout);
    const value = workout.value && typeof workout.value === 'object' && !Array.isArray(workout.value) ? workout.value as Record<string, unknown> : {};
    const title = typeof value.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 160) : null;
    const distance = values.distance ?? 0;
    const stravaId = `${prefix}${workout.provider}:${workout.recordId}`;
    return [{
      stravaId,
      healthRecordId: workout.id,
      name: existingByStravaId.get(stravaId)?.customName ?? title ?? generatedWorkoutName(detail.sportType, workout.startAt, values.distance),
      sportType: detail.sportType,
      startDate: workout.startAt,
      startDateLocal: workout.startAt,
      distance,
      movingTime: values.movingTime,
      elapsedTime: values.elapsedTime,
      averageSpeed: distance > 0 ? distance / values.movingTime : null,
      averageHeartrate: values.averageHeartrate,
      maxHeartrate: values.maxHeartrate,
      totalElevationGain: values.totalElevationGain ?? 0,
      summaryPolyline: detail.polyline,
    }];
  });
  const desiredIds = new Set(desiredHealthRows.map(row => row.stravaId));
  const existingIds = new Set(existingHealthRows.map(row => row.stravaId));
  const staleRows = existingHealthRows.filter(row => !desiredIds.has(row.stravaId));
  const newRuns: Array<{ id: string; startDate: Date }> = [];
  const routeChanged: Array<{ id: string; startDate: Date }> = [];

  await db.$transaction(async tx => {
    // 1. Remove Health rows that are gone or now belong to a Strava twin; keep their plan matches.
    const stravaRowByWorkout = new Map([...linkByStravaRow].map(([activityId, workoutId]) => [workoutId, activityId]));
    for (const stale of staleRows) {
      const twin = stale.healthRecordId ? stravaRowByWorkout.get(stale.healthRecordId) : undefined;
      if (twin && !await tx.planWorkout.findFirst({ where: { matchedActivityId: twin }, select: { id: true } })) {
        await tx.planWorkout.updateMany({ where: { matchedActivityId: stale.id }, data: { matchedActivityId: twin } });
      }
    }
    if (staleRows.length) await tx.activity.deleteMany({ where: { userId, id: { in: staleRows.map(row => row.id) } } });

    // 2. Strava rows: link to Health, re-link, or restore Strava's values.
    const relinked = stravaRows.filter(row => row.healthRecordId && row.healthRecordId !== (linkByStravaRow.get(row.id) ?? null)).map(row => row.id);
    if (relinked.length) await tx.activity.updateMany({ where: { id: { in: relinked } }, data: { healthRecordId: null } });
    for (const row of stravaRows) {
      const workoutId = linkByStravaRow.get(row.id) ?? null;
      const strava = stravaValuesOf(row);
      if (!workoutId) {
        if (!row.healthRecordId && row.source === 'STRAVA') continue;
        const title = storedTitle(row.stravaValues);
        await tx.activity.update({ where: { id: row.id }, data: { ...strava, source: 'STRAVA', healthRecordId: null, stravaValues: title ? { title } : Prisma.DbNull } });
        continue;
      }
      const detail = detailById.get(workoutId);
      const workout = workoutById.get(workoutId)!;
      const health = detail ? healthValues(detail, workout) : null;
      const distance = health?.distance ?? strava.distance;
      const movingTime = health?.movingTime ?? strava.movingTime;
      const next = {
        distance,
        movingTime,
        elapsedTime: health?.elapsedTime ?? strava.elapsedTime,
        averageSpeed: health?.distance ? distance / movingTime : strava.averageSpeed,
        // Strava fills a value only where Health has none, e.g. a workout written by another app without pulse.
        averageHeartrate: health?.averageHeartrate ?? strava.averageHeartrate,
        maxHeartrate: health?.maxHeartrate ?? strava.maxHeartrate,
        totalElevationGain: health?.totalElevationGain ?? strava.totalElevationGain,
      };
      const unchanged = row.healthRecordId === workoutId && row.source === 'HEALTH' && row.stravaValues !== null
        && (Object.keys(next) as Array<keyof typeof next>).every(key => sameNumber(row[key], next[key]));
      if (unchanged) continue;
      await tx.activity.update({
        where: { id: row.id },
        data: { ...next, source: 'HEALTH', healthRecordId: workoutId, stravaValues: { ...strava, ...(storedTitle(row.stravaValues) ? { title: storedTitle(row.stravaValues) } : {}) } },
      });
    }

    // 3. Health-only rows.
    for (const row of desiredHealthRows) {
      const { stravaId, ...data } = row;
      const existing = existingByStravaId.get(stravaId);
      if (existing && existing.healthRecordId === data.healthRecordId && existing.name === data.name && existing.sportType === data.sportType
        && sameNumber(existing.distance, data.distance) && existing.movingTime === data.movingTime && existing.elapsedTime === data.elapsedTime
        && sameNumber(existing.averageHeartrate, data.averageHeartrate) && sameNumber(existing.maxHeartrate, data.maxHeartrate)
        && sameNumber(existing.totalElevationGain, data.totalElevationGain) && existing.summaryPolyline === data.summaryPolyline) continue;
      const fields = { ...data, source: 'HEALTH', detailJson: Prisma.DbNull, syncedAt: new Date() };
      const saved = await tx.activity.upsert({
        where: { stravaId },
        update: fields,
        create: { id: `health:${data.healthRecordId}`, stravaId, userId, ...fields },
        select: { id: true, startDate: true, sportType: true },
      });
      if (!existingIds.has(stravaId) && saved.sportType === 'Run') newRuns.push({ id: saved.id, startDate: saved.startDate });
      if (saved.sportType === 'Run' && data.summaryPolyline && existing?.summaryPolyline !== data.summaryPolyline) routeChanged.push({ id: saved.id, startDate: saved.startDate });
    }
  }, { timeout: 15_000 });

  await queueRevierChecks(routeChanged);
  return { createdOrUpdated: desiredHealthRows.length, removed: staleRows.length, newRuns, pending };
}

/** Health-only runs with a GPS track take part in the Revier like Strava runs. */
async function queueRevierChecks(runs: Array<{ id: string; startDate: Date }>) {
  if (!runs.length) return;
  try {
    const settings = await db.territorySettings.findUnique({ where: { id: 'revier' }, select: { enabledAt: true } });
    const events = runs.filter(run => settings && run.startDate >= settings.enabledAt).slice(0, 100)
      .map(run => ({ name: 'territory/activity.check' as const, data: { activityId: run.id } }));
    if (events.length) await inngest.send(events);
  } catch (error) {
    console.error('Health-Strecken wurden gespeichert, die Revierprüfung konnte aber nicht gestartet werden:', error);
  }
}
