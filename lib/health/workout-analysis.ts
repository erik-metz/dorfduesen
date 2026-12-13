/**
 * Health-first workout analysis. Everything here is derived from Apple Health or
 * Health Connect records only, so its results may be shown to the coach model.
 */

export type HealthWorkoutRecord = {
  id: string;
  provider: string;
  recordId: string;
  recordType: string;
  startAt: Date;
  endAt: Date | null;
  value: unknown;
  sourceName: string | null;
  sourceId: string | null;
};

export type SportFamily = 'RUN' | 'RIDE' | 'WALK' | 'SWIM' | 'ROW' | 'STRENGTH' | 'YOGA' | 'OTHER';

export type WorkoutSeries = { step: number; hr: Array<number | null> | null; distance: Array<number | null> | null; altitude?: Array<number | null> | null };
export type WorkoutSplit = { km: number; distance: number; seconds: number; averageHeartrate: number | null };

export type WorkoutAnalysis = {
  sportType: string;
  startAt: Date;
  durationSeconds: number;
  distanceMeters: number | null;
  averageHeartrate: number | null;
  maxHeartrate: number | null;
  heartRateSamples: number;
  driftPercent: number | null;
  elevationGain: number | null;
  polyline: string | null;
  series: WorkoutSeries;
  splits: WorkoutSplit[];
};

const json = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

const finite = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

// Apple HKWorkoutActivityType and Health Connect ExerciseSessionRecord constants.
const APPLE_SPORTS: Record<number, string> = {
  37: 'Run', 13: 'Ride', 52: 'Walk', 24: 'Hike', 46: 'Swim', 35: 'Rowing', 50: 'WeightTraining',
  20: 'WeightTraining', 59: 'WeightTraining', 57: 'Yoga', 66: 'Pilates', 63: 'HighIntensityIntervalTraining',
  16: 'Elliptical', 44: 'StairStepper', 73: 'Workout', 29: 'Yoga', 62: 'Workout', 3000: 'Workout',
};
const HEALTH_CONNECT_SPORTS: Record<number, string> = {
  56: 'Run', 57: 'Run', 8: 'Ride', 9: 'Ride', 79: 'Walk', 37: 'Hike', 73: 'Swim', 74: 'Swim', 53: 'Rowing',
  54: 'Rowing', 70: 'WeightTraining', 81: 'WeightTraining', 13: 'WeightTraining', 83: 'Yoga', 48: 'Pilates',
  71: 'Yoga', 36: 'HighIntensityIntervalTraining', 10: 'HighIntensityIntervalTraining', 25: 'Elliptical',
  68: 'StairStepper', 69: 'StairStepper',
};

/** Strava-style sport type name for a Health workout, derived from the Health record only. */
export function healthSportType(record: Pick<HealthWorkoutRecord, 'provider' | 'value'>): string {
  const value = json(record.value);
  const raw = value.exerciseType ?? value.activityType;
  if (typeof raw === 'string') {
    const text = raw.toLowerCase();
    if (text.includes('run')) return 'Run';
    if (text.includes('cycl') || text.includes('bik')) return 'Ride';
    if (text.includes('hik')) return 'Hike';
    if (text.includes('walk')) return 'Walk';
    if (text.includes('swim')) return 'Swim';
    if (text.includes('row')) return 'Rowing';
    if (text.includes('strength') || text.includes('weight')) return 'WeightTraining';
    if (text.includes('yoga')) return 'Yoga';
    return 'Workout';
  }
  const numeric = finite(raw);
  if (numeric === null) return 'Workout';
  const table = record.provider === 'HEALTH_CONNECT' ? HEALTH_CONNECT_SPORTS : APPLE_SPORTS;
  return table[numeric] ?? 'Workout';
}

export function sportFamily(sportType: string): SportFamily {
  if (['Run', 'TrailRun', 'VirtualRun'].includes(sportType)) return 'RUN';
  if (['Ride', 'VirtualRide', 'EBikeRide', 'MountainBikeRide', 'GravelRide'].includes(sportType)) return 'RIDE';
  if (['Walk', 'Hike'].includes(sportType)) return 'WALK';
  if (['Swim', 'OpenWaterSwim'].includes(sportType)) return 'SWIM';
  if (['Rowing', 'VirtualRow'].includes(sportType)) return 'ROW';
  if (['WeightTraining', 'Crossfit', 'HighIntensityIntervalTraining'].includes(sportType)) return 'STRENGTH';
  if (['Yoga', 'Pilates'].includes(sportType)) return 'YOGA';
  return 'OTHER';
}

