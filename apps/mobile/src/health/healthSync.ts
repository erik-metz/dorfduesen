import AsyncStorage from '@react-native-async-storage/async-storage';
import { DeviceEventEmitter, Platform } from 'react-native';
import { encodeRoute, type RoutePoint } from './route';
export const HEALTH_SYNC_COMPLETED = 'dorfduesen:health-sync-completed';
export const HEALTH_CONNECTION_CHANGED = 'dorfduesen:health-connection-changed';

export const deviceHealthProvider = Platform.OS === 'ios' ? 'APPLE_HEALTH' : Platform.OS === 'android' ? 'HEALTH_CONNECT' : null;

export function healthCursorKey(userId: string) {
  return `dorfduesen:health-sync:v1:${userId}:${deviceHealthProvider}`;
}

export async function connectDeviceHealth(
  apiFetch: Parameters<typeof importHealthData>[0],
  userId: string,
  signal?: AbortSignal,
) {
  const { provider, supportedTypes } = await readDeviceHealthData(DEFAULT_HEALTH_TYPES, undefined, true, signal, true);
  checkAborted(signal);
  await saveHealthConsent(apiFetch, provider, supportedTypes, userId);

  checkAborted(signal);
  await AsyncStorage.setItem(healthCursorKey(userId), 'pending');
  DeviceEventEmitter.emit(HEALTH_CONNECTION_CHANGED, userId);
}

export async function withHealthTimeout<T>(
  controller: AbortController,
  milliseconds: number,
  operation: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Die Health-Verbindung hat zu lange gedauert. Bitte versuche es erneut.'));
          controller.abort();
        }, milliseconds);
      }),
      operation(),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export type HealthRecordType =
  | 'workout' | 'step_count' | 'distance' | 'walking_running_distance' | 'cycling_distance' | 'swimming_distance' | 'floors_climbed'
  | 'active_energy' | 'basal_energy' | 'total_energy' | 'exercise_time' | 'stand_time' | 'heart_rate' | 'resting_heart_rate'
  | 'walking_heart_rate_average' | 'heart_rate_variability' | 'oxygen_saturation' | 'respiratory_rate' | 'body_temperature'
  | 'blood_pressure' | 'body_mass' | 'body_fat_percentage' | 'lean_body_mass' | 'height' | 'body_water_mass'
  | 'bone_mass' | 'vo2_max' | 'blood_glucose' | 'sleep' | 'mindful_session' | 'nutrition' | 'hydration' | 'menstrual_flow'
  | 'workout_route';

export type HealthImportRecord = {
  recordId: string;
  recordType: HealthRecordType;
  startAt: string;
  endAt?: string | null;
  recordedAt?: string | null;
  value: Record<string, unknown>;
  sourceName?: string | null;
  sourceId?: string | null;
};

/** Initial sport and recovery scope; the OS presents and manages read permissions. */
export const DEFAULT_HEALTH_TYPES: HealthRecordType[] = [
  'workout', 'step_count', 'distance', 'walking_running_distance', 'cycling_distance', 'swimming_distance',
  'active_energy', 'exercise_time', 'heart_rate', 'resting_heart_rate', 'walking_heart_rate_average',
  'heart_rate_variability', 'oxygen_saturation', 'respiratory_rate', 'body_mass', 'body_fat_percentage',
  'lean_body_mass', 'vo2_max', 'sleep', 'workout_route',
];

/** Samples that describe a workout itself; imported for the workout windows of a whole year once. */
export const WORKOUT_DETAIL_TYPES: HealthRecordType[] = ['heart_rate', 'distance', 'walking_running_distance', 'cycling_distance', 'swimming_distance', 'workout_route'];

