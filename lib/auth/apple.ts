import { createHash, createPublicKey, sign, verify, type JsonWebKey } from 'node:crypto';

const ISSUER = 'https://appleid.apple.com';
const CLIENT_ID = 'de.dorfduesen.app';

function decodePart(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

async function fetchAppleKeys(): Promise<Array<JsonWebKey & { kid?: string }>> {
  const response = await fetch(`${ISSUER}/auth/keys`, { signal: AbortSignal.timeout(8_000), cache: 'no-store' });
  if (!response.ok) throw new Error(`Apple keys returned ${response.status}`);
  return ((await response.json()) as { keys: Array<JsonWebKey & { kid?: string }> }).keys;
}

/** Validate an identity token from the native Apple sign-in. Returns Apple's stable user id, or null. */
export async function verifyAppleIdentityToken(token: string, rawNonce: string): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = decodePart(parts[0]);
    const claims = decodePart(parts[1]);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
    if (claims.iss !== ISSUER || claims.aud !== CLIENT_ID || typeof claims.sub !== 'string' || !claims.sub) return null;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= Date.now()) return null;
    if (claims.nonce !== createHash('sha256').update(rawNonce).digest('hex')) return null;
    const key = (await fetchAppleKeys()).find(item => item.kid === header.kid);
    if (!key) return null;
    const valid = verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
    return valid ? claims.sub : null;
  } catch (error) {
    console.error('Apple identity token could not be verified:', error);
    return null;
  }
}

function clientSecret(): string | null {
  const { APPLE_SIGN_IN_KEY_ID: keyId, APPLE_SIGN_IN_PRIVATE_KEY: privateKey, APPLE_TEAM_ID: teamId } = process.env;
  if (!keyId || !privateKey || !teamId) return null;
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: now, exp: now + 300, aud: ISSUER, sub: CLIENT_ID })}`;
  const signature = sign('sha256', Buffer.from(input), { key: privateKey.replace(/\\n/g, '\n'), dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}

async function appleRequest(path: 'token' | 'revoke', params: Record<string, string>): Promise<Response | null> {
  const secret = clientSecret();
  if (!secret) return null;
  const response = await fetch(`${ISSUER}/auth/${path}`, {
    method: 'POST',
    signal: AbortSignal.timeout(8_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: secret, ...params }),
  });
  if (!response.ok) console.error(`Apple ${path} request returned status:`, response.status);
  return response.ok ? response : null;
}

/** The refresh token is only stored to revoke Apple's authorization when the account is deleted. */
export async function exchangeAppleCode(code: string): Promise<string | null> {
  try {
    const response = await appleRequest('token', { code, grant_type: 'authorization_code' });
    const payload = await response?.json() as { refresh_token?: unknown } | undefined;
    return typeof payload?.refresh_token === 'string' ? payload.refresh_token : null;
  } catch (error) {
    console.error('Apple authorization code exchange failed:', error);
    return null;
  }
}

/** Failures are logged and never block account removal. */
export async function revokeAppleToken(refreshToken: string | null | undefined): Promise<void> {
  if (!refreshToken) return;
  try {
    await appleRequest('revoke', { token: refreshToken, token_type_hint: 'refresh_token' });
  } catch (error) {
    console.error('Apple token revocation failed:', error);
  }
}