export function healthWorkoutDuration(record: Pick<HealthWorkoutRecord, 'startAt' | 'endAt' | 'value'>): number | null {
  const value = json(record.value);
  const duration = finite(value.duration) ?? finite(json(value.duration).quantity);
  if (duration !== null && duration > 0) return duration;
  if (record.endAt && record.endAt > record.startAt) return (record.endAt.getTime() - record.startAt.getTime()) / 1000;
  return null;
}

export function workoutWindow(record: Pick<HealthWorkoutRecord, 'startAt' | 'endAt' | 'value'>) {
  const start = record.startAt.getTime();
  const end = record.endAt && record.endAt > record.startAt ? record.endAt.getTime() : start + (healthWorkoutDuration(record) ?? 0) * 1000;
  return { start, end };
}

/** Distance of a Health value in meters (Apple quantity with unit, Health Connect Length object). */
export function distanceMeters(value: unknown): number | null {
  const object = json(value);
  const nested = object.totalDistance ?? object.distance;
  const meters = finite(json(nested).inMeters);
  if (meters !== null) return meters;
  const container = nested !== undefined && typeof nested === 'object' ? json(nested) : object;
  const quantity = finite(container.quantity) ?? finite(object.value);
  if (quantity === null) return null;
  const unit = String(container.unit ?? object.unit ?? '').toLowerCase();
  if (unit.includes('km') || unit.includes('kilometer')) return quantity * 1000;
  if (unit === 'mi' || unit.includes('mile')) return quantity * 1609.344;
  if (unit === 'ft' || unit.includes('foot')) return quantity * 0.3048;
  if (!unit || unit === 'm' || unit.includes('meter')) return quantity;
  return null;
}

/** Individual heart-rate readings of a sample record (Apple: one quantity, Health Connect: a samples array). */
export function heartRatePoints(record: Pick<HealthWorkoutRecord, 'startAt' | 'value'>): Array<{ time: number; bpm: number }> {
  const value = json(record.value);
  const quantity = finite(value.quantity);
  if (quantity !== null) return quantity >= 35 && quantity <= 230 ? [{ time: record.startAt.getTime(), bpm: quantity }] : [];
  if (!Array.isArray(value.samples)) return [];
  return value.samples.flatMap(raw => {
    const sample = json(raw);
    const bpm = finite(sample.beatsPerMinute);
    const time = typeof sample.time === 'string' ? new Date(sample.time).getTime() : record.startAt.getTime();
    return bpm !== null && Number.isFinite(time) && bpm >= 35 && bpm <= 230 ? [{ time, bpm }] : [];
  });
}

const DISTANCE_TYPES: Record<SportFamily, string[]> = {
  RUN: ['distance', 'walking_running_distance'], WALK: ['distance', 'walking_running_distance'],
  RIDE: ['distance', 'cycling_distance'], SWIM: ['distance', 'swimming_distance'],
  ROW: [], STRENGTH: [], YOGA: [], OTHER: [],
};
export const WORKOUT_SAMPLE_TYPES = ['heart_rate', 'distance', 'walking_running_distance', 'cycling_distance', 'swimming_distance', 'workout_route'];

export function decodeRoutePolyline(encoded: string): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    points.push([lat / 1e5, lng / 1e5]);
  }
  return points;
}

function haversine(a: [number, number], b: [number, number]) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type HealthRoute = { points: Array<[number, number]>; times: number[]; altitudes: Array<number | null> | null; start: number; polyline: string };

/** The GPS track a workout_route record carries (times in ms since epoch). */
export function healthRoute(record: Pick<HealthWorkoutRecord, 'value' | 'startAt'>): HealthRoute | null {
  const value = json(record.value);
  if (typeof value.polyline !== 'string' || !Array.isArray(value.times)) return null;
  const points = decodeRoutePolyline(value.polyline);
  const offsets = value.times.map(item => finite(item));
  if (points.length < 2 || offsets.length !== points.length || offsets.some(item => item === null)) return null;
  const start = typeof value.startTime === 'string' && Number.isFinite(Date.parse(value.startTime)) ? Date.parse(value.startTime) : record.startAt.getTime();
  const altitudes = Array.isArray(value.altitudes) && value.altitudes.length === points.length ? value.altitudes.map(item => finite(item)) : null;
  return { points, times: (offsets as number[]).map(offset => start + offset * 1000), altitudes, start, polyline: value.polyline };
}

