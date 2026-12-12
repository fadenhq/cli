/** Timezone math on the platform's Intl tables — no bundled tz database. */

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/**
 * True when a `YYYY-MM-DD…` prefix represents a real calendar date (rejects JS `Date.parse`
 * rollovers like `2026-02-30` → March 2). Strings without a `YYYY-MM-DD` prefix return `true`
 * so format validators report format errors rather than calendar errors.
 */
export function isCalendarDate(value: string): boolean {
  if (value.length < 10 || value[4] !== "-" || value[7] !== "-") return true;
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return true;
  // Computed directly: Date.UTC would remap years 0–99 to 1900–1999.
  if (m < 1 || m > 12 || d < 1) return false;
  const maxDay = m === 2 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : DAYS_IN_MONTH[m - 1]!;
  return d <= maxDay;
}

/** Interpret `local` (e.g. "2026-07-01T09:00") as wall-clock time in `timeZone`, return UTC ISO. */
export function zonedWallTimeToUtc(local: string, timeZone: string): string {
  if (!isCalendarDate(local)) throw new Error(`invalid calendar date: ${local}`);
  const guess = new Date(`${local}Z`); // pretend the wall time is UTC
  if (Number.isNaN(guess.getTime())) throw new Error(`invalid datetime: ${local}`);
  // The offset at "wall time read as UTC" is up to a day's offset away from the real instant, so
  // on a DST-change day it can be the offset from the other side of the change. Re-read the
  // offset at the first estimate, which is on the correct side for every wall time that exists.
  const first = guess.getTime() - tzOffsetMinutes(timeZone, guess) * 60_000;
  const offsetMin = tzOffsetMinutes(timeZone, new Date(first));
  return new Date(guess.getTime() - offsetMin * 60_000).toISOString();
}

/**
 * Bounded module-level caches for `Intl.DateTimeFormat` instances. Constructing a formatter
 * parses ICU/CLDR locale data every time (e.g. `upcomingSlotInstants` used to construct ~950
 * formatters per request); caching per IANA zone cuts that to 1 per zone (#223).
 */
const MAX_DTF_CACHE = 128;
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function getCachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string,
  create: () => Intl.DateTimeFormat,
): Intl.DateTimeFormat {
  const cached = cache.get(timeZone);
  if (cached) return cached;
  const created = create();
  if (cache.size >= MAX_DTF_CACHE) cache.delete(cache.keys().next().value!);
  cache.set(timeZone, created);
  return created;
}

function getOffsetFormatter(timeZone: string): Intl.DateTimeFormat {
  return getCachedFormatter(
    offsetFormatters,
    timeZone,
    () =>
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }),
  );
}

/** True when `timeZone` is a valid IANA timezone recognized by the host runtime. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    getOffsetFormatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** Offset (minutes) of `timeZone` from UTC at the given instant. */
export function tzOffsetMinutes(timeZone: string, at: Date): number {
  const dtf = getOffsetFormatter(timeZone);
  const parts: Record<string, number> = {};
  for (const p of dtf.formatToParts(at)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour! === 24 ? 0 : parts.hour!,
    parts.minute!,
    parts.second!,
  );
  return (asUtc - at.getTime()) / 60_000;
}

/** Today's calendar date in `timeZone` as UTC-noon anchor (safe to walk by whole days). */
export function todayInZone(timeZone: string, nowMs: number): Date {
  const dtf = getCachedFormatter(
    dateFormatters,
    timeZone,
    () => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }),
  );
  const [y, m, d] = dtf.format(new Date(nowMs)).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 12));
}
