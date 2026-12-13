import type { Activity, MobileHealthRecord } from '@prisma/client';
import { healthSportType, healthWorkoutDuration, sportFamily, type SportFamily } from '@/lib/health/workout-analysis';

type ActivityForMatching = Pick<Activity, 'id' | 'stravaId' | 'name' | 'sportType' | 'startDate' | 'elapsedTime' | 'distance'>;
type HealthRecordForOverview = Pick<MobileHealthRecord, 'id' | 'provider' | 'recordId' | 'recordType' | 'startAt' | 'endAt' | 'value' | 'sourceName' | 'sourceId'>;

export type HealthSignal = {
  value: number;
  unit: string;
  measuredAt: string;
  provider: string;
  sourceName: string | null;
};

const json = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nestedNumber(value: unknown, keys: string[]): number | null {
  let current = value;
  for (const key of keys) current = json(current)[key];
  return finite(current);
}

function signalValue(record: HealthRecordForOverview): { value: number; unit: string } | null {
  const value = json(record.value);
  const quantity = finite(value.quantity);
  switch (record.recordType) {
    case 'vo2_max': {
      const result = quantity ?? finite(value.vo2MillilitersPerMinuteKilogram);
      return result === null ? null : { value: result, unit: 'ml/kg/min' };
    }
    case 'resting_heart_rate': {
      const result = quantity ?? finite(value.beatsPerMinute);
      return result === null ? null : { value: result, unit: 'bpm' };
    }
    case 'heart_rate_variability': {
      const result = quantity ?? finite(value.heartRateVariabilityMillis);
      return result === null ? null : { value: result, unit: 'ms' };
    }
    case 'body_mass': {
      const kg = quantity === null ? nestedNumber(value, ['weight', 'inKilograms']) ?? nestedNumber(value, ['mass', 'inKilograms']) : quantity;
      if (kg === null) return null;
      const unit = typeof value.unit === 'string' ? value.unit.toLowerCase() : '';
      if (unit === 'g' || unit === 'gram') return { value: kg / 1000, unit: 'kg' };
      if (unit === 'lb' || unit === 'lbs' || unit === 'pound') return { value: kg * 0.45359237, unit: 'kg' };
      return { value: kg, unit: 'kg' };
    }
    case 'body_fat_percentage': {
      const result = quantity ?? finite(value.percentage);
      if (result === null) return null;
      return { value: result <= 1 ? result * 100 : result, unit: '%' };
    }
    case 'oxygen_saturation': {
      const result = quantity ?? finite(value.percentage);
      if (result === null) return null;
      return { value: result <= 1 ? result * 100 : result, unit: '%' };
    }
    case 'respiratory_rate': {
      const result = quantity ?? finite(value.rate);
      return result === null ? null : { value: result, unit: 'breaths/min' };
    }
    default:
      return null;
  }
}

function getLatestSignal(records: HealthRecordForOverview[], recordTypes: string[]): HealthSignal | null {
  for (const record of records) {
    if (!recordTypes.includes(record.recordType)) continue;
    const normalized = signalValue(record);
    if (normalized) return {
      ...normalized,
      measuredAt: record.startAt.toISOString(),
      provider: record.provider,
      sourceName: record.sourceName,
    };
  }
  return null;
}

function utcDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