/** Climb from altitude readings with a 3 m threshold against GPS noise. */
function climb(altitudes: number[]) {
  let gain = 0;
  let base = altitudes[0];
  for (const altitude of altitudes) {
    if (altitude - base >= 3) { gain += altitude - base; base = altitude; }
    else if (altitude < base) base = altitude;
  }
  return gain;
}

const sourceKey = (record: Pick<HealthWorkoutRecord, 'sourceId' | 'sourceName' | 'provider'>) => record.sourceId ?? record.sourceName ?? record.provider;
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const round1 = (value: number) => Math.round(value * 10) / 10;

/** Cumulative distance segments of the best single source inside the workout window. */
function distanceSegments(workout: HealthWorkoutRecord, samples: HealthWorkoutRecord[], family: SportFamily, start: number, end: number) {
  const types = DISTANCE_TYPES[family];
  const bySource = new Map<string, Array<{ from: number; to: number; meters: number }>>();
  for (const sample of samples) {
    if (sample.provider !== workout.provider || !types.includes(sample.recordType)) continue;
    const from = sample.startAt.getTime();
    const to = Math.max(from, sample.endAt?.getTime() ?? from);
    if (from < start - 60_000 || from > end + 60_000) continue;
    const overlap = Math.max(0, Math.min(end, to) - Math.max(start, from));
    // Daily totals (Health Connect) are not part of the workout.
    if (to > from && overlap / (to - from) < 0.5) continue;
    const meters = distanceMeters(sample.value);
    if (meters === null || meters <= 0) continue;
    const key = sourceKey(sample);
    const list = bySource.get(key) ?? [];
    list.push({ from: Math.max(from, start), to: Math.min(Math.max(to, from), end), meters });
    bySource.set(key, list);
  }
  let best: Array<{ from: number; to: number; meters: number }> = [];
  let bestTotal = 0;
  for (const list of bySource.values()) {
    const total = list.reduce((sum, item) => sum + item.meters, 0);
    if (total > bestTotal) { best = list; bestTotal = total; }
  }
  return { segments: best.sort((a, b) => a.from - b.from), total: bestTotal };
}

function cumulativeAt(segments: Array<{ from: number; to: number; meters: number }>, time: number) {
  let total = 0;
  for (const segment of segments) {
    if (segment.from >= time) break;
    if (segment.to <= time || segment.to <= segment.from) total += segment.meters;
    else total += segment.meters * (time - segment.from) / (segment.to - segment.from);
  }
  return total;
}

/**
 * Analyze one Health workout from its heart-rate and distance samples.
 * The series keeps one point per step (15 s or more for long sessions) so a whole
 * session stays small enough to store and to hand to the coach on request.
 */
