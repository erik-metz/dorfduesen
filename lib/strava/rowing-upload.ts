import { db } from '@/lib/db';
import { inngest } from '@/lib/inngest/client';
import { canUpload } from './scope';
import { getValidStravaToken } from './tokens';
import { buildRowingTcx, isOpenRowAppSource, rowingDescription, strokePoints } from './rowing-tcx';
import { distanceMeters, generatedWorkoutName, healthSportType, healthWorkoutDuration, heartRatePoints, workoutWindow } from '@/lib/health/workout-analysis';

const MIN_SECONDS = 60;
/** The pulse can reach the phone after the workout itself; the next Health sync looks again. */
const HEART_WAIT_MS = 60 * 60_000;

/** Queue new OpenRowApp workouts for members who switched this on. Called after every completed Health sync. */
export async function queueRowingUploads(userId: string) {
  const account = await db.account.findUnique({ where: { userId }, select: { scope: true, rowingUploadSince: true } });
  if (!account?.rowingUploadSince || !canUpload(account.scope)) return 0;
  const workouts = (await db.mobileHealthRecord.findMany({
    where: { userId, provider: 'APPLE_HEALTH', recordType: 'workout', sourceId: { startsWith: 'app.openrowapp' }, startAt: { gte: account.rowingUploadSince } },
    select: { id: true, provider: true, recordId: true, startAt: true, endAt: true, value: true, sourceId: true },
    orderBy: { startAt: 'desc' }, take: 20,
  })).filter(workout => isOpenRowAppSource(workout.sourceId) && healthSportType(workout) === 'Rowing' && (healthWorkoutDuration(workout) ?? 0) >= MIN_SECONDS);
  if (!workouts.length) return 0;
  const [known, linked] = await Promise.all([
    db.stravaUpload.findMany({ where: { userId, recordId: { in: workouts.map(workout => workout.recordId) } }, select: { recordId: true } }),
    // Already on Strava some other way
    db.activity.findMany({ where: { userId, healthRecordId: { in: workouts.map(workout => workout.id) }, NOT: { stravaId: { startsWith: 'health:' } } }, select: { healthRecordId: true } }),
  ]);
  const done = new Set(known.map(item => item.recordId));
  const onStrava = new Set(linked.map(item => item.healthRecordId));
  let queued = 0;
  for (const workout of workouts) {
    if (done.has(workout.recordId) || onStrava.has(workout.id)) continue;
    const { start, end } = workoutWindow(workout);
    if (Date.now() - end < HEART_WAIT_MS && !await db.mobileHealthRecord.findFirst({
      where: { userId, provider: workout.provider, recordType: 'heart_rate', startAt: { gte: new Date(start), lte: new Date(end) } }, select: { id: true },
    })) continue;
    // The unique row is the claim: parallel syncs cannot queue the same workout twice.
    const claimed = await db.stravaUpload.createMany({ data: [{ userId, recordId: workout.recordId }], skipDuplicates: true });
    if (!claimed.count) continue;
    try {
      await inngest.send({ id: `strava-upload:${userId}:${workout.recordId}`, name: 'strava/upload.requested', data: { userId, recordId: workout.recordId } });
      queued++;
    } catch (error) {
      await db.stravaUpload.deleteMany({ where: { userId, recordId: workout.recordId, status: 'PENDING' } });
      throw error;
    }
  }
  return queued;
}

export type UploadState = { uploadId: string | null; activityId: string | null; error: string | null };

/** Strava reports a repeated file as an error that names the existing activity: then it is there already. */
export function readUpload(body: unknown): UploadState {
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const text = typeof data.error === 'string' && data.error ? data.error : null;
  const duplicate = text && /duplicate/i.test(text) ? text.match(/activities\/(\d+)/)?.[1] ?? null : null;
  const activityId = data.activity_id ? String(data.activity_id) : duplicate;
  return { uploadId: data.id_str ? String(data.id_str) : data.id ? String(data.id) : null, activityId, error: activityId ? null : text?.slice(0, 300) ?? null };
}

export class StravaUploadError extends Error {
  constructor(readonly status: number, readonly retryAfter: string | null) { super(`Strava-Upload: HTTP ${status}`); }
}

/** Send one workout. Returns null when the workout or the permission is gone. */
export async function sendRowingUpload(userId: string, recordId: string): Promise<UploadState | null> {
  const [account, workout] = await Promise.all([
    db.account.findUnique({ where: { userId }, select: { scope: true, rowingUploadSince: true } }),
    db.mobileHealthRecord.findUnique({ where: { userId_provider_recordId: { userId, provider: 'APPLE_HEALTH', recordId } } }),
  ]);
  if (!workout || !account?.rowingUploadSince || !canUpload(account.scope)) return null;
  const { start, end } = workoutWindow(workout);
  const samples = await db.mobileHealthRecord.findMany({
    where: { userId, provider: workout.provider, recordType: 'heart_rate', startAt: { gte: new Date(start), lte: new Date(end) } },
    select: { startAt: true, value: true, sourceId: true },
  });
  const value = (workout.value && typeof workout.value === 'object' && !Array.isArray(workout.value) ? workout.value : {}) as Record<string, unknown>;
  const strokes = strokePoints(value.rowingStrokes);
  const distance = distanceMeters({ totalDistance: value.totalDistance }) ?? strokes.at(-1)?.[1] ?? null;
  const energy = value.totalEnergyBurned as { quantity?: unknown } | undefined;
  const tcx = buildRowingTcx({
    start: workout.startAt,
    durationSeconds: (end - start) / 1000,
    distanceMeters: distance,
    calories: typeof energy?.quantity === 'number' ? energy.quantity : null,
    strokes,
    heart: samples.flatMap(heartRatePoints),
  });
  const activity = await db.activity.findUnique({ where: { healthRecordId: workout.id }, select: { customName: true } });
  const form = new FormData();
  form.set('sport_type', 'Rowing');
  form.set('trainer', '1');
  form.set('name', activity?.customName ?? generatedWorkoutName('Rowing', workout.startAt, distance));
  form.set('description', rowingDescription(strokes));
  form.set('data_type', 'tcx');
  form.set('external_id', `rowapp-${recordId}`);
  form.set('file', new Blob([tcx], { type: 'application/vnd.garmin.tcx+xml' }), `rowapp-${recordId}.tcx`);
  const response = await fetch('https://www.strava.com/api/v3/uploads', {
    method: 'POST', headers: { Authorization: `Bearer ${await getValidStravaToken(userId)}` }, body: form, signal: AbortSignal.timeout(20_000),
  });
  return readResponse(response);
}

export async function checkRowingUpload(userId: string, uploadId: string) {
  return readResponse(await fetch(`https://www.strava.com/api/v3/uploads/${encodeURIComponent(uploadId)}`, {
    headers: { Authorization: `Bearer ${await getValidStravaToken(userId)}` }, signal: AbortSignal.timeout(15_000),
  }));
}

async function readResponse(response: Response): Promise<UploadState> {
  const body: unknown = await response.json().catch(() => null);
  const state = readUpload(body);
  if (response.ok || state.activityId || (response.status === 400 && state.error)) return state;
  throw new StravaUploadError(response.status, response.headers.get('retry-after'));
}