const iosQuantityTypes: Array<[string, HealthRecordType]> = [
  ['HKQuantityTypeIdentifierStepCount', 'step_count'],
  ['HKQuantityTypeIdentifierDistanceWalkingRunning', 'walking_running_distance'],
  ['HKQuantityTypeIdentifierDistanceCycling', 'cycling_distance'],
  ['HKQuantityTypeIdentifierDistanceSwimming', 'swimming_distance'],
  ['HKQuantityTypeIdentifierActiveEnergyBurned', 'active_energy'],
  ['HKQuantityTypeIdentifierBasalEnergyBurned', 'basal_energy'],
  ['HKQuantityTypeIdentifierAppleExerciseTime', 'exercise_time'],
  ['HKQuantityTypeIdentifierFlightsClimbed', 'floors_climbed'],
  ['HKQuantityTypeIdentifierHeartRate', 'heart_rate'],
  ['HKQuantityTypeIdentifierRestingHeartRate', 'resting_heart_rate'],
  ['HKQuantityTypeIdentifierWalkingHeartRateAverage', 'walking_heart_rate_average'],
  ['HKQuantityTypeIdentifierHeartRateVariabilitySDNN', 'heart_rate_variability'],
  ['HKQuantityTypeIdentifierOxygenSaturation', 'oxygen_saturation'],
  ['HKQuantityTypeIdentifierRespiratoryRate', 'respiratory_rate'],
  ['HKQuantityTypeIdentifierBodyTemperature', 'body_temperature'],
  ['HKQuantityTypeIdentifierBloodPressureSystolic', 'blood_pressure'],
  ['HKQuantityTypeIdentifierBloodPressureDiastolic', 'blood_pressure'],
  ['HKQuantityTypeIdentifierBloodGlucose', 'blood_glucose'],
  ['HKQuantityTypeIdentifierBodyMass', 'body_mass'],
  ['HKQuantityTypeIdentifierBodyFatPercentage', 'body_fat_percentage'],
  ['HKQuantityTypeIdentifierLeanBodyMass', 'lean_body_mass'],
  ['HKQuantityTypeIdentifierHeight', 'height'],
  ['HKQuantityTypeIdentifierVO2Max', 'vo2_max'],
  ['HKQuantityTypeIdentifierDietaryEnergyConsumed', 'nutrition'],
  ...['DietaryProtein','DietaryCarbohydrates','DietaryFatTotal','DietaryFatSaturated','DietaryFatMonounsaturated','DietaryFatPolyunsaturated','DietaryFiber','DietaryWater','DietaryCaffeine','DietarySodium','DietarySugar','DietaryCholesterol','DietaryCalcium','DietaryIron','DietaryMagnesium','DietaryPotassium','DietaryVitaminA','DietaryVitaminB6','DietaryVitaminB12','DietaryVitaminC','DietaryVitaminD','DietaryVitaminE','DietaryVitaminK'].map((name) => [`HKQuantityTypeIdentifier${name}`, 'nutrition'] as [string, HealthRecordType]),
];
const iosCategoryTypes: Array<[string, HealthRecordType]> = [
  ['HKCategoryTypeIdentifierAppleStandHour', 'stand_time'],
  ['HKCategoryTypeIdentifierSleepAnalysis', 'sleep'],
  ['HKCategoryTypeIdentifierMindfulSession', 'mindful_session'],
  ['HKCategoryTypeIdentifierMenstrualFlow', 'menstrual_flow'],
];

const androidTypes: Array<[string, HealthRecordType]> = [
  ['ExerciseSession', 'workout'], ['Steps', 'step_count'], ['Distance', 'distance'],
  ['FloorsClimbed', 'floors_climbed'],
  ['ActiveCaloriesBurned', 'active_energy'], ['BasalMetabolicRate', 'basal_energy'], ['HeartRate', 'heart_rate'],
  ['RestingHeartRate', 'resting_heart_rate'], ['HeartRateVariabilityRmssd', 'heart_rate_variability'],
  ['OxygenSaturation', 'oxygen_saturation'], ['RespiratoryRate', 'respiratory_rate'],
  ['BodyTemperature', 'body_temperature'], ['BloodPressure', 'blood_pressure'], ['BloodGlucose', 'blood_glucose'],
  ['Weight', 'body_mass'], ['BodyFat', 'body_fat_percentage'], ['LeanBodyMass', 'lean_body_mass'], ['Height', 'height'],
  ['BodyWaterMass', 'body_water_mass'], ['BoneMass', 'bone_mass'], ['Hydration', 'hydration'],
  ['TotalCaloriesBurned', 'total_energy'], ['Vo2Max', 'vo2_max'], ['SleepSession', 'sleep'], ['Nutrition', 'nutrition'],
  ['MindfulnessSession', 'mindful_session'], ['MenstruationFlow', 'menstrual_flow'],
];

