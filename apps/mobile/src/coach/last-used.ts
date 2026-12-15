const zone = 'Europe/Berlin';
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const time = new Intl.DateTimeFormat('de-DE', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
const sameYear = new Intl.DateTimeFormat('de-DE', { timeZone: zone, day: 'numeric', month: 'short' });
const otherYear = new Intl.DateTimeFormat('de-DE', { timeZone: zone, day: 'numeric', month: 'short', year: 'numeric' });

function calendarDays(date: Date) {
  return Date.parse(`${dayKey.format(date)}T00:00:00Z`) / 86400000;
}

/** Compact "last used" label for a coach conversation, relative to now in Berlin time. */
export function formatLastUsed(value: string | Date, now = new Date()) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (minutes < 1) return 'gerade eben';
  if (minutes < 60) return `vor ${minutes} Min.`;
  const days = calendarDays(now) - calendarDays(date);
  if (days <= 0) return `heute, ${time.format(date)}`;
  if (days === 1) return `gestern, ${time.format(date)}`;
  if (days < 7) return `vor ${days} Tagen`;
  return (dayKey.format(date).slice(0, 4) === dayKey.format(now).slice(0, 4) ? sameYear : otherYear).format(date);
}
