import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distance } from '@turf/distance';
import { area } from '@turf/area';
import { difference } from '@turf/difference';
import { featureCollection, feature } from '@turf/helpers';
import { loadTs } from './load-ts.mjs';

const { evaluateLoop, replayClaims, seasonRange } = loadTs('lib/territory/engine.ts');
const square = (x = 8, y = 49, size = .005) => ({ type: 'Polygon', coordinates: [[[x,y],[x+size,y],[x+size,y+size],[x,y+size],[x,y]]] });
const claim = (id, userId, geometry, minute = 0) => ({ id, userId, geometry, endedAt: new Date(Date.UTC(2026, 10, 20, 12, minute)).toISOString() });
function stream(vertices) {
  const points = [];
  for (let v = 1; v < vertices.length; v++) {
    const a = vertices[v-1], b = vertices[v];
    const steps = Math.ceil(distance(a, b, { units: 'meters' }) / 40);
    for (let s = 0; s < steps; s++) points.push([a[1]+(b[1]-a[1])*s/steps, a[0]+(b[0]-a[0])*s/steps]);
  }
  points.push([vertices.at(-1)[1], vertices.at(-1)[0]]);
  const times = points.map((_, i) => i * 10);
  const meters = points.slice(1).reduce((sum,p,i) => sum + distance([points[i][1],points[i][0]], [p[1],p[0]], { units:'meters' }),0);
  return { points, times, meters };
}
function evaluate(vertices) { const s = stream(vertices); return evaluateLoop(s.points,s.times,s.meters); }

test('territory: full GPS round creates a polygon; a short closure is allowed', () => {
  const vertices = square().coordinates[0];
  assert.ok(evaluate(vertices).geometry);
  const open = vertices.slice(0,-1).concat([[8,49.0002]]);
  assert.ok(evaluate(open).geometry);
});
test('territory: open tracks, tiny loops and out-and-back do not claim land', () => {
  assert.equal(evaluate(square().coordinates[0].slice(0,-1)).reason,'OPEN');
  assert.equal(evaluate(square(8,49,.0005).coordinates[0]).reason,'SMALL');
  assert.ok(evaluate([[8,49],[8.005,49],[8,49]]).reason);
});
test('territory: corrupt GPS, missing times, high speed and recording gaps are rejected', () => {
  const s = stream(square().coordinates[0]);
  assert.equal(evaluateLoop([],[],5000).reason,'NO_GPS');
  assert.equal(evaluateLoop(s.points,[],s.meters).reason,'INVALID');
  assert.equal(evaluateLoop(s.points,s.times.map((_,i)=>i),s.meters).reason,'INVALID');
  assert.equal(evaluateLoop([[49,8],[49,8.01],[49.01,8.01],[49,8]],[0,1000,2000,3000],5000).reason,'INVALID');
  const bad = structuredClone(s.points); bad[2][0] = NaN;
  assert.equal(evaluateLoop(bad,s.times,s.meters).reason,'INVALID');
});
test('territory: full enclosure transfers original territory and adds only free land', () => {
  const original = claim('a','alice',square());
  const enclosing = claim('b','bob',square(7.999,48.999,.007),1);
  const state = replayClaims([original,enclosing]);
  assert.ok(state.territories.every(t => t.userId === 'bob'));
  assert.equal(state.territories.find(t=>t.id==='a:0').originClaimId,'a');
  assert.equal(state.events.filter(e=>e.fromUserId === 'alice').length,1);
  assert.ok(Math.abs(state.territories.reduce((s,t)=>s+t.areaM2,0)-area(enclosing.geometry)) < 1);
  // Taking the same route again never creates more area.
  const again = replayClaims([original,enclosing,claim('c','bob',enclosing.geometry,2)]);
  assert.equal(again.territories.length,state.territories.length);
  assert.ok(again.results.at(-1).gainedM2 < 1);
});
test('territory: partial overlap keeps foreign land; inner loops cannot steal it', () => {
  const original = claim('a','alice',square());
  const crossing = claim('b','bob',square(8.0025,49,.005),1);
  const state = replayClaims([original,crossing]);
  assert.equal(state.territories[0].userId,'alice');
  assert.ok(state.territories.some(t=>t.userId==='bob'));
  assert.equal(state.events.filter(e=>e.fromUserId).length,0);
  const inner = replayClaims([original,claim('c','bob',square(8.001,49.001,.002),1)]);
  assert.equal(inner.territories.length,1);
  assert.equal(inner.results.at(-1).gainedM2,0);
  const t = state.territories;
  const remaining = difference(featureCollection([feature(t[0].geometry),feature(t[1].geometry)]));
  assert.ok(Math.abs(area(remaining)-t[0].areaM2) < 1);
});
test('territory: retry, late import, tie break, deletion and changes replay deterministically', () => {
  const a = claim('a','alice',square());
  const b = claim('b','bob',square(7.999,48.999,.007),1);
  assert.equal(JSON.stringify(replayClaims([b,a,a])),JSON.stringify(replayClaims([a,b])));
  const tie = replayClaims([claim('b','bob',square()),a]);
  assert.equal(tie.territories[0].userId,'bob');
  assert.ok(replayClaims([a]).territories.every(t=>t.userId==='alice'));
  assert.equal(replayClaims([a,claim('b','bob',square(8.02,49,.005),1)]).events.filter(e=>e.fromUserId).length,0);
});
test('territory: 10 meter tolerance captures a GPS-shifted matching round', () => {
  const state = replayClaims([claim('a','alice',square()),claim('b','bob',square(8.00002,49.00002),1)]);
  assert.equal(state.territories[0].userId,'bob');
});
test('territory: one round can capture multiple existing plots', () => {
  const state = replayClaims([claim('a','alice',square()),claim('b','bob',square(8.01,49),1),claim('c','carol',square(7.999,48.999,.02),2)]);
  assert.equal(state.results.at(-1).capturedCount,2);
  assert.ok(state.territories.every(t=>t.userId==='carol'));
});
test('territory: first season begins at activation; following quarters reset', () => {
  const enabled = new Date('2026-11-16T12:00:00Z');
  const initial = seasonRange(enabled,new Date('2026-11-20'));
  assert.equal(initial.start.toISOString(),enabled.toISOString());
  assert.equal(initial.end.toISOString(),'2027-01-01T00:00:00.000Z');
  const next = seasonRange(enabled,new Date('2027-01-01'));
  assert.equal(next.key,'2027-Q1');
  assert.equal(next.start.toISOString(),'2027-01-01T00:00:00.000Z');
});


