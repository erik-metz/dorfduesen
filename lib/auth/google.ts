import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { requireSecret } from '@/lib/config';

const TICKET_TTL_SECONDS = 120;

export type GoogleProfile = { subject: string; firstname: string | null; lastname: string | null };
type Ticket = GoogleProfile & { challenge: string; exp: number };

export function googleCredentials() {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = process.env;
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function googleRedirectUri(request: Request): string {
  return new URL('/api/auth/google/callback', process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin).toString();
}

/** The ID token comes straight from Google over TLS, so its claims can be read without checking the signature. */
export async function exchangeGoogleCode(code: string, redirectUri: string): Promise<GoogleProfile | null> {
  const credentials = googleCredentials();
  if (!credentials) return null;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(8_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code, client_id: credentials.clientId, client_secret: credentials.clientSecret,
      redirect_uri: redirectUri, grant_type: 'authorization_code',
    }),
  });
  if (!response.ok) {
    console.error('Google token exchange returned status:', response.status);
    return null;
  }
  const { id_token: idToken } = await response.json() as { id_token?: string };
  const payload = idToken?.split('.')[1];
  if (!payload) return null;
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  if (claims.aud !== credentials.clientId || typeof claims.sub !== 'string' || !claims.sub) return null;
  const text = (value: unknown) => typeof value === 'string' && value ? value.slice(0, 80) : null;
  return { subject: claims.sub, firstname: text(claims.given_name), lastname: text(claims.family_name) };
}

function ticketSignature(payload: string) {
  return createHmac('sha256', requireSecret('SESSION_SECRET')).update(`google-ticket:${payload}`).digest();
}

/** Short-lived proof of a Google sign-in. Only the app that started it knows the matching verifier. */
export function createGoogleTicket(profile: GoogleProfile, challenge: string): string {
  const ticket: Ticket = { ...profile, challenge, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_SECONDS };
  const payload = Buffer.from(JSON.stringify(ticket)).toString('base64url');
  return `${payload}.${ticketSignature(payload).toString('base64url')}`;
}

export function readGoogleTicket(value: string, verifier: string): GoogleProfile | null {
  const [payload, signature] = value.split('.');
  if (!payload || !signature || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return null;
  const expected = ticketSignature(payload);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const { challenge, exp, ...profile } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Ticket;
  if (exp <= Date.now() / 1000 || createHash('sha256').update(verifier).digest('base64url') !== challenge) return null;
  return profile;
}
