import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth/session';
import { db } from '@/lib/db';
import { cacheTags, invalidateCacheTags } from '@/lib/cache-tags';
import { storedTitle } from '@/lib/mobile/health-activities';
import { generatedWorkoutName } from '@/lib/health/workout-analysis';

/**
 * The athlete's own title for an activity. Unlike a Strava title it belongs to Dorfdüsen,
 * so the coach may read it. An empty name restores the original title.
 */
export async function PATCH(request: Request, { params }: { params: Promise<{ stravaId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Nicht angemeldet' }, { status: 401 });
  const { stravaId } = await params;
  const body = await request.json().catch(() => null) as { name?: unknown } | null;
  const raw = body?.name;
  if (typeof raw !== 'string') return NextResponse.json({ error: 'Bitte einen Titel angeben.' }, { status: 400 });
  const name = raw.replace(/\s+/g, ' ').trim();
  if (name.length > 120) return NextResponse.json({ error: 'Der Titel darf höchstens 120 Zeichen lang sein.' }, { status: 400 });
  const activity = await db.activity.findFirst({
    where: { stravaId, userId: user.id },
    select: { id: true, name: true, customName: true, stravaValues: true, healthRecordId: true, sportType: true, startDate: true, distance: true },
  });
  if (!activity) return NextResponse.json({ error: 'Aktivität nicht gefunden.' }, { status: 404 });

  const isHealthRow = stravaId.startsWith('health:');
  let data;
  if (name) {
    // Keep Strava's title so it can come back; Health rows rebuild theirs.
    const stored = activity.stravaValues && typeof activity.stravaValues === 'object' && !Array.isArray(activity.stravaValues) ? activity.stravaValues : {};
    const original = activity.customName ? storedTitle(activity.stravaValues) : activity.name;
    data = { name, customName: name, ...(isHealthRow ? {} : { stravaValues: { ...stored, title: original ?? activity.name } }) };
  } else {
    let original = storedTitle(activity.stravaValues) ?? activity.name;
    if (isHealthRow && activity.healthRecordId) {
      const record = await db.mobileHealthRecord.findUnique({ where: { id: activity.healthRecordId }, select: { value: true } });
      const value = record?.value && typeof record.value === 'object' && !Array.isArray(record.value) ? record.value as Record<string, unknown> : {};
      original = typeof value.title === 'string' && value.title.trim() ? value.title.trim() : generatedWorkoutName(activity.sportType, activity.startDate, activity.distance || null);
    }
    data = { name: original, customName: null };
  }
  const updated = await db.activity.update({ where: { id: activity.id }, data, select: { name: true, customName: true } });
  invalidateCacheTags(cacheTags.userActivities(user.id), cacheTags.arena);
  const { revalidatePath } = await import('next/cache');
  revalidatePath('/dashboard');
  return NextResponse.json(updated);
}