function mondayOf(date: Date) {
  const monday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function recordNumber(record: HealthRecordForOverview) {
  const value = json(record.value);
  if (record.recordType === 'step_count') return finite(value.quantity) ?? finite(value.count);
  const signal = signalValue(record);
  return signal?.value ?? null;
}

function sleepStageDuration(record: HealthRecordForOverview) {
  const value = json(record.value);
  if (Array.isArray(value.stages)) {
    return value.stages.reduce((seconds, rawStage) => {
      const stage = json(rawStage);
      const stageType = finite(stage.stage);
      if (![2, 4, 5, 6].includes(stageType ?? -1)) return seconds;
      const start = typeof stage.startTime === 'string' ? new Date(stage.startTime).getTime() : NaN;
      const end = typeof stage.endTime === 'string' ? new Date(stage.endTime).getTime() : NaN;
      return Number.isFinite(start) && Number.isFinite(end) && end > start ? seconds + (end - start) / 1000 : seconds;
    }, 0);
  }
  const stageType = finite(value.value);
  if (![1, 3, 4, 5].includes(stageType ?? -1) || !record.endAt || record.endAt <= record.startAt) return 0;
  return (record.endAt.getTime() - record.startAt.getTime()) / 1000;
}

function dailyValues(records: HealthRecordForOverview[], type: string) {
  const grouped = new Map<string, Map<string, number[]>>();
  for (const record of records) {
    if (record.recordType !== type) continue;
    const day = utcDay(record.endAt ?? record.startAt);
    const source = record.sourceId ?? record.provider;
    let bySource = grouped.get(day);
    if (!bySource) { bySource = new Map(); grouped.set(day, bySource); }
    const values = bySource.get(source) ?? [];
    const value = type === 'sleep' ? sleepStageDuration(record) / 3600 : recordNumber(record);
    if (value !== null && value > 0) values.push(value);
    bySource.set(source, values);
  }
  const daily = new Map<string, number>();
  for (const [day, bySource] of grouped) {
    const sourceTotals = [...bySource.values()].map(values => type === 'sleep' || type === 'step_count' ? values.reduce((sum, value) => sum + value, 0) : median(values) ?? 0);
    const value = type === 'sleep' || type === 'step_count' ? Math.max(...sourceTotals, 0) : median(sourceTotals.filter(item => item > 0)) ?? 0;
    if (value > 0) daily.set(day, value);
  }
  return daily;
}

export const COACH_RECOVERY_TYPES = ['sleep', 'resting_heart_rate', 'heart_rate_variability'] as const;

/** Use several days from the same device source and require independent signs. */
export function needsGentlerTrainingStart(records: HealthRecordForOverview[], now: Date) {
  const recentFrom = utcDay(new Date(now.getTime() - 2 * 86400000));
  const today = utcDay(now);
  let deviations = 0;
  for (const type of COACH_RECOVERY_TYPES) {
    const sources = new Map<string, HealthRecordForOverview[]>();
    for (const record of records) {
      if (record.recordType !== type) continue;
      const source = JSON.stringify([record.provider, record.sourceId ?? record.sourceName]);
      const samples = sources.get(source) ?? [];
      samples.push(record);
      sources.set(source, samples);
    }

    // Do not average Apple Health SDNN with Health Connect RMSSD, or compare different devices.
    let mostComparable: { coverage: number; deviates: boolean } | null = null;
    for (const samples of sources.values()) {
      const recent: number[] = [];
      const reference: number[] = [];
      for (const [day, value] of dailyValues(samples, type)) {
        if (day > today) continue;
        (day >= recentFrom ? recent : reference).push(value);
      }
      if (recent.length < 2 || reference.length < 7) continue;
      const current = median(recent)!;
      const usual = median(reference)!;
      const deviates = type === 'sleep'
        ? current <= usual - 1
        : type === 'resting_heart_rate' ? current >= usual + 5 : current <= usual * 0.8;
      const coverage = recent.length * 100 + reference.length;
      if (!mostComparable || coverage > mostComparable.coverage) mostComparable = { coverage, deviates };
    }
    if (mostComparable?.deviates) deviations++;
  }
  return deviations >= 2;
}

function weeklyHealthTrends(records: HealthRecordForOverview[], now: Date) {
  const currentWeek = new Date(`${mondayOf(now)}T00:00:00.000Z`);
  const weeks = Array.from({ length: 12 }, (_, index) => {
    const start = new Date(currentWeek.getTime() - (11 - index) * 7 * 86400000);
    const end = new Date(start.getTime() + 7 * 86400000);
    const inWeek = (date: Date) => date >= start && date < end;
    const recordsInWeek = records.filter(record => inWeek(record.recordType === 'sleep' ? record.endAt ?? record.startAt : record.startAt));
    const averages = (daily: Map<string, number>) => {
      const values = [...daily].filter(([day]) => {
        const date = new Date(`${day}T00:00:00.000Z`);
        return inWeek(date);
      }).map(([, value]) => value);
      return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    };
    const medianMetric = (type: string) => {
      const daily = dailyValues(recordsInWeek, type);
      return median([...daily.values()]);
    };
    const vo2 = recordsInWeek.filter(record => record.recordType === 'vo2_max').map(record => ({ record, value: signalValue(record)?.value ?? null })).filter((item): item is { record: HealthRecordForOverview; value: number } => item.value !== null).sort((a, b) => b.record.startAt.getTime() - a.record.startAt.getTime())[0]?.value ?? null;
    return {
      weekStart: mondayOf(start),
      deviceVo2max: vo2,
      restingHeartRate: medianMetric('resting_heart_rate'),
      heartRateVariability: medianMetric('heart_rate_variability'),
      weight: medianMetric('body_mass'),
      stepsPerDay: averages(dailyValues(recordsInWeek, 'step_count')),
      sleepHours: averages(dailyValues(recordsInWeek, 'sleep')),
    };
  });
  return weeks;
}

/** Import measured weight and resting pulse into the historical read-model, retaining manual entries. */
export function healthMetricHistory(records: HealthRecordForOverview[], userId: string) {
  return records.flatMap(record => {
    const normalized = signalValue(record);
    if (!normalized) return [];
    const weightKg = record.recordType === 'body_mass' && normalized.value >= 25 && normalized.value <= 350 ? normalized.value : null;
    const restingHeartrate = record.recordType === 'resting_heart_rate' && normalized.value >= 25 && normalized.value <= 120 ? Math.round(normalized.value) : null;
    if (weightKg === null && restingHeartrate === null) return [];
    return [{ id: `health:${record.id}`, userId, date: record.startAt, weightKg, restingHeartrate, notes: `Health-Messung · ${record.sourceName ?? record.provider}` }];
  });
}

export function buildHealthOverview(records: HealthRecordForOverview[], activities: ActivityForMatching[], now: Date) {
  const sortedRecords = [...records].sort((a, b) => b.startAt.getTime() - a.startAt.getTime());
  const workouts = sortedRecords.filter(record => record.recordType === 'workout');
  const availableActivities = [...activities].sort((a, b) => a.startDate.getTime() - b.startDate.getTime());
  const matchedActivityIds = new Set<string>();
  const activityMatches = [...workouts].reverse().map(record => {
    const family: SportFamily = sportFamily(healthSportType(record));
    const duration = healthWorkoutDuration(record);
    const candidates = availableActivities.map(activity => {
      if (matchedActivityIds.has(activity.id)) return null;
      const activityFamily = sportFamily(activity.sportType);
      const startDeltaSeconds = Math.abs(activity.startDate.getTime() - record.startAt.getTime()) / 1000;
      if (startDeltaSeconds > 8 * 60) return null;
      // A generic workout on one side (e.g. "Other" written by a third-party app) matches only when it starts together.
      if (activityFamily !== family && !((activityFamily === 'OTHER' || family === 'OTHER') && startDeltaSeconds <= 180)) return null;
      if (duration !== null && Math.abs(activity.elapsedTime - duration) > Math.max(150, duration * 0.2)) return null;
      return { activity, startDeltaSeconds };
    }).filter((candidate): candidate is { activity: ActivityForMatching; startDeltaSeconds: number } => candidate !== null)
      .sort((a, b) => a.startDeltaSeconds - b.startDeltaSeconds);
    const match = candidates[0];
    if (match) matchedActivityIds.add(match.activity.id);
    return {
      healthRecordId: record.id,
      provider: record.provider,
      sourceName: record.sourceName,
      startAt: record.startAt.toISOString(),
      sport: family,
      status: match ? 'already_in_strava' as const : 'health_only' as const,
      strava: match ? { activityId: match.activity.id, id: match.activity.stravaId, name: match.activity.name, sportType: match.activity.sportType, startAt: match.activity.startDate.toISOString() } : null,
    };
  });

  const count = (types: string[]) => sortedRecords.filter(record => types.includes(record.recordType)).length;
  const providers = [...new Set(sortedRecords.map(record => record.provider))];
  return {
    from: new Date(now.getTime() - 182 * 86400000).toISOString(),
    to: now.toISOString(),
    recordCount: sortedRecords.length,
    providers,
    signals: {
      deviceVo2max: getLatestSignal(sortedRecords, ['vo2_max']),
      restingHeartRate: getLatestSignal(sortedRecords, ['resting_heart_rate']),
      heartRateVariability: getLatestSignal(sortedRecords, ['heart_rate_variability']),
      weight: getLatestSignal(sortedRecords, ['body_mass']),
      bodyFat: getLatestSignal(sortedRecords, ['body_fat_percentage']),
      oxygenSaturation: getLatestSignal(sortedRecords, ['oxygen_saturation']),
      respiratoryRate: getLatestSignal(sortedRecords, ['respiratory_rate']),
    },
    recordCounts: {
      workouts: workouts.length,
      sleep: count(['sleep']),
      steps: count(['step_count']),
      heartRateSamples: count(['heart_rate']),
    },
    weeklyTrends: weeklyHealthTrends(sortedRecords, now),
    activityMatches,
    matchedWorkoutCount: activityMatches.filter(match => match.status === 'already_in_strava').length,
    healthOnlyWorkoutCount: activityMatches.filter(match => match.status === 'health_only').length,
  };
}