export class HealthReadPermissionError extends Error {}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('Health-Synchronisierung abgebrochen.');
}

function idOf(value: unknown, fallback: string) {
  return typeof value === 'string' && value ? value : fallback;
}

function routeRecord(workoutRecordId: string, startAt: string, endAt: string | null, points: RoutePoint[], sourceName: string | null, sourceId: string | null): HealthImportRecord | null {
  const route = encodeRoute(points);
  if (!route) return null;
  return { recordId: `${workoutRecordId}:route`, recordType: 'workout_route', startAt, endAt, value: { workoutRecordId, ...route }, sourceName, sourceId };
}

function metersOf(quantity: unknown): number | null {
  if (!quantity || typeof quantity !== 'object') return null;
  const { unit, quantity: amount } = quantity as { unit?: unknown; quantity?: unknown };
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  const text = typeof unit === 'string' ? unit.toLowerCase() : 'm';
  if (text === 'cm') return amount / 100;
  if (text === 'ft') return amount * 0.3048;
  if (text === 'km') return amount * 1000;
  return amount;
}

type HealthKitModule = typeof import('@kingstinct/react-native-healthkit');
type WorkoutProxy = Awaited<ReturnType<HealthKitModule['queryWorkoutSamples']>>[number];

/** Course of a OpenRowApp workout: [seconds, metres, watts, strokes per minute]. The server accepts 20 KB per record. */
function rowingStrokes(value: unknown): number[][] {
  if (typeof value !== 'string' || value.length > 18_000) return [];
  try {
    const points: unknown = JSON.parse(value);
    return Array.isArray(points) ? points.filter((point): point is number[] => Array.isArray(point) && point.length === 4 && point.every(Number.isFinite)) : [];
  } catch {
    return [];
  }
}

async function healthKitWorkoutRecords(workout: WorkoutProxy, withRoute: boolean): Promise<HealthImportRecord[]> {
  const item = workout.toJSON();
  const metadata = (item.metadata ?? {}) as Record<string, unknown>;
  const elevation = metersOf(metadata.HKElevationAscended);
  const sourceName = item.sourceRevision?.source?.name ?? null;
  const sourceId = item.sourceRevision?.source?.bundleIdentifier ?? null;
  // Workouts from before the app was renamed carry the old key.
  const strokes = rowingStrokes(metadata['OpenRowApp strokes'] ?? metadata['RowApp strokes']);
  // Health may withhold the total of a rowing workout; OpenRowApp keeps the metres itself as well.
  const totalDistance = item.totalDistance ?? (strokes.length ? { quantity: strokes[strokes.length - 1][1], unit: 'm' } : undefined);
  const records: HealthImportRecord[] = [{
    recordId: item.uuid, recordType: 'workout', startAt: item.startDate.toISOString(), endAt: item.endDate.toISOString(),
    value: {
      activityType: item.workoutActivityType, duration: item.duration, totalEnergyBurned: item.totalEnergyBurned, totalDistance,
      ...(elevation !== null ? { totalElevationGain: Math.round(elevation * 10) / 10 } : {}),
      ...(typeof metadata.HKIndoorWorkout === 'boolean' ? { indoor: metadata.HKIndoorWorkout } : {}),
      ...(strokes.length ? { rowingStrokes: strokes } : {}),
    },
    sourceName, sourceId,
  }];
  if (withRoute) {
    try {
      const routes = await workout.getWorkoutRoutes();
      const points = routes.flatMap(route => route.locations.map(location => ({
        latitude: location.latitude, longitude: location.longitude, altitude: location.altitude,
        time: new Date(location.date).getTime(), accuracy: location.horizontalAccuracy,
      })));
      const route = routeRecord(item.uuid, item.startDate.toISOString(), item.endDate.toISOString(), points, sourceName, sourceId);
      if (route) records.push(route);
    } catch {
      // No route permission or no GPS for this workout.
    }
  }
  return records;
}

