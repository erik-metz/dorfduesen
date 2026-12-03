import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { googleCredentials, googleRedirectUri } from '@/lib/auth/google';
import { getMobileAppRedirectUri, hashMobileSecret, makeMobileRedirectUrl } from '@/lib/auth/mobile-session';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const state = searchParams.get('state');
  const codeChallenge = searchParams.get('code_challenge');
  if (!state || !/^[A-Za-z0-9-]{36}$/.test(state) || !codeChallenge || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
    return NextResponse.json({ error: 'Ungültige mobile OAuth-Anfrage.' }, { status: 400 });
  }
  const redirectUri = getMobileAppRedirectUri();
  const credentials = googleCredentials();
  if (!credentials) return NextResponse.redirect(makeMobileRedirectUrl(redirectUri, { state, error: 'missing_credentials' }));

  await db.mobileOAuthState.create({
    data: { stateHash: hashMobileSecret(state), codeChallenge, redirectUri, expiresAt: new Date(Date.now() + 10 * 60 * 1000) },
  });
  await db.mobileOAuthState.deleteMany({ where: { expiresAt: { lte: new Date() } } });

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: credentials.clientId, redirect_uri: googleRedirectUri(request), response_type: 'code',
    scope: 'openid profile', state, prompt: 'select_account',
  }).toString();
  return NextResponse.redirect(url.toString());
}
