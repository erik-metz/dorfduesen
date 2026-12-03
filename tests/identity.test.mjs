import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, scryptSync, sign } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { loadTs } from './load-ts.mjs';

const url = process.env.TEST_DATABASE_URL;
if (url && !['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Integration tests require a local database');
const db = url ? new PrismaClient({ datasources: { db: { url } } }) : null;
after(() => db?.$disconnect());

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const appleToken = (claims, key = privateKey) => {
  const input = `${encode({ alg: 'RS256', kid: 'k1' })}.${encode({ iss: 'https://appleid.apple.com', aud: 'de.dorfduesen.app', sub: 'apple-user',
    exp: Date.now() / 1000 + 60, nonce: createHash('sha256').update('raw').digest('hex'), ...claims })}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
};

test('Apple identity tokens are only accepted for this app, nonce and signature', async () => {
  const { verifyAppleIdentityToken } = loadTs('lib/auth/apple.ts', {
    fetch: async () => Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1' }] }),
  });
  assert.equal(await verifyAppleIdentityToken(appleToken({}), 'raw'), 'apple-user');
  assert.equal(await verifyAppleIdentityToken(appleToken({}), 'other'), null);
  assert.equal(await verifyAppleIdentityToken(appleToken({ aud: 'other.app' }), 'raw'), null);
  assert.equal(await verifyAppleIdentityToken(appleToken({ exp: 1 }), 'raw'), null);
  assert.equal(await verifyAppleIdentityToken(appleToken({}, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), 'raw'), null);
});

test('Google tickets need the verifier of the app that started the sign-in', () => {
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  const { createGoogleTicket, readGoogleTicket } = loadTs('lib/auth/google.ts');
  const verifier = 'v'.repeat(64);
  const ticket = createGoogleTicket({ subject: 's', firstname: 'Ä', lastname: null }, createHash('sha256').update(verifier).digest('base64url'));
  assert.equal(readGoogleTicket(ticket, verifier).subject, 's');
  assert.equal(readGoogleTicket(ticket, 'w'.repeat(64)), null);
  assert.equal(readGoogleTicket(`${ticket.slice(0, -4)}AAAA`, verifier), null);
});

test('database: identities wait for approval, can be linked once and sign members in', { skip: !url }, async () => {
  const admin = loadTs('lib/admin/access.ts', { '@/lib/db': { db }, '@/lib/push/expo': { sendPushToUsers: async () => {} },
    '@/lib/cache-tags': { cacheTags: { userActivities: () => '' }, invalidateCacheTags() {} } });
  const { identityKey, linkIdentity, signInWithIdentity } = loadTs('lib/auth/identity.ts', { '@/lib/db': { db }, '@/lib/admin/access': admin });
  const key = identityKey('apple', crypto.randomUUID());
  const profile = { firstname: 'Neu', lastname: null };
  assert.equal((await signInWithIdentity(key, profile, null)).access, 'pending');
  const request = await db.accessRequest.findUnique({ where: { stravaAthleteId: key } });
  await admin.approveAccessRequest(request.id);
  const { userId } = await signInWithIdentity(key, profile, 'refresh');
  assert.equal((await db.loginIdentity.findUnique({ where: { key } })).refreshToken, 'refresh');

  const member = await db.user.create({ data: { stravaAthleteId: `test-${crypto.randomUUID()}` } });
  const google = identityKey('google', crypto.randomUUID());
  try {
    assert.equal(await linkIdentity(member.id, key, null), false);
    assert.equal(await linkIdentity(member.id, google, null), true);
    assert.equal((await signInWithIdentity(google, profile, null)).userId, member.id);
  } finally {
    await db.user.deleteMany({ where: { id: { in: [userId, member.id] } } });
  }
});

test('database: the store review account gets sample runs and stays out of the club', { skip: !url }, async () => {
  const salt = randomBytes(16);
  process.env.REVIEW_LOGIN_EMAIL = 'review@example.com';
  process.env.REVIEW_LOGIN_HASH = `${salt.toString('base64url')}:${scryptSync('secret', salt, 32).toString('base64url')}`;
  const cache = { cacheLife() {}, cacheTag() {}, revalidateTag() {}, updateTag() {} };
  const { isReviewerLogin, prepareReviewer } = loadTs('lib/auth/reviewer.ts', { '@/lib/db': { db }, 'next/cache': cache });
  assert.equal(isReviewerLogin('Review@example.com', 'secret'), true);
  assert.equal(isReviewerLogin('review@example.com', 'wrong'), false);
  assert.equal(isReviewerLogin('other@example.com', 'secret'), false);
  const id = await prepareReviewer();
  try {
    assert.equal(await prepareReviewer(), id);
    assert.equal(await db.activity.count({ where: { userId: id } }), 36);
    const { getMembers } = loadTs('lib/data/members.ts', { '@/lib/db': { db }, 'next/cache': cache });
    assert.ok(!(await getMembers()).some(member => member.id === id));
    const { getRecentArenaActivities } = loadTs('lib/arena/recent-activities.ts', { '@/lib/db': { db }, 'next/cache': cache });
    assert.ok(!(await getRecentArenaActivities()).some(activity => activity.userId === id));
  } finally {
    await db.user.delete({ where: { id } });
  }
});