async function readHealthKit(types: HealthRecordType[], since: Date, requestPermissions: boolean, signal?: AbortSignal, authorizeOnly = false): Promise<{ records: HealthImportRecord[]; supportedTypes: HealthRecordType[] }> {
  const hk = await import('@kingstinct/react-native-healthkit');
  if (!await hk.isHealthDataAvailable()) throw new Error('Apple Health ist auf diesem Gerät nicht verfügbar.');
  const quantityTypes = iosQuantityTypes.filter(([, type]) => types.includes(type));
  const categoryTypes = iosCategoryTypes.filter(([, type]) => types.includes(type));
  const withRoute = types.includes('workout_route');
  const supportedTypes = [...new Set([...quantityTypes.map(([, type]) => type), ...categoryTypes.map(([, type]) => type), ...(types.includes('workout') ? ['workout' as const] : []), ...(withRoute ? ['workout_route' as const] : [])])];
  const requested = [...new Set([...quantityTypes.map(([id]) => id), ...categoryTypes.map(([id]) => id), ...(types.includes('workout') ? ['HKWorkoutTypeIdentifier'] : []), ...(withRoute ? ['HKWorkoutRouteTypeIdentifier'] : [])])];
  checkAborted(signal);
  if (requestPermissions && !await hk.requestAuthorization({ toRead: requested as never[] })) {
    throw new HealthReadPermissionError('Die Anfrage für Apple Health wurde nicht abgeschlossen.');
  }
  checkAborted(signal);
  if (authorizeOnly) return { records: [], supportedTypes };
  const records: HealthImportRecord[] = [];
  for (const [identifier, recordType] of quantityTypes) {
    checkAborted(signal);
    const samples = await hk.queryQuantitySamples(identifier as never, { limit: 0, ascending: false, filter: { date: { startDate: since } } });
    for (const sample of samples) records.push({
      recordId: sample.uuid,
      recordType,
      startAt: sample.startDate.toISOString(),
      endAt: sample.endDate.toISOString(),
      value: { quantity: sample.quantity, unit: sample.unit, identifier },
      sourceName: sample.sourceRevision?.source?.name ?? null,
      sourceId: sample.sourceRevision?.source?.bundleIdentifier ?? null,
    });
  }
  for (const [identifier, recordType] of categoryTypes) {
    checkAborted(signal);
    const samples = await hk.queryCategorySamples(identifier as never, { limit: 0, ascending: false, filter: { date: { startDate: since } } });
    for (const sample of samples) records.push({ recordId: sample.uuid, recordType, startAt: sample.startDate.toISOString(), endAt: sample.endDate.toISOString(), value: { value: sample.value, identifier }, sourceName: sample.sourceRevision?.source?.name ?? null, sourceId: sample.sourceRevision?.source?.bundleIdentifier ?? null });
  }
  if (types.includes('workout')) {
    checkAborted(signal);
    const workouts = await hk.queryWorkoutSamples({ limit: 0, ascending: false, filter: { date: { startDate: since } } });
    for (const workout of workouts) {
      checkAborted(signal);
      records.push(...await healthKitWorkoutRecords(workout, withRoute));
      workout.dispose();
    }
  }
  return { records, supportedTypes };
}