test('territory: syncing a run schedules evaluation without an active training plan', async () => {
  const sent = [];
  const { syncUserActivities } = loadTs('lib/strava/sync.ts', {
    '@/lib/db': { db: {
      syncState: { upsert: async () => ({}), updateMany: async () => ({ count: 1 }) },
      trainingPlan: { findFirst: async () => null },
      territorySettings: { findUnique: async () => ({ enabledAt: new Date('2026-11-01') }) },
      activity: { findMany: async () => [], upsert: async () => ({ id:'run-1' }) }, syncLog: { create: async () => ({}) },
    } },
    './tokens': { getValidStravaToken: async () => 'test' },
    '@/lib/inngest/client': { inngest: { send: async events => sent.push(...events) } },
    '@/lib/mobile/health-activities': { reconcileHealthActivities() {} },
    '@/lib/cache-tags': { cacheTags: {}, invalidateCacheTags() {} },
    fetch: async () => Response.json([{ id:123, name:'Rundlauf', distance:5000, moving_time:1800, elapsed_time:1800,
      total_elevation_gain:0, type:'Run', start_date:'2026-11-20T10:00:00Z',start_date_local:'2026-11-20T11:00:00Z' }]),
  });
  const result = await syncUserActivities('runner');
  assert.equal(result.success,true);
  assert.equal(sent.length,1);
  assert.equal(sent[0].name,'territory/activity.check');
  assert.equal(sent[0].data.activityId,'run-1');
});


test('territory: closure allows short GPS offsets and 100–300 m gaps on longer rounds', () => {
  for (const [size, gapLat] of [[.002,.00054],[.005,.00135],[.01,.0025]]) {
    const vertices=square(8,49,size).coordinates[0].slice(0,-1).concat([[8,49+gapLat]]);
    assert.ok(evaluate(vertices).geometry, `size=${size}, gap=${gapLat}`);
  }
  assert.equal(evaluate(square(8,49,.01).coordinates[0].slice(0,-1).concat([[8,49.0032]])).reason,'OPEN');
  // A short route cannot acquire land by bridging a gap larger than 10% (with a 100m floor).
  assert.equal(evaluate(square(8,49,.002).coordinates[0].slice(0,-1).concat([[8,49.0011]])).reason,'OPEN');
});
test('territory: a figure eight yields its two enclosed faces', () => {
  const result=evaluate([[8,49],[8.005,49.005],[8.005,49],[8,49.005],[8,49]]);
  assert.equal(result.reason,null);
  assert.equal(result.geometry.type,'MultiPolygon');
  assert.equal(result.geometry.coordinates.length,2);
  assert.ok(area(result.geometry)>10000);
});
test('territory: an access path traversed twice does not invalidate the enclosed park', () => {
  const park=square().coordinates[0];
  const result=evaluate([[7.998,49],...park,[7.998,49]]);
  assert.equal(result.reason,null);
  assert.ok(Math.abs(area(result.geometry)-area(square()))<1);
});
test('territory: small GPS loops do not reject an otherwise valid round', () => {
  const result=evaluate([...square().coordinates[0],[7.99999,49.00001],[8.00001,49.00001],[8,49]]);
  assert.equal(result.reason,null);
  assert.ok(Math.abs(area(result.geometry)-area(square()))<10);
});
test('territory: narrow GPS ribbons on an out-and-back track do not claim land', () => {
  assert.equal(evaluate([[8,49],[8.03,49],[8.03,49.0001],[8,49.0001],[8,49]]).reason,'SMALL');
});
test('territory: a traced inner hole stays empty when crossed paths are normalized', () => {
  const result=evaluate([[8,49],[8.01,49],[8.01,49.01],[8,49.01],[8,49],[8.002,49.002],[8.002,49.008],[8.008,49.008],[8.008,49.002],[8.002,49.002],[8,49]]);
  assert.equal(result.reason,null);
  assert.equal(result.geometry.type,'Polygon');
  assert.equal(result.geometry.coordinates.length,2);
  const expected=area(square(8,49,.01))-area(square(8.002,49.002,.006));
  assert.ok(Math.abs(area(result.geometry)-expected)<1);
});

