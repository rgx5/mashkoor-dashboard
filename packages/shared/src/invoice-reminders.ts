import { z } from "zod";

/** Dates here are plain `yyyy-mm-dd` strings in India time, the way invoices store their issue and due dates. */

export const DEFAULT_REMINDER_OFFSETS = [-3, 0, 3, 7, 14] as const;

/** How the agency chases unpaid invoices. Each number is a day relative to the due date: -3 is three days before, 0 the day itself, 7 a week after. */
export const invoiceReminderSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  offsets: z
    .array(z.number().int().min(-30, "At most 30 days before the due date").max(90, "At most 90 days after the due date"))
    .min(1, "Keep at least one reminder, or switch reminders off")
    .max(8, "At most 8 reminders")
    .default([...DEFAULT_REMINDER_OFFSETS]),
});
export type InvoiceReminderSettings = z.output<typeof invoiceReminderSettingsSchema>;

const DAY_MS = 86_400_000;
const parse = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));

/** Whole calendar days from `fromYmd` to `toYmd` (negative when `toYmd` is earlier). */
export const daysBetween = (fromYmd: string, toYmd: string) => Math.round((parse(toYmd) - parse(fromYmd)) / DAY_MS);

export const addDaysYmd = (ymd: string, days: number) => new Date(parse(ymd) + days * DAY_MS).toISOString().slice(0, 10);

/** India time is a fixed UTC+5:30 with no daylight saving, so a plain offset is exact. */
export const istYmd = (at: Date = new Date()) => new Date(at.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** How many days past due an invoice is today: 0 if it is not due yet, due today, or has no due date. */
export const daysOverdue = (dueYmd: string | null | undefined, todayYmd: string) => (dueYmd ? Math.max(0, daysBetween(dueYmd, todayYmd)) : 0);

export const REMINDER_STAGES = ["UPCOMING", "DUE_TODAY", "OVERDUE", "FINAL", "MANUAL"] as const;
export type ReminderStage = (typeof REMINDER_STAGES)[number];

export const REMINDER_STAGE_LABELS: Record<ReminderStage, string> = {
  UPCOMING: "Before the due date",
  DUE_TODAY: "On the due date",
  OVERDUE: "Overdue",
  FINAL: "Final reminder",
  MANUAL: "Sent by hand",
};

/** The stages the schedule produces. "Sent by hand" only ever describes a reminder staff sent themselves. */
export type ScheduledReminderStage = Exclude<ReminderStage, "MANUAL">;

export interface ReminderStep {
  /** Days relative to the due date. */
  offset: number;
  /** The day it goes out. */
  date: string;
  stage: ScheduledReminderStage;
}

/**
 * The reminders an invoice would get. A step only counts if it falls after the invoice was sent to the customer: there is no
 * point reminding someone of an invoice they were only emailed this morning, or sending "due in 3 days" when it was issued 2 days ago.
 * The last step after the due date is the "final" reminder (when there is more than one).
 */
export function reminderSteps(dueYmd: string, sentYmd: string, offsets: readonly number[]): ReminderStep[] {
  const sorted = [...new Set(offsets)].sort((a, b) => a - b);
  const lastAfter = [...sorted].reverse().find((o) => o > 0);
  return sorted
    .map((offset): ReminderStep => ({ offset, date: addDaysYmd(dueYmd, offset), stage: offset < 0 ? "UPCOMING" : offset === 0 ? "DUE_TODAY" : offset === lastAfter && sorted.filter((o) => o > 0).length > 1 ? "FINAL" : "OVERDUE" }))
    .filter((step) => step.date > sentYmd);
}

/**
 * The one reminder that is "current" today: the latest step whose day has arrived. Earlier steps that were missed (the server was
 * off, say) are not sent late, so nobody gets three reminders at once after downtime.
 */
export const currentReminderStep = (steps: ReminderStep[], todayYmd: string): ReminderStep | null => [...steps].reverse().find((s) => s.date <= todayYmd) ?? null;

export const nextReminderStep = (steps: ReminderStep[], todayYmd: string): ReminderStep | null => steps.find((s) => s.date > todayYmd) ?? null;

/** What staff see about an invoice's reminders. */
export interface InvoiceReminderInfo {
  /** Reminders are switched on in Company profile. */
  enabled: boolean;
  /** Paused for this invoice only. */
  paused: boolean;
  /** Set when no automatic reminder will go out, and says why in plain words. */
  blockedReason: string | null;
  sent: { at: string; stage: ReminderStage; offset: number | null }[];
  next: { date: string; stage: ReminderStage } | null;
}
