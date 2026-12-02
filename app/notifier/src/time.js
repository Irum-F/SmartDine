// Calendar parts of an instant in a time zone, e.g. 2026-12-02 06:30 in Asia/Kolkata
export function zonedParts(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value])
  );
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour, minute: +parts.minute, second: +parts.second };
}

// The UTC instant of a local wall-clock time, e.g. 06:00 on 1 Dec in Kolkata = 00:30 UTC
export function zonedTimeToUtc({ year, month, day, hour = 0 }, timeZone) {
  const guess = Date.UTC(year, month - 1, day, hour);
  const p = zonedParts(new Date(guess), timeZone);
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
  return new Date(guess - offset);
}

const addDays = ({ year, month, day }, n) => {
  const d = new Date(Date.UTC(year, month - 1, day + n));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};
const label = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

// The most recent business day that has fully ended. A business day runs from `hour` to `hour`
// the next day, so a 12:30 am order counts as part of the evening it belongs to (fix 2).
export function lastCompletedBusinessDay(now, timeZone, hour) {
  const local = zonedParts(now, timeZone);
  const endDay = local.hour >= hour ? local : addDays(local, -1);
  const startDay = addDays(endDay, -1);
  return {
    businessDate: label(startDay),
    start: zonedTimeToUtc({ ...startDay, hour }, timeZone),
    end: zonedTimeToUtc({ year: endDay.year, month: endDay.month, day: endDay.day, hour }, timeZone),
  };
}

// The business day in progress, from its start until now (for test reports)
export function currentBusinessDaySoFar(now, timeZone, hour) {
  const local = zonedParts(now, timeZone);
  const startDay = local.hour >= hour ? local : addDays(local, -1);
  return {
    businessDate: label(startDay),
    start: zonedTimeToUtc({ year: startDay.year, month: startDay.month, day: startDay.day, hour }, timeZone),
    end: now,
  };
}