test('territory: many nearly coincident GPS borders remain finite and do not duplicate area', () => {
  const rounds=Array.from({length:35},(_,i)=>{
    const ring=Array.from({length:145},(_,k)=>{
      const angle=2*Math.PI*(k%144)/144;
      return [8.38+.006*Math.cos(angle)+Math.sin(i+k)*1e-9,49.69+.004*Math.sin(angle)+Math.cos(i+k)*1e-9];
    });
    ring[ring.length-1]=[...ring[0]];
    return claim(String(i).padStart(3,'0'),`runner-${i%3}`,{type:'Polygon',coordinates:[ring]},i);
  });
  const state=replayClaims(rounds);
  const total=state.territories.reduce((sum,t)=>sum+t.areaM2,0);
  assert.ok(Number.isFinite(total) && total>10000);
  assert.ok(total<=area(rounds[0].geometry)*1.01);
  assert.ok(state.events.length>=rounds.length);
});

const together = (id, userId, geometry, startMinute, endMinute) => ({ id, userId, geometry,
  startedAt: new Date(Date.UTC(2026, 10, 20, 12, startMinute)).toISOString(), endedAt: new Date(Date.UTC(2026, 10, 20, 12, endMinute)).toISOString() });
test('territory: a group run is shared by every runner instead of passed along', () => {
  const runs = Array.from({ length: 6 }, (_, i) => together(`g${i}`, `runner-${i}`, square(8 + i * 2e-5, 49 + (i % 2) * 2e-5), i, 40 + i));
  const state = replayClaims(runs);
  assert.equal(state.territories.length, 1);
  assert.deepEqual([...state.territories[0].ownerIds].sort(), runs.map(r => r.userId).sort());
  assert.equal(state.events.filter(e => e.kind === 'CAPTURE').length, 0);
  assert.equal(new Set(state.results.map(r => r.groupId)).size, 1);
  assert.ok(state.results.every(r => r.gainedM2 > 2e5));
  // An outsider who encloses it later takes it from everyone.
  const outsider = replayClaims([...runs, claim('z', 'outsider', square(7.999, 48.999, .007), 120)]);
  assert.ok(outsider.territories.every(t => t.ownerIds.length === 1 && t.ownerIds[0] === 'outsider'));
  assert.equal(outsider.events.find(e => e.kind === 'CAPTURE').fromUserIds.length, 6);
});
test('territory: the same loop at different times is not a group run', () => {
  const state = replayClaims([together('a', 'alice', square(), 0, 40), together('b', 'bob', square(8.00002, 49.00002), 60, 100)]);
  assert.equal(state.territories[0].userId, 'bob');
  assert.equal(state.territories[0].ownerIds.length, 1);
});
test('territory: GPS slivers between nearly identical rounds do not become plots', () => {
  const state = replayClaims([claim('a', 'alice', square()), claim('b', 'bob', square(8.00008, 49), 1)]);
  assert.ok(state.territories.every(t => t.areaM2 >= 2000));
});
test('territory: appending later claims to a stored projection equals a full replay', () => {
  const runs = [claim('a', 'alice', square()), together('g0', 'bob', square(8.003, 49.003), 0, 40), together('g1', 'carol', square(8.00302, 49.003), 2, 41),
    claim('c', 'dave', square(7.999, 48.999, .02), 50), together('g2', 'erin', square(8.00301, 49.00301), 5, 44)];
  runs.sort((x, y) => x.endedAt.localeCompare(y.endedAt));
  const full = replayClaims(runs);
  const base = JSON.parse(JSON.stringify(replayClaims(runs.slice(0, 3))));
  assert.equal(JSON.stringify(replayClaims(runs, { base })), JSON.stringify(full));
});
