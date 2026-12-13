import { loadTs } from './tests/load-ts.mjs';
const { reconcileHealthActivities } = loadTs('lib/mobile/health-activities.ts');
const { db } = loadTs('lib/db.ts');
const U='cmuzajxxo0000l606do7igoly';
for (let run = 1; run <= 3; run++) {
  const t = Date.now();
  const r = await reconcileHealthActivities(U, { detailLimit: 60 });
  console.log('run', run, Date.now() - t, 'ms', JSON.stringify({ ...r, newRuns: r.newRuns.length }));
}
console.log('details', await db.workoutHealthDetail.count(), 'linked', await db.activity.count({ where:{ source:'HEALTH', NOT:{ stravaId:{ startsWith:'health:' } } } }), 'health rows', await db.activity.count({ where:{ stravaId:{ startsWith:'health:' } } }));
const rows = await db.activity.findMany({ where:{ userId:U, startDate:{ gte:new Date('2026-10-15') } }, orderBy:{ startDate:'desc' }, select:{ stravaId:true, name:true, sportType:true, source:true, distance:true, movingTime:true, averageHeartrate:true, maxHeartrate:true, stravaValues:true } });
for (const r of rows) console.log(r.startDate?.toISOString?.() ?? '', r.stravaId.slice(0,22).padEnd(22), r.source.padEnd(6), r.sportType.padEnd(14), r.name.slice(0,26).padEnd(26), Math.round(r.distance), r.movingTime, r.averageHeartrate && Math.round(r.averageHeartrate), r.maxHeartrate, '| strava', r.stravaValues ? `${Math.round(r.stravaValues.distance)} ${r.stravaValues.movingTime} ${r.stravaValues.averageHeartrate}` : '-');
await db.$disconnect();
