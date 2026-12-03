import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { berlinMidnight, dayKey, shiftDay, weekRange } from '@/lib/time';
import { calculateFitnessHistory } from '@/lib/training/history';
import { readHealthSummary, SUMMARIZED_HEALTH_TYPES } from '@/lib/coach/health-summary';
import { isHealthRecordType } from '@/lib/mobile/health';
import { loadHealthActivities } from '@/lib/training/canonical-activities';

export const planSelect = {
  id: true, title: true, status: true, goalType: true, targetDate: true,
  currentWeek: true, totalWeeks: true, targetDistance: true, targetTimeSeconds: true,
} satisfies Prisma.TrainingPlanSelect;

export const weekSelect = {
  weekNumber: true, phase: true, targetDistance: true, actualDistance: true, focusTitle: true,
  workouts: {
    orderBy: { scheduledDate: 'asc' },
    select: {
      scheduledDate: true, title: true, description: true, sportType: true, status: true,
      targetDistance: true, targetDurationMinutes: true, targetPaceMin: true, targetPaceMax: true,
      targetHrZone: true, matchedActivityId: true,
    },
  },
} satisfies Prisma.PlanWeekSelect;

const HEALTH_SOURCE = 'Workouts aus Apple Health und Health Connect';

function dateKey(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

export async function readCoachData(userId: string, input: Record<string, unknown>) {
  const { dataset, id, sport, recordType } = input;
  const today = dayKey();
  const to = dateKey(input.to) ?? today;
  const from = dateKey(input.from) ?? (dataset === 'health' ? shiftDay(to, -13) : shiftDay(today, -55));
  const start = berlinMidnight(from);
  const end = berlinMidnight(shiftDay(to, 1));
  const period = { gte: start, lt: end };
  if (end <= start || end.getTime() - start.getTime() > 367 * 86400000) {
    return { data: { error: 'Bitte einen Zeitraum von höchstens einem Jahr je Abfrage wählen.' } };
  }

  const healthConnections = dataset === 'health'
    ? await db.mobileHealthConnection.findMany({
      where: { userId, revokedAt: null, consentedAt: { not: null } },
      select: { provider: true, consentedTypes: true },
    })
    : [];

  switch (dataset) {
    case 'profile': {
      const [profile, goals] = await Promise.all([
        db.userProfile.findUnique({
          where: { userId },
          select: {
            heightCm: true, weightKg: true, restingHeartrate: true, maxHeartrate: true,
            estimatedVo2max: true, vdotScore: true, weeklyAvailability: true, preferredLongRunDay: true,
            includeSundayRun: true, preferredTerrain: true, notes: true,
          },
        }),
        db.weeklyGoal.findMany({
          where: { userId, weekKey: { gte: from, lte: to } },
          select: { weekKey: true, activeDays: true }, orderBy: { weekKey: 'desc' },
        }),
      ]);
      return { data: { profile, goals, from, to, source: 'Coach-Profil und Wochenziele' } };
    }
    case 'fitness': {
      const asOf = new Date(Math.min(Date.now(), end.getTime() - 1));
      const [activities, metrics] = await Promise.all([
        loadHealthActivities(userId, new Date(asOf.getTime() - 280 * 86400000), asOf),
        db.healthMetric.findMany({
          where: { userId, date: { lte: asOf } },
          select: { date: true, weightKg: true, restingHeartrate: true }, orderBy: { date: 'desc' }, take: 101,
        }),
      ]);
      const runs = activities.filter(activity => activity.sportType === 'Run');
      const history = calculateFitnessHistory(userId, runs, metrics.slice(0, 100), asOf)
        .filter(point => new Date(point.date) >= start)
        .map(({ date, vo2max, vdot, maxHr, maxHrSource, restingHeartrate, weightKg }) => ({
          date, vo2max, vdot, maxHr, maxHrSource, restingHeartrate, weightKg,
        }));
      return { data: { history, source: 'Rekonstruierte Coach-Schätzwerte aus Health-Läufen und manuellen Coach-Messwerten', truncated: metrics.length > 100 } };
    }
    case 'weekly_training': {
      const weeks = new Map<string, { week: string; sport: string; sessions: number; meters: number; seconds: number }>();
      for (const activity of await loadHealthActivities(userId, start, end)) {
        if (typeof sport === 'string' && activity.sportType !== sport) continue;
        const week = weekRange(activity.startDate).key;
        const key = `${week}:${activity.sportType}`;
        const entry = weeks.get(key) ?? { week, sport: activity.sportType, sessions: 0, meters: 0, seconds: 0 };
        entry.sessions++;
        entry.meters += activity.distance;
        entry.seconds += activity.movingTime;
        weeks.set(key, entry);
      }
      return { data: { from, to, weeks: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)), source: HEALTH_SOURCE } };
    }
    case 'activities': {
      const items = (await loadHealthActivities(userId, start, end)).filter(item => typeof sport !== 'string' || item.sportType === sport);
      return { data: {
        from, to, truncated: items.length > 20, source: HEALTH_SOURCE,
        activities: items.slice(0, 20).map(item => ({
          name: item.name.slice(0, 160), sportType: item.sportType, startDate: item.startDate, distanceMeters: item.distance,
          movingTime: item.movingTime, totalElevationGain: item.totalElevationGain, averageSpeed: item.averageSpeed,
          averageHeartrate: item.averageHeartrate, maxHeartrate: item.maxHeartrate,
        })),
      } };
    }
    case 'health': {
      const type = typeof recordType === 'string' && isHealthRecordType(recordType) ? recordType : undefined;
      const [daily, records, manual] = await Promise.all([
        readHealthSummary(userId, healthConnections, from, to, type),
        // Workouts and other single events have no meaningful daily value.
        type && SUMMARIZED_HEALTH_TYPES.includes(type) ? [] : db.mobileHealthRecord.findMany({
          where: {
            userId, startAt: period, recordType: type ?? { notIn: SUMMARIZED_HEALTH_TYPES },
            OR: healthConnections.map(({ provider, consentedTypes }) => ({ provider, recordType: { in: consentedTypes } })),
          },
          select: { provider: true, recordType: true, startAt: true, endAt: true, value: true },
          orderBy: { startAt: 'desc' }, take: 21,
        }),
        db.healthMetric.findMany({
          where: { userId, date: period }, select: { date: true, weightKg: true, restingHeartrate: true },
          orderBy: { date: 'desc' }, take: 21,
        }),
      ]);
      const events = records.slice(0, 20).map(({ value, ...record }) => {
        if (record.recordType !== 'workout') return { ...record, value };
        const { activityType, exerciseType, title } = value as Prisma.JsonObject;
        return { ...record, activityType: activityType ?? exerciseType, title: title ?? undefined };
      });
      return { data: { from, to, recordType: type, ...daily, events, manual: manual.slice(0, 20),
        eventsTruncated: records.length > 20 || manual.length > 20, source: 'Apple Health, Health Connect und manuelle Coach-Messwerte' } };
    }
    case 'plans': {
      const plans = await db.trainingPlan.findMany({
        where: { userId, OR: [{ status: 'ACTIVE' }, { startDate: { lt: end }, endDate: { gte: start } }] },
        select: planSelect, orderBy: { createdAt: 'desc' }, take: 12,
      });
      return { data: { plans, from, to, source: 'DorfDüsen-Trainingspläne' } };
    }
    case 'plan_week': {
      if (typeof id !== 'string' || !Number.isInteger(input.week)) return { data: null };
      const week = await db.planWeek.findFirst({ where: { plan: { id, userId }, weekNumber: Number(input.week) }, select: weekSelect });
      return { data: { week, source: 'DorfDüsen-Trainingsplan' } };
    }
    default: return { data: { error: 'Unbekannter Datensatz.' } };
  }
}