async function readHealthConnect(types: HealthRecordType[], since: Date, requestPermissions: boolean, signal?: AbortSignal, authorizeOnly = false): Promise<{ records: HealthImportRecord[]; supportedTypes: HealthRecordType[] }> {
  const hc = await import('react-native-health-connect');
  const available = await hc.initialize();
  if (!available) throw new Error('Health Connect ist auf diesem Gerät nicht verfügbar.');
  const mappings = androidTypes.filter(([, canonical]) => types.includes(canonical));
  const permissions = mappings.map(([recordType]) => ({ accessType: 'read' as const, recordType: recordType as never }));
  checkAborted(signal);
  const granted = requestPermissions ? await hc.requestPermission(permissions) : await hc.getGrantedPermissions();
  const grantedTypes = new Set(granted.filter((permission) => permission.accessType === 'read').map((permission) => permission.recordType));
  const grantedMappings = mappings.filter(([recordType]) => grantedTypes.has(recordType as never));
  if (!grantedMappings.length) throw new HealthReadPermissionError('Health Connect hat keinen der ausgewählten Datentypen freigegeben. Prüfe den Zugriff in den Health-Connect-Einstellungen.');
  const withRoute = types.includes('workout_route') && grantedMappings.some(([, type]) => type === 'workout');
  const supportedTypes = [...new Set([...grantedMappings.map(([, type]) => type), ...(withRoute ? ['workout_route' as const] : [])])];
  if (authorizeOnly) return { records: [], supportedTypes };
  // Health Connect limits historical reads to the most recent 30 days unless
  // the user separately grants history access.
  const earliestAllowed = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const querySince = since < earliestAllowed ? earliestAllowed : since;
  const endTime = new Date().toISOString();
  const records: HealthImportRecord[] = [];
  for (const [nativeType, recordType] of grantedMappings) {
    let pageToken: string | undefined;
    do {
      checkAborted(signal);
      const result = await hc.readRecords(nativeType as never, { timeRangeFilter: { operator: 'between', startTime: querySince.toISOString(), endTime }, pageSize: 500, ...(pageToken ? { pageToken } : {}) });
      for (const item of result.records as unknown as Array<Record<string, unknown>>) {
        const metadata = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as Record<string, unknown>;
        const startAt = typeof item.startTime === 'string' ? item.startTime : typeof item.time === 'string' ? item.time : null;
        if (!startAt) continue;
        const endAt = typeof item.endTime === 'string' ? item.endTime : null;
        const { metadata: _metadata, exerciseRoute: route, ...value } = item;
        const recordId = idOf(metadata.id, `${nativeType}:${startAt}:${JSON.stringify(value).slice(0, 80)}`);
        const routePoints = withRoute && route && typeof route === 'object' && Array.isArray((route as { route?: unknown }).route)
          ? ((route as { route: Array<Record<string, unknown>> }).route).map(location => ({
            latitude: Number(location.latitude), longitude: Number(location.longitude),
            altitude: typeof (location.altitude as { inMeters?: unknown } | undefined)?.inMeters === 'number' ? (location.altitude as { inMeters: number }).inMeters : null,
            time: typeof location.time === 'string' ? new Date(location.time).getTime() : NaN,
            accuracy: typeof (location.horizontalAccuracy as { inMeters?: unknown } | undefined)?.inMeters === 'number' ? (location.horizontalAccuracy as { inMeters: number }).inMeters : null,
          })) : [];
        const routeEntry = recordType === 'workout' && routePoints.length >= 2
          ? routeRecord(recordId, startAt, endAt, routePoints, typeof metadata.dataOrigin === 'string' ? metadata.dataOrigin : null, typeof metadata.dataOrigin === 'string' ? metadata.dataOrigin : null)
          : null;
        if (routeEntry) records.push(routeEntry);
        records.push({
          recordId,
          recordType,
          startAt,
          endAt,
          value: value as Record<string, unknown>,
          sourceName: typeof metadata.dataOrigin === 'string' ? metadata.dataOrigin : null,
          sourceId: typeof metadata.dataOrigin === 'string' ? metadata.dataOrigin : null,
          recordedAt: typeof metadata.lastModifiedTime === 'string' ? metadata.lastModifiedTime : null,
        });
      }
      pageToken = result.pageToken;
    } while (pageToken);
  }
  return { records, supportedTypes };
}

export async function readDeviceHealthData(types: HealthRecordType[], since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), requestPermissions = true, signal?: AbortSignal, authorizeOnly = false) {
  if (Platform.OS === 'ios') return { provider: 'APPLE_HEALTH' as const, ...await readHealthKit(types, since, requestPermissions, signal, authorizeOnly) };
  if (Platform.OS === 'android') return { provider: 'HEALTH_CONNECT' as const, ...await readHealthConnect(types, since, requestPermissions, signal, authorizeOnly) };
  throw new Error('Gesundheitsdaten werden nur in den nativen iOS- und Android-Apps unterstützt.');
}

