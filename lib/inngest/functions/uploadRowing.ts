import { NonRetriableError, RetryAfterError } from 'inngest';
import { inngest } from '../client';
import { db } from '@/lib/db';
import { checkRowingUpload, sendRowingUpload, StravaUploadError, type UploadState } from '@/lib/strava/rowing-upload';

const CHECKS = 8;

async function strava<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof StravaUploadError)) throw error;
    if (error.status === 429) {
      const seconds = Number(error.retryAfter);
      throw new RetryAfterError('Strava rate limit', new Date(Date.now() + (seconds > 0 ? seconds : 15 * 60) * 1000));
    }
    if (error.status >= 400 && error.status < 500) throw new NonRetriableError(error.message);
    throw error;
  }
}

/** Pass one OpenRowApp workout on to Strava, then import it from there so both become one activity. */
export const uploadRowingFunction = inngest.createFunction({
  id: 'strava-upload-rowing', triggers: [{ event: 'strava/upload.requested' }],
  concurrency: { limit: 1, key: 'event.data.userId' }, retries: 4,
  onFailure: async ({ event, error }) => {
    const { userId, recordId } = event.data.event.data as { userId: string; recordId: string };
    await db.stravaUpload.updateMany({ where: { userId, recordId, status: 'PENDING' }, data: { status: 'FAILED', error: error.message.slice(0, 300) } });
  },
}, async ({ event, step }) => {
  const { userId, recordId } = event.data as { userId: string; recordId: string };
  let state: UploadState | null = await step.run('upload', () => strava(() => sendRowingUpload(userId, recordId)));
  if (!state) {
    // Switched off or deleted in the meantime: free the workout again.
    await step.run('release', () => db.stravaUpload.deleteMany({ where: { userId, recordId, status: 'PENDING' } }));
    return { uploaded: false };
  }
  const uploadId = state.uploadId;
  for (let check = 0; check < CHECKS && uploadId && !state.activityId && !state.error; check++) {
    await step.sleep(`wait-${check}`, `${5 * (check + 1)}s`);
    state = await step.run(`check-${check}`, () => strava(() => checkRowingUpload(userId, uploadId)));
  }
  const { activityId } = state;
  const error = activityId ? null : state.error ?? 'Strava hat den Upload nicht bestätigt.';
  await step.run('save', () => db.stravaUpload.updateMany({
    where: { userId, recordId }, data: { status: activityId ? 'DONE' : 'FAILED', activityId, error },
  }));
  if (activityId) await step.sendEvent('import', { name: 'strava/sync.requested', data: { userId } });
  return { uploaded: Boolean(activityId), error };
});
