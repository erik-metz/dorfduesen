import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load-ts.mjs';
const { isDistanceEditable } = loadTs('lib/activity-distance.ts');

test('distance sports without a recorded distance are editable', () => {
  for (const sportType of ['Rowing', 'VirtualRow', 'Ride', 'VirtualRide', 'Run', 'Swim', 'Elliptical']) {
    assert.equal(isDistanceEditable({ sportType, distance: 0 }), true, sportType);
  }
});

test('sports without travel and unknown sports are not editable', () => {
  for (const sportType of ['Yoga', 'WeightTraining', 'Workout', 'Dance', 'Pilates', 'Crossfit', 'Tennis', 'RockClimbing', 'StairStepper', 'SomethingNew']) {
    assert.equal(isDistanceEditable({ sportType, distance: 0 }), false, sportType);
  }
});

test('recorded distances are never editable', () => {
  assert.equal(isDistanceEditable({ sportType: 'Run', distance: 5000 }), false);
});
