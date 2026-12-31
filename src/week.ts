// "sv-SE" writes dates as YYYY-MM-DD
const germanDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', dateStyle: 'short' });

/** The Sunday on which the current week began, e.g. "2026-12-27". It changes on Sundays at midnight, German time. */
export function currentWeek(): string {
  const day = new Date(germanDate.format(new Date()));
  day.setUTCDate(day.getUTCDate() - day.getUTCDay());
  return day.toISOString().slice(0, 10);
}
