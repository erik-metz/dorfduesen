import type { Activity } from '@prisma/client';
import { db } from '@/lib/db';
import { generatedWorkoutName } from '@/lib/health/workout-analysis';

/**
 * One activity list per session for training decisions. The Activity table is canonical:
 * Health-linked rows already carry Health values (see reconcileHealthActivities) and
 * Strava rows remain for athletes or sessions without Health.
 */
export async function loadCanonicalActivities(userId: string, from: Date, to: Date) {
  const [activities, healthRecords] = await Promise.all([
    db.activity.findMany({ where: { userId, startDate: { gte: from, lte: to } }, omit: { detailJson: true } }),
    db.mobileHealthRecord.findMany({
      where: { userId, startAt: { gte: from, lte: to }, recordType: { in: ['resting_heart_rate', 'body_mass'] } },
      select: { id: true, provider: true, recordId: true, recordType: true, startAt: true, endAt: true, value: true, sourceName: true, sourceId: true },
      orderBy: { startAt: 'desc' }, take: 1000,
    }),
  ]);
  return { activities: activities as Activity[], healthRecords };
}

export type HealthActivity = Activity & {
  healthRecordId: string;
  activityId: string | null;
  driftPercent: number | null;
  heartRateSamples: number;
  provider: string;
};

/**
 * Activities built only from Apple Health and Health Connect workouts the athlete currently shares.
 * Strava's API terms do not allow its data in AI features, so this is what the coach model may see:
 * values come from the per-workout Health analysis, the title only from Dorfdüsen or Health.
 */
export async function loadHealthActivities(userId: string, from: Date, to: Date): Promise<HealthActivity[]> {
  const connections = await db.mobileHealthConnection.findMany({
    where: { userId, revokedAt: null, consentedAt: { not: null }, consentedTypes: { has: 'workout' } }, select: { provider: true },
  });
  if (!connections.length) return [];
  const details = await db.workoutHealthDetail.findMany({
    where: { userId, startAt: { gte: from, lt: to }, durationSeconds: { gte: 60 }, healthRecord: { provider: { in: connections.map(item => item.provider) } } },
    select: {
      healthRecordId: true, sportType: true, startAt: true, durationSeconds: true, distanceMeters: true, averageHeartrate: true,
      maxHeartrate: true, heartRateSamples: true, driftPercent: true, healthRecord: { select: { provider: true, value: true, endAt: true } },
    },
    orderBy: { startAt: 'desc' }, take: 1000,
  });
  const rows = details.length ? await db.activity.findMany({
    where: { userId, healthRecordId: { in: details.map(detail => detail.healthRecordId) } },
    select: { id: true, healthRecordId: true, customName: true, manualDistance: true },
  }) : [];
  const rowByWorkout = new Map(rows.map(row => [row.healthRecordId, row]));
  return details.map(detail => {
    const row = rowByWorkout.get(detail.healthRecordId);
    const value = detail.healthRecord.value && typeof detail.healthRecord.value === 'object' && !Array.isArray(detail.healthRecord.value)
      ? detail.healthRecord.value as Record<string, unknown> : {};
    const healthTitle = typeof value.title === 'string' && value.title.trim() ? value.title.trim() : null;
    const distance = detail.distanceMeters ?? 0;
    const end = detail.healthRecord.endAt;
    return {
      id: row?.id ?? `health:${detail.healthRecordId}`,
      activityId: row?.id ?? null,
      healthRecordId: detail.healthRecordId,
      provider: detail.healthRecord.provider,
      userId,
      stravaId: `health:${detail.healthRecordId}`,
      name: (row?.customName ?? healthTitle ?? generatedWorkoutName(detail.sportType, detail.startAt, detail.distanceMeters)).slice(0, 160),
      distance,
      extractedDistance: null,
      // A correction the athlete made in Dorfdüsen is their own data.
      manualDistance: row?.manualDistance ?? null,
      movingTime: detail.durationSeconds,
      elapsedTime: end ? Math.max(detail.durationSeconds, Math.round((end.getTime() - detail.startAt.getTime()) / 1000)) : detail.durationSeconds,
      totalElevationGain: typeof value.totalElevationGain === 'number' ? value.totalElevationGain : 0,
      sportType: detail.sportType,
      startDate: detail.startAt,
      startDateLocal: detail.startAt,
      timezone: null,
      averageSpeed: distance > 0 ? distance / detail.durationSeconds : null,
      maxSpeed: null,
      averageHeartrate: detail.averageHeartrate,
      maxHeartrate: detail.maxHeartrate,
      heartRateSamples: detail.heartRateSamples,
      driftPercent: detail.driftPercent,
      kudosCount: 0,
      commentCount: 0,
      achievementCount: 0,
      summaryPolyline: null,
      detailJson: null,
      syncedAt: detail.startAt,
      source: 'HEALTH',
      stravaValues: null,
      customName: row?.customName ?? null,
    };
  });
}
