/**
 * Strava sport types in which the athlete covers a distance, outdoors or on a machine.
 * Deliberately an allowlist: strength, yoga, dance, ball and racket sports, climbing, stair
 * steppers, the generic "Workout" and any sport type Strava adds later get no distance by hand.
 */
const DISTANCE_SPORTS = new Set([
  // On foot
  'Run', 'TrailRun', 'VirtualRun', 'Walk', 'Hike', 'Snowshoe', 'Elliptical',
  // Cycling and wheels (indoor cycling is Ride or VirtualRide)
  'Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide', 'EBikeRide', 'EMountainBikeRide',
  'Velomobile', 'Handcycle', 'Wheelchair', 'InlineSkate', 'RollerSki', 'Skateboard',
  // Water (the rowing machine is Rowing or VirtualRow)
  'Swim', 'OpenWaterSwim', 'Rowing', 'VirtualRow', 'Canoeing', 'Kayaking', 'StandUpPaddling',
  'Sail', 'Surfing', 'Kitesurf', 'Windsurf',
  // Snow and ice
  'AlpineSki', 'BackcountrySki', 'NordicSki', 'Snowboard', 'IceSkate',
].map(sport => sport.toLowerCase()));

export function isDistanceSport(sportType: string) {
  return DISTANCE_SPORTS.has(sportType.toLowerCase());
}

/**
 * A distance may be entered by hand only for distance sports recorded without one
 * (rowing machine, indoor cycling, treadmill). Recorded distances stay authoritative.
 */
export function isDistanceEditable(activity: { sportType: string; distance: number }) {
  return isDistanceSport(activity.sportType) && !(activity.distance > 0);
}
