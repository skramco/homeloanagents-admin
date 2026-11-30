/**
 * Day counting for the loan task map: general business days, specific business days and
 * calendar days (Reg Z 1026.2(a)(6)), on plain ISO dates (YYYY-MM-DD) with no time zone.
 *
 * Federal legal public holidays (5 U.S.C. 6103(a)) are generated for any year; for 2026 and
 * 2027 they match business_day_rules.federal_legal_public_holidays in loan-task-map.json.
 *
 * When a holiday falls on a weekend, whether the actual date or the observed weekday counts is
 * waiting on compliance (spec caveat 6). Until then the "conservative" rule computes a date
 * with both readings and keeps the safer one: the earlier date for a deadline, the later date
 * for an earliest-allowed date (a waiting period).
 */

export type DayType = "business_general" | "business_specific" | "calendar";
export type HolidayRule = "conservative" | "actual" | "observed";
/** deadline: something must happen by this date. earliest: something may not happen before it. */
export type DateKind = "deadline" | "earliest";

export type CalendarSettings = {
  /** Days HomeLoanAgents is open for substantially all business, 0 = Sunday. Default Mon to Fri. */
  openDays: number[];
  holidayRule: HolidayRule;
};

export const DEFAULT_CALENDAR: CalendarSettings = { openDays: [1, 2, 3, 4, 5], holidayRule: "conservative" };

// ── ISO date helpers ──

