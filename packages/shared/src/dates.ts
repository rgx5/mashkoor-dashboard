import { addDaysYmd, istYmd } from "./invoice-reminders";

/**
 * Business dates are India time (UTC+5:30, no daylight saving), whatever clock the server or browser runs on.
 * Use `istYmd()` for "today". Two kinds of value are stored, and they are compared differently:
 *  - moments (created at, follow-up due, payment verified): compare with `istStartOfDay` / `istEndOfDay`;
 *  - calendar dates (travel, departure, due date), kept at UTC midnight: compare with `calendarDate`.
 */
export const istStartOfDay = (ymd: string = istYmd()) => new Date(`${ymd}T00:00:00.000+05:30`);
export const istEndOfDay = (ymd: string = istYmd()) => new Date(`${ymd}T23:59:59.999+05:30`);
export const calendarDate = (ymd: string = istYmd()) => new Date(`${ymd}T00:00:00.000Z`);

export const monthStartYmd = (ymd: string = istYmd()) => `${ymd.slice(0, 8)}01`;
export const previousMonthStartYmd = (ymd: string = istYmd()) => monthStartYmd(addDaysYmd(monthStartYmd(ymd), -1));

/** As far into last month as `now` is into this one, stopping at its end (31 March compares with the whole of February). */
export function sameTimeLastMonth(now: Date): Date {
  const today = istYmd(now);
  const thisStart = istStartOfDay(monthStartYmd(today)).getTime();
  const previousStart = istStartOfDay(previousMonthStartYmd(today)).getTime();
  return new Date(Math.min(previousStart + (now.getTime() - thisStart), thisStart - 1));
}
