import { z } from "zod";

/**
 * The built-in automations. Each is a fixed rule with options an administrator can change, and a switch that starts OFF. They are listed here,
 * with every option's label, limits and default, so the Automations page can show a control for each one and the server checks the same limits.
 */

export const AUTOMATION_RULE_KEYS = ["deposit_reminder", "proposal_nudge", "proposal_expiring", "lead_no_contact", "lead_stale", "document_reminder"] as const;
export type AutomationRuleKey = (typeof AUTOMATION_RULE_KEYS)[number];

export interface AutomationOption {
  key: string;
  label: string;
  help: string;
  type: "number" | "boolean" | "select";
  unit?: string;
  min?: number;
  max?: number;
  choices?: { value: string; label: string }[];
  default: number | boolean | string;
}

export interface AutomationRuleDef {
  key: AutomationRuleKey;
  title: string;
  /** What it does, in a sentence a manager can read. */
  summary: string;
  /** Who the rule acts on or tells. */
  audience: "customer" | "staff";
  /** True when it sends a message to the customer, which the sending hours and the daily limit apply to. */
  contactsCustomer: boolean;
  /** When it looks, in plain words. */
  trigger: string;
  options: AutomationOption[];
}

const NOTIFY_CHOICES = [
  { value: "task", label: "Create a task for the owner" },
  { value: "email", label: "Email the owner" },
  { value: "both", label: "Task and email" },
];

export const AUTOMATION_RULES: Record<AutomationRuleKey, AutomationRuleDef> = {
  deposit_reminder: {
    key: "deposit_reminder",
    title: "Unpaid deposit reminder",
    summary: "Reminds the customer to pay the deposit link sent after they accepted a proposal, and tells the owner if it expires unpaid.",
    audience: "customer",
    contactsCustomer: true,
    trigger: "A deposit payment link that is still unpaid",
    options: [
      { key: "firstAfterHours", label: "First reminder after", help: "Hours after the deposit link was created. 0 turns this reminder off.", type: "number", unit: "hours", min: 0, max: 168, default: 24 },
      { key: "finalBeforeExpiryHours", label: "Last reminder before expiry", help: "Hours before the link expires. 0 turns this reminder off.", type: "number", unit: "hours", min: 0, max: 72, default: 6 },
      { key: "ownerOnExpiry", label: "Tell the owner when it expires unpaid", help: "Creates a task for the quotation's owner to call the customer.", type: "boolean", default: true },
    ],
  },
  proposal_nudge: {
    key: "proposal_nudge",
    title: "Unanswered proposal nudge",
    summary: "Emails the customer once if a shared proposal has had no answer (not accepted, declined or changed) after some days.",
    audience: "customer",
    contactsCustomer: true,
    trigger: "A shared proposal with no answer that has not expired",
    options: [
      { key: "afterDays", label: "Nudge after", help: "Days after the proposal was shared.", type: "number", unit: "days", min: 1, max: 30, default: 2 },
      { key: "onlyIfOpened", label: "Only if they have opened it", help: "Off: nudge even a customer who never opened the link.", type: "boolean", default: false },
    ],
  },
  proposal_expiring: {
    key: "proposal_expiring",
    title: "Proposal about to expire",
    summary: "Warns the owner shortly before a shared proposal's link expires, so they can extend it or chase the customer.",
    audience: "staff",
    contactsCustomer: false,
    trigger: "A shared proposal with no answer, close to its expiry",
    options: [
      { key: "hoursBefore", label: "Warn this long before expiry", help: "Hours before the link stops working.", type: "number", unit: "hours", min: 1, max: 168, default: 24 },
      { key: "notify", label: "How to tell the owner", help: "A task shows in their list and the morning digest.", type: "select", choices: NOTIFY_CHOICES, default: "task" },
    ],
  },
  lead_no_contact: {
    key: "lead_no_contact",
    title: "Lead nobody has contacted",
    summary: "Alerts the owner (or the ops managers if there is none) when a new lead has had no first contact.",
    audience: "staff",
    contactsCustomer: false,
    trigger: "A lead still in New with no contact logged",
    options: [
      { key: "afterHours", label: "Alert after", help: "Hours since the lead came in.", type: "number", unit: "hours", min: 1, max: 168, default: 2 },
      { key: "notify", label: "How to tell them", help: "Tasks need an owner; leads with none are always emailed to the ops managers.", type: "select", choices: NOTIFY_CHOICES, default: "email" },
    ],
  },
  lead_stale: {
    key: "lead_stale",
    title: "Stale lead task",
    summary: "Creates a follow-up task for the owner of an open lead that has gone quiet.",
    audience: "staff",
    contactsCustomer: false,
    trigger: "An open lead with an owner and no contact or stage change for some days",
    options: [
      { key: "afterDays", label: "Quiet for", help: "Days since the last contact, stage change or creation.", type: "number", unit: "days", min: 1, max: 90, default: 5 },
      { key: "dueInHours", label: "Task is due in", help: "Hours from when the task is created.", type: "number", unit: "hours", min: 1, max: 168, default: 24 },
    ],
  },
  document_reminder: {
    key: "document_reminder",
    title: "Missing documents reminder",
    summary: "Emails the customer, with their upload link, while required documents are still missing or were rejected.",
    audience: "customer",
    contactsCustomer: true,
    trigger: "A booking with a needed-by date, required documents still outstanding, and a working upload link",
    options: [
      { key: "startDaysBeforeDue", label: "Start reminding", help: "Days before the needed-by date. Reminders carry on after it passes, until the trip.", type: "number", unit: "days", min: 0, max: 60, default: 7 },
      { key: "repeatEveryDays", label: "Repeat every", help: "Days between reminders for the same booking.", type: "number", unit: "days", min: 1, max: 30, default: 3 },
    ],
  },
};

