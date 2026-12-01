/**
 * A manual distance is only allowed for workouts whose recorded distance is missing or zero
 * (ergometer, indoor rowing, treadmill without a sensor). Recorded GPS/sensor distances stay authoritative.
 */
export function isDistanceEditable(recordedDistanceMeters: number | null | undefined) {
  return !(typeof recordedDistanceMeters === 'number' && recordedDistanceMeters > 0);
}
