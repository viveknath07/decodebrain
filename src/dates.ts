/**
 * Local calendar dates as plain 'YYYY-MM-DD' strings.
 *
 * Why strings: a Date is an instant, not a day. Calling toISOString() on a
 * local-midnight Date in India (UTC+5:30) returns the PREVIOUS day. Every
 * calendar decision in DecodeBrain (review due dates, "today", streaks) goes
 * through this module instead, so a date never silently shifts.
 *
 * Arithmetic is done on UTC components of the calendar date, so daylight
 * saving transitions can never add or remove a day.
 */

export type LocalDate = string;

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

const pad = (n: number, width: number): string => String(n).padStart(width, "0");

export function isLocalDate(value: unknown): value is LocalDate {
  if (typeof value !== "string") return false;
  const m = SHAPE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function assertLocalDate(value: unknown, label = "date"): asserts value is LocalDate {
  if (!isLocalDate(value)) {
    throw new RangeError(`${label} must be a valid calendar date formatted YYYY-MM-DD, got ${String(value)}`);
  }
}

/** The calendar day a Date falls on in the machine's local time zone. */
export function toLocalDate(instant: Date = new Date()): LocalDate {
  return `${pad(instant.getFullYear(), 4)}-${pad(instant.getMonth() + 1, 2)}-${pad(instant.getDate(), 2)}`;
}

function toUtcMs(date: LocalDate): number {
  const m = SHAPE.exec(date) as RegExpExecArray;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function addDays(date: LocalDate, days: number): LocalDate {
  assertLocalDate(date);
  if (!Number.isInteger(days)) throw new RangeError(`days must be an integer, got ${days}`);
  const t = new Date(toUtcMs(date) + days * MS_PER_DAY);
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1, 2)}-${pad(t.getUTCDate(), 2)}`;
}

/** Whole calendar days from `from` to `to` (negative if `to` is earlier). */
export function diffInDays(from: LocalDate, to: LocalDate): number {
  assertLocalDate(from, "from");
  assertLocalDate(to, "to");
  return Math.round((toUtcMs(to) - toUtcMs(from)) / MS_PER_DAY);
}

/** ISO dates sort correctly as plain strings. */
export function compareDates(a: LocalDate, b: LocalDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
