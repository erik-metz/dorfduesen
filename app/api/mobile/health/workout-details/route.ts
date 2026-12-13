import { NextResponse, connection } from 'next/server';
import { getCurrentUser } from '@/lib/auth/session';
import { db } from '@/lib/db';
import { isHealthProvider } from '@/lib/mobile/health';
import { healthSportType, sportFamily } from '@/lib/health/workout-analysis';

const headers = { 'Cache-Control': 'private, no-store, max-age=0' };
const ROUTE_FAMILIES = ['RUN', 'WALK', 'RIDE'];

/**
 * Workouts of the last year that still lack pulse samples or a GPS track, so the app
 * reads only those windows from the device instead of a whole year of samples.
 */
export async function GET(request: Request) {
  await connection();
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401, headers });
  const provider = new URL(request.url).searchParams.get('provider');
  if (!isHealthProvider(provider)) return NextResponse.json({ error: 'Provider ungültig.' }, { status: 400, headers });
  const link = await db.mobileHealthConnection.findUnique({ where: { userId_provider: { userId: user.id, provider } }, select: { consentedTypes: true, revokedAt: true, consentedAt: true } });
  if (!link || link.revokedAt || !link.consentedAt) return NextResponse.json({ workouts: [] }, { headers });
  const wantsPulse = link.consentedTypes.includes('heart_rate');
  const wantsRoute = link.consentedTypes.includes('workout_route');

  const workouts = await db.mobileHealthRecord.findMany({
    where: { userId: user.id, provider, recordType: 'workout', startAt: { gte: new Date(Date.now() - 366 * 86400000) } },
    select: { recordId: true, startAt: true, endAt: true, value: true, workoutDetail: { select: { heartRateSamples: true, durationSeconds: true, polyline: true } } },
    orderBy: { startAt: 'desc' }, take: 1000,
  });
  const routes = wantsRoute ? new Set((await db.mobileHealthRecord.findMany({
    where: { userId: user.id, provider, recordType: 'workout_route', recordId: { in: workouts.map(workout => `${workout.recordId}:route`) } },
    select: { recordId: true },
  })).map(route => route.recordId)) : new Set<string>();

  const result = workouts.flatMap(workout => {
    if (!workout.endAt || (workout.workoutDetail && workout.workoutDetail.durationSeconds < 60)) return [];
    const value = workout.value && typeof workout.value === 'object' && !Array.isArray(workout.value) ? workout.value as Record<string, unknown> : {};
    const heartRate = wantsPulse && (!workout.workoutDetail || workout.workoutDetail.heartRateSamples === 0);
    const route = wantsRoute && !routes.has(`${workout.recordId}:route`) && value.indoor !== true
      && ROUTE_FAMILIES.includes(sportFamily(healthSportType({ provider, value: workout.value })));
    return heartRate || route ? [{ recordId: workout.recordId, startAt: workout.startAt.toISOString(), endAt: workout.endAt.toISOString(), heartRate, route }] : [];
  });
  return NextResponse.json({ workouts: result.slice(0, 300) }, { headers });
}