export function analyzeWorkout(workout: HealthWorkoutRecord, samples: HealthWorkoutRecord[]): WorkoutAnalysis | null {
  const duration = healthWorkoutDuration(workout);
  if (duration === null || duration < 60) return null;
  const { start, end } = workoutWindow(workout);
  if (end <= start) return null;
  const sportType = healthSportType(workout);
  const family = sportFamily(sportType);

  // Heart rate: prefer readings from the device that recorded the workout.
  const heartRecords = samples.filter(sample => sample.provider === workout.provider && sample.recordType === 'heart_rate');
  const sameSource = heartRecords.filter(sample => !workout.sourceId || !sample.sourceId || sample.sourceId === workout.sourceId);
  const points = (sameSource.length ? sameSource : heartRecords).flatMap(heartRatePoints)
    .filter(point => point.time >= start && point.time <= end).sort((a, b) => a.time - b.time);
  const directDistance = distanceMeters({ totalDistance: json(workout.value).totalDistance });
  const routeRecord = samples.find(sample => sample.recordType === 'workout_route' && sample.provider === workout.provider && json(sample.value).workoutRecordId === workout.recordId);
  const route = routeRecord ? healthRoute(routeRecord) : null;
  const sampled = distanceSegments(workout, samples, family, start, end);
  // Without distance samples (e.g. a phone-recorded Health Connect session) the GPS track measures the distance.
  const routeSegments = route && !sampled.segments.length ? route.points.slice(1).map((point, index) => ({
    from: route.times[index], to: route.times[index + 1], meters: haversine(route.points[index], point),
  })).filter(segment => segment.to >= segment.from && segment.meters < 1000) : [];
  const segments = sampled.segments.length ? sampled.segments : routeSegments;
  const total = sampled.segments.length ? sampled.total : routeSegments.reduce((sum, segment) => sum + segment.meters, 0);
  const distance = directDistance !== null && directDistance > 0 ? directDistance : total > 0 ? total : null;
  // Scale the sample-based curve to the workout total the device reports.
  const scale = total > 0 && distance ? distance / total : 1;

  const span = (end - start) / 1000;
  const step = Math.max(15, Math.ceil(span / 1200 / 15) * 15);
  const buckets = Math.max(1, Math.ceil(span / step));
  const hrSums = new Array<number>(buckets).fill(0);
  const hrCounts = new Array<number>(buckets).fill(0);
  for (const point of points) {
    const index = Math.min(buckets - 1, Math.floor((point.time - start) / 1000 / step));
    hrSums[index] += point.bpm;
    hrCounts[index]++;
  }
  const hr = points.length ? hrSums.map((sum, index) => hrCounts[index] ? Math.round(sum / hrCounts[index]) : null) : null;
  const distanceSeries = segments.length
    ? Array.from({ length: buckets }, (_, index) => Math.round(cumulativeAt(segments, Math.min(end, start + (index + 1) * step * 1000)) * scale))
    : null;
  let altitudeSeries: Array<number | null> | null = null;
  let routeClimb: number | null = null;
  if (route?.altitudes) {
    const sums = new Array<number>(buckets).fill(0);
    const counts = new Array<number>(buckets).fill(0);
    const readings: number[] = [];
    route.altitudes.forEach((altitude, index) => {
      if (altitude === null) return;
      readings.push(altitude);
      const bucket = Math.min(buckets - 1, Math.max(0, Math.floor((route.times[index] - start) / 1000 / step)));
      sums[bucket] += altitude;
      counts[bucket]++;
    });
    if (readings.length >= 2) {
      altitudeSeries = sums.map((sum, index) => counts[index] ? round1(sum / counts[index]) : null);
      routeClimb = climb(readings);
    }
  }
  const directElevation = finite(json(workout.value).totalElevationGain);

  const splits: WorkoutSplit[] = [];
  if (distanceSeries && distance && ['RUN', 'WALK', 'RIDE'].includes(family)) {
    let previousTime = 0;
    let previousDistance = 0;
    let km = 1;
    let fromIndex = 0;
    for (let index = 0; index < buckets; index++) {
      const current = distanceSeries[index] ?? previousDistance;
      while (current >= km * 1000) {
        const before = index === 0 ? 0 : distanceSeries[index - 1] ?? 0;
        const fraction = current > before ? (km * 1000 - before) / (current - before) : 1;
        const time = (index + fraction) * step;
        const heart = hr ? mean(hr.slice(fromIndex, index + 1).filter((value): value is number => value !== null)) : null;
        splits.push({ km, distance: 1000, seconds: Math.round(time - previousTime), averageHeartrate: heart === null ? null : Math.round(heart) });
        previousTime = time;
        previousDistance = km * 1000;
        fromIndex = index + 1;
        km++;
      }
    }
    const rest = (distanceSeries[buckets - 1] ?? 0) - previousDistance;
    if (rest >= 100) {
      const heart = hr ? mean(hr.slice(fromIndex).filter((value): value is number => value !== null)) : null;
      splits.push({ km, distance: Math.round(rest), seconds: Math.round(span - previousTime), averageHeartrate: heart === null ? null : Math.round(heart) });
    }
  }

  // Drift after a 10 % warm-up: Pa:HR decoupling with distance, otherwise the rise in heart rate.
  let driftPercent: number | null = null;
  if (hr && span >= 20 * 60 && family !== 'STRENGTH' && family !== 'YOGA') {
    const first = Math.floor(buckets * 0.1);
    const middle = Math.floor((first + buckets) / 2);
    const half = (from: number, to: number) => mean(hr.slice(from, to).filter((value): value is number => value !== null));
    const hr1 = half(first, middle);
    const hr2 = half(middle, buckets);
    const covered = hr.filter(value => value !== null).length / buckets;
    if (hr1 && hr2 && covered >= 0.6) {
      if (distanceSeries && distance && ['RUN', 'WALK', 'RIDE', 'SWIM'].includes(family)) {
        const at = (index: number) => index <= 0 ? 0 : distanceSeries[index - 1] ?? 0;
        const speed1 = (at(middle) - at(first)) / ((middle - first) * step);
        const speed2 = (at(buckets) - at(middle)) / ((buckets - middle) * step);
        if (speed1 > 0 && speed2 > 0) driftPercent = round1(((speed1 / hr1) - (speed2 / hr2)) / (speed1 / hr1) * 100);
      } else {
        driftPercent = round1((hr2 - hr1) / hr1 * 100);
      }
    }
  }

  const bpms = points.map(point => point.bpm);
  const average = mean(bpms);
  return {
    sportType,
    startAt: workout.startAt,
    durationSeconds: Math.round(duration),
    distanceMeters: distance === null ? null : Math.round(distance),
    averageHeartrate: average === null ? null : round1(average),
    maxHeartrate: bpms.length ? Math.round(Math.max(...bpms)) : null,
    heartRateSamples: bpms.length,
    driftPercent,
    elevationGain: directElevation !== null && directElevation >= 0 ? round1(directElevation) : routeClimb === null ? null : round1(routeClimb),
    polyline: route?.polyline ?? null,
    series: { step, hr, distance: distanceSeries, altitude: altitudeSeries },
    splits,
  };
}

