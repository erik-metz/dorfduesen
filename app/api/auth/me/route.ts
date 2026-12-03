import { NextResponse, connection } from 'next/server';
import { db } from '@/lib/db';
import { googleCredentials } from '@/lib/auth/google';
import { getCurrentUser } from '@/lib/auth/session';
import { sanitizeAvatarUrl } from '@/lib/utils/avatar';

export async function GET() {
  await connection();
  const user = await getCurrentUser();

  if (!user) {
    return NextResponse.json({ authenticated: false, user: null }, { status: 401 });
  }

  const identities = await db.loginIdentity.findMany({ where: { userId: user.id }, select: { key: true } });

  return NextResponse.json({
    authenticated: true,
    user: {
      id: user.id,
      stravaAthleteId: user.stravaAthleteId,
      firstname: user.firstname,
      lastname: user.lastname,
      username: user.username,
      profile: sanitizeAvatarUrl(user.profile),
      city: user.city,
      country: user.country,
      role: user.role,
      activityCount: user._count.activities,
      identities: identities.map(({ key }) => key.split(':')[0]),
      googleAvailable: Boolean(googleCredentials()),
      scope: user.account?.scope,
      lastSync: user.account?.updatedAt,
    },
  });
}
