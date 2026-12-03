import { scryptSync, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { evaluateUserBadges } from '@/lib/arena/badge-engine';
import { reconcileHealthActivities } from '@/lib/mobile/health-activities';

const REVIEWER_ID = 'review:store';
const DAY = 86_400_000;
const DEMO_WEEKS = 12;
const HEALTH_TYPES = ['workout', 'heart_rate', 'resting_heart_rate', 'body_mass', 'vo2_max'];

/** REVIEW_LOGIN_HASH is "<salt>:<scrypt hash>", both base64url. Without it this sign-in is disabled. */
export function isReviewerLogin(email: string, password: string): boolean {
  const { REVIEW_LOGIN_EMAIL: expectedEmail, REVIEW_LOGIN_HASH: stored } = process.env;
  const [salt, hash] = stored?.split(':') ?? [];
  if (!expectedEmail || !salt || !hash || email.trim().toLowerCase() !== expectedEmail.toLowerCase()) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = scryptSync(password, Buffer.from(salt, 'base64url'), 32);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function demoRecords(userId: string, now: Date): Prisma.MobileHealthRecordCreateManyInput[] {
  const base = { userId, provider: 'APPLE_HEALTH', sourceName: 'Beispieldaten', sourceId: 'demo' };
  const records: Prisma.MobileHealthRecordCreateManyInput[] = [];
  for (let day = DEMO_WEEKS * 7; day >= 1; day--) {
    const date = new Date(now.getTime() - day * DAY);
    const progress = 1 - day / (DEMO_WEEKS * 7);
    const morning = new Date(new Date(date).setUTCHours(6, 0, 0, 0));
    records.push({ ...base, recordId: `demo-rhr-${day}`, recordType: 'resting_heart_rate', startAt: morning, value: { quantity: Math.round(58 - progress * 4), unit: 'count/min' } });
    if (day % 7 === 0) {
      records.push({ ...base, recordId: `demo-mass-${day}`, recordType: 'body_mass', startAt: morning, value: { quantity: Number((74 - progress * 1.5).toFixed(1)), unit: 'kg' } });
      records.push({ ...base, recordId: `demo-vo2-${day}`, recordType: 'vo2_max', startAt: morning, value: { quantity: Number((43 + progress * 3).toFixed(1)), unit: 'mL/min·kg' } });
    }
    const runKm = { 1: 5, 3: 7, 6: 11 }[day % 7];
    if (!runKm) continue;
    const distance = Math.round(runKm * (0.8 + progress * 0.3) * 1000);
    const duration = Math.round(distance / 1000 * (372 - progress * 24));
    const startAt = new Date(new Date(date).setUTCHours(16, 30, 0, 0));
    records.push({ ...base, recordId: `demo-run-${day}`, recordType: 'workout', startAt, endAt: new Date(startAt.getTime() + duration * 1000),
      value: { activityType: 37, duration, title: runKm === 11 ? 'Langer Lauf' : 'Abendrunde', totalDistance: { quantity: distance, unit: 'm' }, totalEnergyBurned: { quantity: Math.round(distance * 0.07), unit: 'kcal' } } });
    for (let sample = 1; sample <= 4; sample++) {
      records.push({ ...base, recordId: `demo-hr-${day}-${sample}`, recordType: 'heart_rate', startAt: new Date(startAt.getTime() + duration * 200 * sample), value: { quantity: 136 + sample * 6, unit: 'count/min' } });
    }
  }
  return records;
}

/** The store review account has its own sample data and is recreated after a test of the account deletion. */
export async function prepareReviewer(): Promise<string> {
  const now = new Date();
  const user = await db.user.upsert({
    where: { stravaAthleteId: REVIEWER_ID },
    update: {},
    create: { stravaAthleteId: REVIEWER_ID, firstname: 'App', lastname: 'Review', city: 'Nordheim', role: 'REVIEWER' },
  });
  const recent = await db.mobileHealthRecord.findFirst({
    where: { userId: user.id, sourceId: 'demo', recordType: 'workout', startAt: { gte: new Date(now.getTime() - 4 * DAY) } }, select: { id: true },
  });
  if (recent) return user.id;

  const connection = { consentedTypes: HEALTH_TYPES, consentVersion: 'demo', consentedAt: now, revokedAt: null };
  await db.$transaction([
    db.mobileHealthConnection.upsert({
      where: { userId_provider: { userId: user.id, provider: 'APPLE_HEALTH' } },
      create: { userId: user.id, provider: 'APPLE_HEALTH', ...connection }, update: connection,
    }),
    db.mobileHealthRecord.deleteMany({ where: { userId: user.id, sourceId: 'demo' } }),
    db.mobileHealthRecord.createMany({ data: demoRecords(user.id, now) }),
  ]);
  await reconcileHealthActivities(user.id);
  await evaluateUserBadges(user.id);
  return user.id;
}
