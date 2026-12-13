// Run with: node --env-file=.env scripts/backfill-health-activities.mjs [--apply]
// One-time catch-up after the health-first migration: analyze every Health workout and
// link it to its Strava twin. Dry run by default; bounded per user; logs only counts.
import { PrismaClient } from '@prisma/client';
import { loadTs } from '../tests/load-ts.mjs';

const db = new PrismaClient();
const apply = process.argv.includes('--apply');
const MAX_ROUNDS = 20;
try {
  const users = await db.mobileHealthRecord.groupBy({ by: ['userId'], where: { recordType: 'workout' }, _count: true });
  console.log(`${users.length} Nutzer mit Health-Workouts, zusammen ${users.reduce((sum, user) => sum + user._count, 0)} Workouts.`);
  if (!apply) {
    console.log('Probelauf. Mit --apply werden Analysen gespeichert und Aktivitäten verknüpft.');
  } else {
    const { reconcileHealthActivities } = loadTs('lib/mobile/health-activities.ts');
    for (const [index, { userId }] of users.entries()) {
      let rounds = 0;
      let result;
      do {
        result = await reconcileHealthActivities(userId, { detailLimit: 40 });
        rounds++;
      } while (result.pending && rounds < MAX_ROUNDS);
      console.log(`Nutzer ${index + 1}: ${rounds} Durchgänge, ${result.createdOrUpdated} Health-Aktivitäten, ${result.removed} entfernt${result.pending ? ', noch offen' : ''}.`);
    }
    const [details, linked] = await Promise.all([
      db.workoutHealthDetail.count(),
      db.activity.count({ where: { source: 'HEALTH', NOT: { stravaId: { startsWith: 'health:' } } } }),
    ]);
    console.log(`${details} Workout-Analysen, ${linked} Strava-Aktivitäten mit Health-Werten.`);
  }
} finally {
  await db.$disconnect();
}