export type AutomationConfig = Record<string, number | boolean | string>;

export const defaultAutomationConfig = (key: AutomationRuleKey): AutomationConfig => Object.fromEntries(AUTOMATION_RULES[key].options.map((o) => [o.key, o.default]));

/** Checks a rule's options against the limits above. Unknown keys are dropped and missing ones take their default, so an older saved value never breaks a newer rule. */
export function parseAutomationConfig(key: AutomationRuleKey, raw: unknown): { ok: true; config: AutomationConfig } | { ok: false; errors: Record<string, string> } {
  const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const config: AutomationConfig = {};
  const errors: Record<string, string> = {};
  for (const o of AUTOMATION_RULES[key].options) {
    const value = input[o.key] ?? o.default;
    if (o.type === "number") {
      const n = typeof value === "number" ? value : Number(value);
      if (!Number.isInteger(n) || n < (o.min ?? 0) || n > (o.max ?? 1_000_000)) errors[o.key] = `Enter a whole number from ${o.min ?? 0} to ${o.max}`;
      else config[o.key] = n;
    } else if (o.type === "boolean") {
      if (typeof value !== "boolean") errors[o.key] = "Choose on or off";
      else config[o.key] = value;
    } else if (!o.choices?.some((c) => c.value === value)) errors[o.key] = "Choose one of the options";
    else config[o.key] = value as string;
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, config };
}

// ─── Global controls ────────────────────────────────────────────────────────

export const automationControlSchema = z
  .object({
    /** Nothing runs, scheduled or by hand (previews still work), while this is off. */
    masterEnabled: z.boolean(),
    /** A pause that keeps every rule's own switch as it is. */
    paused: z.boolean(),
    /** Messages that go to customers are sent only between these hours, India time. */
    sendFromHour: z.coerce.number().int().min(0).max(23),
    sendUntilHour: z.coerce.number().int().min(1).max(24),
    /** The most messages automations may send one customer in a day, across every rule. */
    customerDailyCap: z.coerce.number().int().min(1).max(10),
  })
  .refine((v) => v.sendUntilHour > v.sendFromHour, { path: ["sendUntilHour"], message: "The end hour must be after the start hour" });
export type AutomationControl = z.output<typeof automationControlSchema>;
export const DEFAULT_AUTOMATION_CONTROL: AutomationControl = { masterEnabled: false, paused: false, sendFromHour: 9, sendUntilHour: 20, customerDailyCap: 1 };

export const automationRuleInputSchema = z.object({ enabled: z.boolean().optional(), config: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).optional() });
export type AutomationRuleInput = z.infer<typeof automationRuleInputSchema>;

// ─── What the page shows ────────────────────────────────────────────────────

export type AutomationTriggerKind = "SCHEDULE" | "MANUAL" | "PREVIEW";
export type AutomationRunStatusValue = "RUNNING" | "DONE" | "FAILED";
export type AutomationOutcomeValue = "SENT" | "TASK" | "SKIPPED" | "FAILED" | "WOULD_ACT";

export interface AutomationRunRow {
  id: string;
  ruleKey: AutomationRuleKey | string;
  ruleTitle: string;
  trigger: AutomationTriggerKind;
  status: AutomationRunStatusValue;
  startedAt: string;
  finishedAt: string | null;
  considered: number;
  acted: number;
  skipped: number;
  failed: number;
  note: string | null;
  error: string | null;
  startedBy: string | null;
}

export interface AutomationActionRow {
  id: string;
  runId: string;
  ruleKey: string;
  ruleTitle: string;
  outcome: AutomationOutcomeValue;
  entityType: string;
  entityId: string;
  label: string;
  detail: string | null;
  at: string;
}

export interface AutomationRunDetail extends AutomationRunRow {
  actions: AutomationActionRow[];
}

export interface AutomationRuleState {
  def: AutomationRuleDef;
  enabled: boolean;
  config: AutomationConfig;
  lastRunAt: string | null;
  lastSummary: string | null;
  running: boolean;
  /** What the scheduler will do for this rule at its next pass, given the master switch, the pause and the sending hours. */
  scheduleState: "off" | "master_off" | "paused" | "waiting_hours" | "active";
}

export interface AutomationOverview {
  control: AutomationControl;
  scheduler: {
    /** The scheduler passes every 15 minutes while the server is running. */
    intervalMinutes: number;
    lastPassAt: string | null;
    nextPassAt: string | null;
    /** True during the hours customers may be messaged. */
    inSendingHours: boolean;
    nowIst: string;
  };
  rules: AutomationRuleState[];
}

export interface AutomationRunQuery {
  ruleKey?: string;
  trigger?: AutomationTriggerKind;
  page: number;
  pageSize: number;
}
export const automationRunQuerySchema = z.object({
  ruleKey: z.enum(AUTOMATION_RULE_KEYS).optional(),
  trigger: z.enum(["SCHEDULE", "MANUAL", "PREVIEW"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const automationActionQuerySchema = z.object({
  ruleKey: z.enum(AUTOMATION_RULE_KEYS).optional(),
  outcome: z.enum(["SENT", "TASK", "SKIPPED", "FAILED", "WOULD_ACT"]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