/** Seconds spent in each heart-rate zone, from the stored series. Zone 0 is below zone 1 (easy movement, breaks). */
export function timeInZones(series: WorkoutSeries, zones: Array<{ zone: number; minHr: number; maxHr: number }>) {
  const result = [{ zone: 0, minHr: 0, maxHr: zones[0]?.minHr ?? 0, seconds: 0 }, ...zones.map(zone => ({ zone: zone.zone, minHr: zone.minHr, maxHr: zone.maxHr, seconds: 0 }))];
  if (!series.hr || !zones.length) return result;
  for (const value of series.hr) {
    if (value === null) continue;
    let target = result[0];
    for (const zone of result.slice(1)) if (value >= zone.minHr) target = zone;
    target.seconds += series.step;
  }
  return result;
}

/** Downsample the series to about one point per minute for the coach. */
export function minuteSeries(series: WorkoutSeries, maxPoints = 180) {
  const perMinute = Math.max(1, Math.round(60 / series.step));
  const length = Math.max(series.hr?.length ?? 0, series.distance?.length ?? 0);
  const group = Math.max(perMinute, Math.ceil(length / maxPoints));
  const points: Array<{ minute: number; hr: number | null; hrMin: number | null; hrMax: number | null; distanceMeters: number | null; altitudeMeters?: number | null }> = [];
  for (let index = 0; index < length; index += group) {
    const values = (series.hr?.slice(index, index + group) ?? []).filter((value): value is number => value !== null);
    const lastDistance = series.distance?.[Math.min(length, index + group) - 1] ?? null;
    points.push({
      minute: Math.round((index + group) * series.step / 60 * 10) / 10,
      hr: values.length ? Math.round(mean(values)!) : null,
      hrMin: values.length ? Math.min(...values) : null,
      hrMax: values.length ? Math.max(...values) : null,
      distanceMeters: lastDistance,
      ...(series.altitude ? { altitudeMeters: series.altitude.slice(index, index + group).filter((value): value is number => value !== null).at(-1) ?? null } : {}),
    });
  }
  return points;
}

const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const SPORT_NAMES: Record<string, string> = {
  Run: 'Lauf', Ride: 'Radfahrt', Walk: 'Spaziergang', Hike: 'Wanderung', Swim: 'Schwimmen', Rowing: 'Rudern',
  WeightTraining: 'Krafttraining', Yoga: 'Yoga', Pilates: 'Pilates', HighIntensityIntervalTraining: 'HIIT',
  Elliptical: 'Crosstrainer', StairStepper: 'Stepper', Workout: 'Training',
};

/** A friendly name built from Health values only, used when the athlete has not named the session. */
export function generatedWorkoutName(sportType: string, startAt: Date, distanceMeters: number | null, timeZone = 'Europe/Berlin') {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('de-DE', { timeZone, weekday: 'long', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(startAt).map(part => [part.type, part.value]));
  const hour = Number(parts.hour);
  const daytime = hour < 11 ? 'Morgen' : hour < 14 ? 'Mittag' : hour < 17 ? 'Nachmittag' : 'Abend';
  const weekday = parts.weekday ?? WEEKDAYS[startAt.getUTCDay()];
  const sport = SPORT_NAMES[sportType] ?? 'Training';
  const km = distanceMeters && distanceMeters >= 500 ? `, ${(distanceMeters / 1000).toFixed(1).replace('.', ',')} km` : '';
  if (sportType === 'Run' && weekday === 'Sonntag') return `Sonntagsrunde${km}`;
  return `${sport} am ${weekday}${daytime === 'Abend' ? 'abend' : daytime === 'Morgen' ? 'morgen' : daytime === 'Mittag' ? 'mittag' : 'nachmittag'}${km}`;
}
