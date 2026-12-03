import { createHash } from 'node:crypto';
import { db } from '@/lib/db';
import { recordAccessAttempt, notifyAdminsAboutRequest } from '@/lib/admin/access';

export type IdentityProvider = 'apple' | 'google';
export type IdentityProfile = { firstname: string | null; lastname: string | null };

/** Provider ids are hashed because the key also serves as the member's public athlete id. */
export function identityKey(provider: IdentityProvider, subject: string): string {
  return `${provider}:${createHash('sha256').update(`${provider}:${subject}`).digest('hex').slice(0, 40)}`;
}

export type IdentityResult =
  | { userId: string }
  | { access: 'pending' | 'rejected'; notify: (() => Promise<void>) | null };

/** Sign in with a linked identity. People who are not club members yet become an access request. */
export async function signInWithIdentity(key: string, profile: IdentityProfile, refreshToken: string | null): Promise<IdentityResult> {
  const identity = await db.loginIdentity.findUnique({ where: { key }, select: { userId: true } });
  const userId = identity?.userId ?? (await db.user.findUnique({ where: { stravaAthleteId: key }, select: { id: true } }))?.id;
  if (userId) {
    await db.loginIdentity.upsert({
      where: { key },
      create: { key, userId, refreshToken },
      update: refreshToken ? { refreshToken } : {},
    });
    return { userId };
  }
  const accessProfile = { ...profile, username: null, profile: null, city: null, country: null };
  const access = await recordAccessAttempt(key, accessProfile);
  return {
    access: access.status === 'REJECTED' ? 'rejected' : 'pending',
    notify: access.isNew ? () => notifyAdminsAboutRequest(accessProfile) : null,
  };
}

/** Add an identity to the signed-in member. Returns false if it already belongs to someone else. */
export async function linkIdentity(userId: string, key: string, refreshToken: string | null): Promise<boolean> {
  const [identity, owner] = await Promise.all([
    db.loginIdentity.findUnique({ where: { key }, select: { userId: true } }),
    db.user.findUnique({ where: { stravaAthleteId: key }, select: { id: true } }),
  ]);
  if ((identity && identity.userId !== userId) || (owner && owner.id !== userId)) return false;
  await db.$transaction([
    db.loginIdentity.upsert({ where: { key }, create: { key, userId, refreshToken }, update: refreshToken ? { refreshToken } : {} }),
    // An earlier attempt with this identity may still be waiting for approval.
    db.accessRequest.deleteMany({ where: { stravaAthleteId: key, status: 'PENDING' } }),
  ]);
  return true;
}
