import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { createGoogleTicket, exchangeGoogleCode, googleRedirectUri } from '@/lib/auth/google';
import { hashMobileSecret, makeMobileRedirectUrl } from '@/lib/auth/mobile-session';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const state = searchParams.get('state');
  const pending = state ? await db.mobileOAuthState.findUnique({ where: { stateHash: hashMobileSecret(state) } }) : null;
  if (!state || !pending) return NextResponse.json({ error: 'Die Anmeldung ist abgelaufen. Bitte starte sie in der App neu.' }, { status: 400 });

  const respond = (params: Record<string, string>) => NextResponse.redirect(makeMobileRedirectUrl(pending.redirectUri, { state, ...params }));
  const claimed = await db.mobileOAuthState.deleteMany({ where: { id: pending.id, expiresAt: { gt: new Date() } } });
  if (claimed.count !== 1) return respond({ error: 'invalid_state' });
  const code = searchParams.get('code');
  if (!code) return respond({ error: 'access_denied' });
  try {
    const profile = await exchangeGoogleCode(code, googleRedirectUri(request));
    return respond(profile ? { ticket: createGoogleTicket(profile, pending.codeChallenge) } : { error: 'token_exchange_failed' });
  } catch (error) {
    console.error('Google sign-in failed:', error);
    return respond({ error: 'server_error' });
  }
}
