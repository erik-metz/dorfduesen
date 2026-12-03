import { db } from '@/lib/db';
import { byClubMember } from '@/lib/data/club-members';
import { cacheLife, cacheTag } from 'next/cache';
import { cacheTags } from '@/lib/cache-tags';

export async function getRecentArenaActivities() {
  'use cache: remote';
  cacheLife({ stale: 30, revalidate: 15, expire: 300 });
  cacheTag(cacheTags.arena);
  const activities = await db.activity.findMany({
    where: byClubMember,
    orderBy: [{ startDate: 'desc' }, { id: 'desc' }], take: 20,
    select: { id: true, stravaId: true, name: true, sportType: true, distance: true, extractedDistance: true, manualDistance: true,
      movingTime: true, startDate: true, userId: true,
      user: { select: { firstname: true, lastname: true, username: true, profile: true } } },
  });
  return activities.map(activity => ({
    id: activity.id, stravaId: activity.stravaId, name: activity.name,
    sportType: activity.sportType, distanceKm: (activity.manualDistance ?? activity.extractedDistance ?? activity.distance) / 1000,
    movingTime: activity.movingTime, startDate: activity.startDate.toISOString(),
    userId: activity.userId,
    userName: [activity.user.firstname, activity.user.lastname].filter(Boolean).join(' ') || activity.user.username || 'Dorfdüse',
    userProfile: activity.user.profile,
  }));
}

export type RecentArenaActivity = Awaited<ReturnType<typeof getRecentArenaActivities>>[number];
