export type RoutePoint = { latitude: number; longitude: number; altitude?: number | null; time: number; accuracy?: number | null };

function encodeNumber(value: number) {
  let current = value < 0 ? ~(value << 1) : value << 1;
  let output = '';
  while (current >= 0x20) {
    output += String.fromCharCode((0x20 | (current & 0x1f)) + 63);
    current >>= 5;
  }
  return output + String.fromCharCode(current + 63);
}

/**
 * Compact GPS track of one workout: Google polyline (1e-5 degrees), seconds since the first
 * point and altitude in meters. Downsampled so that one record stays well below 20 KB.
 */
export function encodeRoute(input: RoutePoint[], maxPoints = 700) {
  const points = input
    .filter(point => Number.isFinite(point.latitude) && Number.isFinite(point.longitude) && Number.isFinite(point.time)
      && Math.abs(point.latitude) <= 85 && Math.abs(point.longitude) <= 180 && (point.accuracy == null || point.accuracy <= 50))
    .sort((a, b) => a.time - b.time);
  if (points.length < 2) return null;
  const every = Math.ceil(points.length / maxPoints);
  const kept = points.filter((_, index) => index % every === 0 || index === points.length - 1);
  let lat = 0;
  let lng = 0;
  let polyline = '';
  for (const point of kept) {
    const nextLat = Math.round(point.latitude * 1e5);
    const nextLng = Math.round(point.longitude * 1e5);
    polyline += encodeNumber(nextLat - lat) + encodeNumber(nextLng - lng);
    lat = nextLat;
    lng = nextLng;
  }
  const first = kept[0].time;
  const hasAltitude = kept.some(point => Number.isFinite(point.altitude));
  return {
    polyline,
    times: kept.map(point => Math.round((point.time - first) / 1000)),
    altitudes: hasAltitude ? kept.map(point => Number.isFinite(point.altitude) ? Math.round(point.altitude! * 10) / 10 : null) : null,
    startTime: new Date(first).toISOString(),
    pointCount: points.length,
  };
}
