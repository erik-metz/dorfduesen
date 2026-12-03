import { NextResponse } from 'next/server';
import { createMobileSession } from '@/lib/auth/mobile-session';
import { isReviewerLogin, prepareReviewer } from '@/lib/auth/reviewer';
import { isJsonObject } from '@/lib/mobile/health';

export const maxDuration = 20;

const headers = { 'Cache-Control': 'private, no-store, max-age=0' };

/** Sign-in for the app store review account. Members use Apple, Google or Strava. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!isJsonObject(body) || typeof body.email !== 'string' || typeof body.password !== 'string' || body.password.length > 200
      || !isReviewerLogin(body.email, body.password)) {
    return NextResponse.json({ error: 'E-Mail oder Passwort ist falsch.' }, { status: 401, headers });
  }
  const session = await createMobileSession(await prepareReviewer());
  return NextResponse.json({ token: session.token, expiresAt: session.expiresAt.toISOString() }, { headers });
}
