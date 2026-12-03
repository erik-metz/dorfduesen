import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import type { HealthRecordType } from '@/lib/mobile/health';
import { berlinMidnight, shiftDay } from '@/lib/time';

const TOTALS: Partial<Record<HealthRecordType, string>> = {
  step_count: 'steps', distance: 'km', walking_running_distance: 'km', cycling_distance: 'km', swimming_distance: 'km',
  active_energy: 'kcal', exercise_time: 'min', sleep: 'h asleep, dated by wake-up day',
};
const MEASUREMENTS: Partial<Record<HealthRecordType, string>> = {
  heart_rate: 'bpm, sample average biased upwards by workouts', resting_heart_rate: 'bpm', walking_heart_rate_average: 'bpm', heart_rate_variability: 'ms',
  oxygen_saturation: '%', respiratory_rate: 'breaths/min', body_mass: 'kg', lean_body_mass: 'kg', body_fat_percentage: '%',
  vo2_max: 'ml/kg/min',
};
const UNITS = { ...TOTALS, ...MEASUREMENTS };
export const SUMMARIZED_HEALTH_TYPES = Object.keys(UNITS) as HealthRecordType[];

type Connection = { provider: string; consentedTypes: string[] };
type DailyValue = { day: string; type: HealthRecordType; value: number; min: number; max: number };
type Bucket = { date: string; daysWithData?: number } & Partial<Record<HealthRecordType, number | { avg: number; min: number; max: number }>>;

const round = (value: number) => Math.round(value * 10) / 10;

function weekOf(day: string) {
  return shiftDay(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
}

/** A watch writes thousands of samples a day, so they are condensed in the database before the coach sees them. */
export async function readHealthSummary(userId: string, connections: Connection[], from: string, to: string, type?: HealthRecordType) {
  const allowed = connections.flatMap(({ provider, consentedTypes }) => {
    const types = SUMMARIZED_HEALTH_TYPES.filter(item => consentedTypes.includes(item) && (!type || item === type));
    return types.length ? [Prisma.sql`(provider = ${provider} AND "recordType" IN (${Prisma.join(types)}))`] : [];
  });
  const start = berlinMidnight(from);
  const end = berlinMidnight(shiftDay(to, 1));
  // Sleep from 18:00 on belongs to the following morning. Phone and watch both count
  // steps, so one source is chosen per day instead of adding them up.
  const daily = allowed.length ? await db.$queryRaw<DailyValue[]>`
    WITH records AS (
      SELECT "recordType" AS type, coalesce("sourceId", provider) AS source, value, "startAt", "endAt",
        to_char(("startAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')
          + CASE WHEN "recordType" = 'sleep' THEN interval '6 hours' ELSE interval '0' END, 'YYYY-MM-DD') AS day
      FROM "MobileHealthRecord"
      WHERE "userId" = ${userId} AND (${Prisma.join(allowed, ' OR ')})
        AND "startAt" >= ${new Date(start.getTime() - 6 * 3600000)} AND "startAt" < ${end}
    ), samples AS (
      SELECT type, source, day, sample.amount
      FROM records CROSS JOIN LATERAL (
        SELECT coalesce(
          (value->>'quantity')::float8 * CASE value->>'unit'
            WHEN 'm' THEN 0.001 WHEN 'mi' THEN 1.609344 WHEN 'yd' THEN 0.0009144 WHEN 'ft' THEN 0.0003048
            WHEN 'g' THEN 0.001 WHEN 'lb' THEN 0.45359237 WHEN 'kJ' THEN 0.2390057 ELSE 1 END,
          (value->>'count')::float8, (value#>>'{distance,inKilometers}')::float8, (value#>>'{energy,inKilocalories}')::float8,
          (value->>'beatsPerMinute')::float8, (value->>'heartRateVariabilityMillis')::float8, (value->>'percentage')::float8,
          (value->>'rate')::float8, (value#>>'{weight,inKilograms}')::float8, (value#>>'{mass,inKilograms}')::float8,
          (value->>'vo2MillilitersPerMinuteKilogram')::float8
        ) AS amount WHERE type <> 'sleep'
        UNION ALL
        SELECT (item->>'beatsPerMinute')::float8
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(value->'samples') = 'array' THEN value->'samples' ELSE '[]' END) item
        WHERE type = 'heart_rate'
        UNION ALL
        SELECT extract(epoch FROM "endAt" - "startAt")::float8 / 3600
        WHERE type = 'sleep' AND value->>'value' IN ('1', '3', '4', '5')
        UNION ALL
        SELECT extract(epoch FROM (item->>'endTime')::timestamptz - (item->>'startTime')::timestamptz)::float8 / 3600
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(value->'stages') = 'array' THEN value->'stages' ELSE '[]' END) item
        WHERE type = 'sleep' AND item->>'stage' IN ('2', '4', '5', '6')
      ) sample
      WHERE sample.amount > 0 AND day BETWEEN ${from} AND ${to}
    ), sources AS (
      SELECT day, type, source, count(*) AS samples, sum(amount) AS total, avg(amount) AS average, min(amount) AS min, max(amount) AS max
      FROM samples GROUP BY day, type, source
    )
    SELECT DISTINCT ON (day, type) day, type, min, max,
      CASE WHEN type IN (${Prisma.join(Object.keys(TOTALS))}) THEN total ELSE average END AS value
    FROM sources
    ORDER BY day, type, CASE WHEN type IN (${Prisma.join(Object.keys(TOTALS))}) THEN total ELSE samples END DESC, source` : [];

  const days = Math.round((end.getTime() - start.getTime()) / 86400000);
  const limit = type ? 92 : 14;
  const granularity = days <= limit ? 'day' : days <= limit * 7 ? 'week' : 'month';
  const bucketOf = (day: string) => granularity === 'day' ? day : granularity === 'week' ? weekOf(day) : day.slice(0, 7);

  const grouped = new Map<string, Map<HealthRecordType, DailyValue[]>>();
  for (const item of daily) {
    const key = bucketOf(item.day);
    const bucket = grouped.get(key) ?? new Map<HealthRecordType, DailyValue[]>();
    grouped.set(key, bucket);
    bucket.set(item.type, [...bucket.get(item.type) ?? [], item]);
  }
  const summary = [...grouped].map(([date, types]) => {
    const bucket: Bucket = { date };
    if (granularity !== 'day') bucket.daysWithData = new Set([...types.values()].flat().map(item => item.day)).size;
    for (const [key, values] of types) {
      // HealthKit stores percentages as fractions, Health Connect as whole numbers.
      const scale = UNITS[key] === '%' && values[0].value <= 1 ? 100 : 1;
      const average = round(values.reduce((sum, item) => sum + item.value, 0) / values.length * scale);
      bucket[key] = key === 'heart_rate'
        ? { avg: average, min: round(Math.min(...values.map(item => item.min))), max: round(Math.max(...values.map(item => item.max))) }
        : average;
    }
    return bucket;
  });
  const present = new Set(daily.map(item => item.type));
  return {
    granularity, summary, daysWithData: new Set(daily.map(item => item.day)).size,
    units: Object.fromEntries(Object.entries(UNITS).filter(([key]) => present.has(key as HealthRecordType))),
    note: granularity === 'day' ? 'One entry per day; today is still incomplete.' : `Average per day with data in each ${granularity}.`,
  };
}