const toUtc = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`);
const fromUtc = (d: Date) => d.toISOString().slice(0, 10);
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s);
export const weekday = (iso: string) => toUtc(iso).getUTCDay();

export function addCalendarDays(iso: string, n: number): string {
  const d = toUtc(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return fromUtc(d);
}

export function addMonths(iso: string, n: number): string {
  const d = toUtc(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return fromUtc(d);
}

export const minDate = (...ds: (string | null | undefined)[]) => ds.filter(isIsoDate).sort()[0] ?? null;
export const maxDate = (...ds: (string | null | undefined)[]) => ds.filter(isIsoDate).sort().pop() ?? null;

/** Today in America/Los_Angeles, as YYYY-MM-DD. */
export function todayLA(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** 11:59:59 PM America/Los_Angeles on the given date, as a UTC ISO timestamp. */
export function endOfDayLA(iso: string): string {
  const guess = new Date(`${iso}T23:59:59Z`);
  const la = new Date(guess.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const utc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() + (utc.getTime() - la.getTime())).toISOString();
}

// ── federal holidays ──

export type Holiday = { date: string; observed: string; name: string };

function nthWeekday(year: number, month: number, wd: number, n: number): string {
  const first = new Date(Date.UTC(year, month, 1, 12));
  const offset = (wd - first.getUTCDay() + 7) % 7;
  return fromUtc(new Date(Date.UTC(year, month, 1 + offset + (n - 1) * 7, 12)));
}
function lastWeekday(year: number, month: number, wd: number): string {
  const last = new Date(Date.UTC(year, month + 1, 0, 12));
  const offset = (last.getUTCDay() - wd + 7) % 7;
  return fromUtc(new Date(Date.UTC(year, month + 1, -offset, 12)));
}
function fixed(year: number, month: number, day: number, name: string): Holiday {
  const date = fromUtc(new Date(Date.UTC(year, month, day, 12)));
  const wd = weekday(date);
  const observed = wd === 6 ? addCalendarDays(date, -1) : wd === 0 ? addCalendarDays(date, 1) : date;
  return { date, observed, name };
}
const floating = (date: string, name: string): Holiday => ({ date, observed: date, name });

const holidayCache = new Map<number, Holiday[]>();
export function federalHolidays(year: number): Holiday[] {
  const hit = holidayCache.get(year);
  if (hit) return hit;
  const list: Holiday[] = [
    fixed(year, 0, 1, "New Year's Day"),
    floating(nthWeekday(year, 0, 1, 3), "Birthday of Martin Luther King, Jr."),
    floating(nthWeekday(year, 1, 1, 3), "Washington's Birthday"),
    floating(lastWeekday(year, 4, 1), "Memorial Day"),
    fixed(year, 5, 19, "Juneteenth"),
    fixed(year, 6, 4, "Independence Day"),
    floating(nthWeekday(year, 8, 1, 1), "Labor Day"),
    floating(nthWeekday(year, 9, 1, 2), "Columbus Day"),
    fixed(year, 10, 11, "Veterans Day"),
    floating(nthWeekday(year, 10, 4, 4), "Thanksgiving Day"),
    fixed(year, 11, 25, "Christmas Day"),
  ];
  holidayCache.set(year, list);
  return list;
}

/** Holidays that touch a date, including next year's New Year's Day observed on Dec 31. */
function holidaysAround(iso: string): Holiday[] {
  const y = Number(iso.slice(0, 4));
  return [...federalHolidays(y), ...federalHolidays(y + 1).slice(0, 1)];
}

type Reading = "actual" | "observed";

function isHoliday(iso: string, reading: Reading): boolean {
  return holidaysAround(iso).some((h) => (reading === "actual" ? h.date : h.observed) === iso);
}

export function holidayName(iso: string): string | null {
  const h = holidaysAround(iso).find((x) => x.date === iso || x.observed === iso);
  return h ? (h.date === iso ? h.name : `${h.name} (observed)`) : null;
}

/**
 * Whether a date counts as a business day of the given type.
 * General: an open day that isn't a holiday (the office is closed on both the actual and
 * the observed date). Specific: every day but Sunday and legal public holidays.
 */
export function isBusinessDay(iso: string, type: DayType, cal: CalendarSettings, reading: Reading = "actual"): boolean {
  if (type === "calendar") return true;
  const wd = weekday(iso);
  if (type === "business_general") return cal.openDays.includes(wd) && !isHoliday(iso, "actual") && !isHoliday(iso, "observed");
  return wd !== 0 && !isHoliday(iso, reading);
}

function stepWith(anchor: string, offset: number, type: DayType, cal: CalendarSettings, reading: Reading): string {
  if (type === "calendar") return addCalendarDays(anchor, offset);
  if (offset === 0) return anchor;
  const dir = offset > 0 ? 1 : -1;
  let left = Math.abs(offset);
  let d = anchor;
  for (let guard = 0; left > 0 && guard < 2000; guard++) {
    d = addCalendarDays(d, dir);
    if (isBusinessDay(d, type, cal, reading)) left--;
  }
  return d;
}

/**
 * Steps `offset` days of `type` from the anchor (day 0 is the anchor itself; negative steps
 * back). For specific business days under the conservative rule, both holiday readings are
 * computed and the safer date kept.
 */
export function stepDays(anchor: string, offset: number, type: DayType, cal: CalendarSettings = DEFAULT_CALENDAR, kind: DateKind = "deadline"): string {
  if (type !== "business_specific" || cal.holidayRule !== "conservative") {
    return stepWith(anchor, offset, type, cal, cal.holidayRule === "observed" ? "observed" : "actual");
  }
  const a = stepWith(anchor, offset, type, cal, "actual");
  const b = stepWith(anchor, offset, type, cal, "observed");
  return kind === "deadline" ? (a < b ? a : b) : a > b ? a : b;
}

/** Business days of `type` from a to b (positive when b is later), not counting a. */
export function businessDaysBetween(a: string, b: string, type: DayType, cal: CalendarSettings = DEFAULT_CALENDAR): number {
  if (a === b) return 0;
  const dir = b > a ? 1 : -1;
  let n = 0;
  let d = a;
  for (let guard = 0; d !== b && guard < 5000; guard++) {
    d = addCalendarDays(d, dir);
    if (isBusinessDay(d, type, cal)) n += dir;
  }
  return n;
}