async function saveHealthConsent(
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>,
  provider: NonNullable<typeof deviceHealthProvider>,
  types: HealthRecordType[],
  accountId?: string,
) {
  if (!types.length) throw new Error('Die ausgewählten Datentypen werden auf diesem Gerät nicht unterstützt.');
  const response = await apiFetch('/api/mobile/health/consent', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, accepted: true, types, accountId }),
  });
  if (!response.ok) throw new Error('Die Zustimmung konnte nicht gespeichert werden.');
}

export async function importHealthData(
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>,
  types: HealthRecordType[],
  options: { since?: Date; requestPermissions?: boolean; saveConsent?: boolean; signal?: AbortSignal; accountId?: string; completeEmpty?: boolean } = {},
) {
  const { provider, records, supportedTypes } = await readDeviceHealthData(types, options.since, options.requestPermissions ?? true, options.signal);
  checkAborted(options.signal);
  if (!supportedTypes.length) throw new Error('Die ausgewählten Datentypen werden auf diesem Gerät nicht unterstützt.');
  if (options.saveConsent !== false) await saveHealthConsent(apiFetch, provider, supportedTypes, options.accountId);
  if (!records.length && !options.completeEmpty) return { provider, saved: 0 };

  const saved = await uploadHealthRecords(apiFetch, provider, records, { accountId: options.accountId, signal: options.signal });
  return { provider, saved };
}

async function uploadHealthRecords(
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>,
  provider: NonNullable<typeof deviceHealthProvider>,
  records: HealthImportRecord[],
  options: { accountId?: string; signal?: AbortSignal },
) {
  let saved = 0;
  const batchSize = 400;
  for (let offset = 0; offset < Math.max(records.length, 1);) {
    checkAborted(options.signal);
    const batch: HealthImportRecord[] = [];
    let estimatedBytes = 256;
    while (offset < records.length && batch.length < batchSize) {
      const record = records[offset];
      const bytes = JSON.stringify(record).length * 3 + 1;
      if (batch.length && estimatedBytes + bytes > 1_400_000) break;
      batch.push(record);
      estimatedBytes += bytes;
      offset += 1;
    }
    const complete = offset >= records.length;
    if (!records.length) offset = 1;
    const response = await apiFetch('/api/mobile/health/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, records: batch, complete, accountId: options.accountId }),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({})) as { error?: string };
      throw new Error(payload.error ?? 'Die Gesundheitsdaten konnten nicht gespeichert werden.');
    }
    const payload = await response.json() as { saved?: number };
    saved += payload.saved ?? 0;
  }
  return saved;
}

const DISTANCE_QUANTITY: Partial<Record<HealthRecordType, string>> = {
  walking_running_distance: 'HKQuantityTypeIdentifierDistanceWalkingRunning',
  cycling_distance: 'HKQuantityTypeIdentifierDistanceCycling',
  swimming_distance: 'HKQuantityTypeIdentifierDistanceSwimming',
};

export type WorkoutDetailRequest = { recordId: string; startAt: string; endAt: string; heartRate: boolean; route: boolean };

/**
 * Heart rate, distance and GPS of the given workouts, read only inside each workout's
 * time window. Record ids are the OS sample ids, so samples the regular sync already
 * imported are updated in place, never duplicated.
 */
