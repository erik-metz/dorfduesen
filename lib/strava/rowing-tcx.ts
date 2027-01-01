/** A OpenRowApp workout from Apple Health as a TCX file for Strava. Pure functions, no I/O. */

/** [seconds since the start, metres so far, watts, strokes per minute]; the last two averaged since the point before. */
export type StrokePoint = [number, number, number, number];

export type RowingWorkout = {
  start: Date;
  durationSeconds: number;
  distanceMeters: number | null;
  calories: number | null;
  strokes: StrokePoint[];
  heart: Array<{ time: number; bpm: number }>;
};

const STEP_SECONDS = 5;
/** A heart rate older than this is left out instead of being carried on. */
const HEART_FRESH_MS = 20_000;

export function isOpenRowAppSource(sourceId: string | null | undefined) {
  return sourceId === 'app.openrowapp' || Boolean(sourceId?.startsWith('app.openrowapp.'));
}

/** The course OpenRowApp stores with the workout; anything malformed is dropped. */
export function strokePoints(value: unknown): StrokePoint[] {
  if (!Array.isArray(value)) return [];
  const points: StrokePoint[] = [];
  for (const raw of value) {
    if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(item => typeof item === 'number' && Number.isFinite(item) && item >= 0)) continue;
    const [t, m, w, r] = raw as StrokePoint;
    const last = points.at(-1);
    if (last && (t <= last[0] || m < last[1])) continue;
    points.push([t, m, w, r]);
  }
  return points;
}

/** Averages over the time actually rowed. */
export function rowingAverages(strokes: StrokePoint[]) {
  let time = 0, watts = 0, rate = 0, before = 0;
  for (const [t, , w, r] of strokes) {
    const span = t - before;
    before = t;
    if (r <= 0) continue;
    time += span; watts += w * span; rate += r * span;
  }
  return time > 0 ? { watts: Math.round(watts / time), rate: Math.round(rate / time) } : null;
}

export function rowingDescription(strokes: StrokePoint[]) {
  const average = rowingAverages(strokes);
  return ['Mit OpenRowApp gerudert', ...(average ? [`Ø ${average.watts} W`, `Ø ${average.rate} Schläge/min`] : [])].join(' · ');
}

export function buildRowingTcx(workout: RowingWorkout) {
  const start = workout.start.getTime();
  const duration = Math.max(1, Math.round(workout.durationSeconds));
  const strokes = workout.strokes.filter(point => point[0] <= duration + STEP_SECONDS);
  const heart = [...workout.heart].sort((a, b) => a.time - b.time);
  const total = Math.max(workout.distanceMeters ?? 0, strokes.at(-1)?.[1] ?? 0);
  const iso = (seconds: number) => new Date(start + seconds * 1000).toISOString();

  const times: number[] = [];
  for (let t = 0; t < duration; t += STEP_SECONDS) times.push(t);
  times.push(duration);
  let s = 0, h = -1;
  const track = times.map(t => {
    while (s < strokes.length && strokes[s][0] < t) s++;
    while (h + 1 < heart.length && heart[h + 1].time <= start + t * 1000) h++;
    const next = strokes[s], before = s > 0 ? strokes[s - 1] : [0, 0, 0, 0] as StrokePoint;
    const fields: string[] = [`<Time>${iso(t)}</Time>`];
    if (strokes.length) {
      const metres = next ? before[1] + (next[1] - before[1]) * (t - before[0]) / (next[0] - before[0]) : before[1];
      fields.push(`<DistanceMeters>${(t === duration ? total : metres).toFixed(1)}</DistanceMeters>`);
    }
    const bpm = h >= 0 && start + t * 1000 - heart[h].time <= HEART_FRESH_MS ? Math.round(heart[h].bpm) : null;
    if (bpm) fields.push(`<HeartRateBpm><Value>${bpm}</Value></HeartRateBpm>`);
    if (strokes.length) {
      const rate = Math.min(254, Math.round(next?.[3] ?? 0)), watts = Math.round(next?.[2] ?? 0);
      fields.push(`<Cadence>${rate}</Cadence>`,
        `<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Watts>${watts}</Watts></TPX></Extensions>`);
    }
    return `<Trackpoint>${fields.join('')}</Trackpoint>`;
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><Activities><Activity Sport="Other"><Id>${iso(0)}</Id><Lap StartTime="${iso(0)}"><TotalTimeSeconds>${duration}</TotalTimeSeconds><DistanceMeters>${total.toFixed(1)}</DistanceMeters><Calories>${Math.max(0, Math.round(workout.calories ?? 0))}</Calories><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>
${track.join('\n')}
</Track></Lap><Creator xsi:type="Device_t"><Name>OpenRowApp</Name><UnitId>0</UnitId><ProductID>0</ProductID><Version><VersionMajor>1</VersionMajor><VersionMinor>0</VersionMinor></Version></Creator></Activity></Activities></TrainingCenterDatabase>
`;
}
