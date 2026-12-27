export const STRAVA_READ_SCOPE = 'read,activity:read_all';
export const STRAVA_UPLOAD_SCOPE = `${STRAVA_READ_SCOPE},activity:write`;

export function canUpload(scope: string | null | undefined) {
  return (scope ?? '').split(/[\s,]+/).includes('activity:write');
}