export async function importWorkoutDetails(
  apiFetch: (path: string, init?: RequestInit) => Promise<Response>,
  types: HealthRecordType[],
  workouts: WorkoutDetailRequest[],
  options: { signal?: AbortSignal; accountId?: string } = {},
) {
  if (!workouts.length) return { saved: 0 };
  const records: HealthImportRecord[] = [];
  let provider: NonNullable<typeof deviceHealthProvider>;
  const windowOf = (workout: WorkoutDetailRequest) => ({ start: new Date(Date.parse(workout.startAt) - 60_000), end: new Date(Date.parse(workout.endAt) + 60_000) });
  if (Platform.OS === 'ios') {
    provider = 'APPLE_HEALTH';
    const hk = await import('@kingstinct/react-native-healthkit');
    const allQuantityTypes: Array<[string, HealthRecordType]> = [
      ['HKQuantityTypeIdentifierHeartRate', 'heart_rate'],
      ...Object.entries(DISTANCE_QUANTITY).map(([type, identifier]) => [identifier!, type as HealthRecordType] as [string, HealthRecordType]),
    ];
    const quantityTypes = allQuantityTypes.filter(([, type]) => types.includes(type));
    for (const workout of workouts.filter(item => item.heartRate)) {
      checkAborted(options.signal);
      const { start, end } = windowOf(workout);
      for (const [identifier, recordType] of quantityTypes) {
        const samples = await hk.queryQuantitySamples(identifier as never, { limit: 0, ascending: true, filter: { date: { startDate: start, endDate: end } } });
        for (const sample of samples) records.push({
          recordId: sample.uuid, recordType, startAt: sample.startDate.toISOString(), endAt: sample.endDate.toISOString(),
          value: { quantity: sample.quantity, unit: sample.unit, identifier },
          sourceName: sample.sourceRevision?.source?.name ?? null, sourceId: sample.sourceRevision?.source?.bundleIdentifier ?? null,
        });
      }
    }
    const wantRoutes = workouts.filter(item => item.route);
    if (wantRoutes.length && types.includes('workout_route')) {
      const ids = new Set(wantRoutes.map(item => item.recordId));
      const from = new Date(Math.min(...wantRoutes.map(item => Date.parse(item.startAt))) - 60_000);
      const to = new Date(Math.max(...wantRoutes.map(item => Date.parse(item.endAt))) + 60_000);
      const proxies = await hk.queryWorkoutSamples({ limit: 0, ascending: false, filter: { date: { startDate: from, endDate: to } } });
      for (const proxy of proxies) {
        checkAborted(options.signal);
        if (ids.has(proxy.uuid)) records.push(...(await healthKitWorkoutRecords(proxy, true)).filter(record => record.recordType === 'workout_route'));
        proxy.dispose();
      }
    }
  } else if (Platform.OS === 'android') {
    provider = 'HEALTH_CONNECT';
    const hc = await import('react-native-health-connect');
    if (!await hc.initialize()) throw new Error('Health Connect ist auf diesem Gerät nicht verfügbar.');
    // Health Connect only allows the last 30 days without the separate history permission.
    const earliest = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const workout of workouts.filter(item => item.heartRate && Date.parse(item.startAt) >= earliest)) {
      checkAborted(options.signal);
      const { start, end } = windowOf(workout);
      for (const [nativeType, recordType] of [['HeartRate', 'heart_rate'], ['Distance', 'distance']] as const) {
        if (!types.includes(recordType)) continue;
        const result = await hc.readRecords(nativeType, { timeRangeFilter: { operator: 'between', startTime: start.toISOString(), endTime: end.toISOString() } });
        for (const item of result.records as unknown as Array<Record<string, unknown>>) {
          const metadata = (item.metadata && typeof item.metadata === 'object' ? item.metadata : {}) as Record<string, unknown>;
          const startAt = typeof item.startTime === 'string' ? item.startTime : null;
          if (!startAt) continue;
          const { metadata: _metadata, ...value } = item;
          records.push({
            recordId: idOf(metadata.id, `${nativeType}:${startAt}:${JSON.stringify(value).slice(0, 80)}`), recordType, startAt,
            endAt: typeof item.endTime === 'string' ? item.endTime : null, value,
            sourceName: typeof metadata.dataOrigin === 'string' ? metadata.dataOrigin : null,
            sourceId: typeof metadata.dataOrigin === 'string' ? metadata.dataOrigin : null,
            recordedAt: typeof metadata.lastModifiedTime === 'string' ? metadata.lastModifiedTime : null,
          });
        }
      }
    }
  } else {
    throw new Error('Gesundheitsdaten werden nur in den nativen iOS- und Android-Apps unterstützt.');
  }
  checkAborted(options.signal);
  if (!records.length) return { saved: 0 };
  return { saved: await uploadHealthRecords(apiFetch, provider, records, options) };
}
