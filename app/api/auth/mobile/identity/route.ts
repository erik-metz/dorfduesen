import { NextResponse, after } from 'next/server';
import { exchangeAppleCode, verifyAppleIdentityToken } from '@/lib/auth/apple';
import { googleCredentials, readGoogleTicket } from '@/lib/auth/google';
import { identityKey, linkIdentity, signInWithIdentity } from '@/lib/auth/identity';
import { createMobileSession } from '@/lib/auth/mobile-session';
import { getCurrentUser } from '@/lib/auth/session';
import { isJsonObject } from '@/lib/mobile/health';

const headers = { 'Cache-Control': 'private, no-store, max-age=0' };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers });
const name = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : null;

/** Which sign-in methods the app may offer. */
export async function GET() {
  return json({ google: Boolean(googleCredentials()) });
}

/** Sign in with Apple or Google, or link the identity to the signed-in member. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!isJsonObject(body)) return json({ error: 'Ungültige Anfrage.' }, 400);

  let key: string | null = null;
  let profile = { firstname: name(body.firstname), lastname: name(body.lastname) };
  if (body.provider === 'apple' && typeof body.identityToken === 'string' && typeof body.nonce === 'string') {
    const subject = await verifyAppleIdentityToken(body.identityToken, body.nonce);
    if (subject) key = identityKey('apple', subject);
  } else if (body.provider === 'google' && typeof body.ticket === 'string' && typeof body.verifier === 'string') {
    const google = readGoogleTicket(body.ticket, body.verifier);
    if (google) {
      key = identityKey('google', google.subject);
      profile = { firstname: google.firstname, lastname: google.lastname };
    }
  }
  if (!key) return json({ error: 'Die Anmeldung konnte nicht bestätigt werden. Bitte versuche es erneut.' }, 401);

  const user = body.link === true ? await getCurrentUser() : null;
  if (body.link === true && !user) return json({ error: 'Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.' }, 401);
  const refreshToken = body.provider === 'apple' && typeof body.authorizationCode === 'string'
    ? await exchangeAppleCode(body.authorizationCode) : null;

  if (user) {
    return await linkIdentity(user.id, key, refreshToken)
      ? json({ linked: true })
      : json({ error: 'Diese Anmeldung gehört bereits zu einem anderen Dorfdüsen-Konto.' }, 409);
  }
  const result = await signInWithIdentity(key, profile, refreshToken);
  if ('access' in result) {
    const { notify } = result;
    if (notify) after(() => notify().catch(error => console.error('Admins could not be notified about an access request:', error)));
    return json({ access: result.access });
  }
  const session = await createMobileSession(result.userId);
  return json({ token: session.token, expiresAt: session.expiresAt.toISOString() });
}
