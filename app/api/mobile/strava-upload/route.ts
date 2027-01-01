import { NextResponse, connection } from 'next/server';
import { db } from '@/lib/db';
import { getCurrentUser } from '@/lib/auth/session';
import { canUpload } from '@/lib/strava/scope';

const headers = { 'Cache-Control': 'private, no-store' };

/** Whether OpenRowApp workouts are passed on to Strava, and how the last one went. */
export async function GET() {
  await connection();
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401, headers });
  const [account, last] = await Promise.all([
    db.account.findUnique({ where: { userId: user.id }, select: { scope: true, rowingUploadSince: true } }),
    db.stravaUpload.findFirst({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, select: { status: true, error: true, updatedAt: true } }),
  ]);
  return NextResponse.json({ enabled: Boolean(account?.rowingUploadSince && canUpload(account.scope)), last }, { headers });
}

export async function PUT(request: Request) {
  await connection();
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Nicht authentifiziert' }, { status: 401, headers });
  const body = await request.json().catch(() => null) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== 'boolean') return NextResponse.json({ error: 'Ungültige Anfrage.' }, { status: 400, headers });
  const account = await db.account.findUnique({ where: { userId: user.id }, select: { scope: true, rowingUploadSince: true } });
  if (body.enabled && !canUpload(account?.scope)) {
    return NextResponse.json({ error: 'Strava hat das Hochladen noch nicht erlaubt.', needsPermission: true }, { status: 409, headers });
  }
  // Only workouts from now on; switching on again does not move the start back.
  if (account && body.enabled !== Boolean(account.rowingUploadSince)) {
    await db.account.update({ where: { userId: user.id }, data: { rowingUploadSince: body.enabled ? new Date() : null } });
  }
  return NextResponse.json({ enabled: body.enabled }, { headers });
}
