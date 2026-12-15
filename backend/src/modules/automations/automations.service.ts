import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  AUTOMATION_RULE_KEYS,
  AUTOMATION_RULES,
  automationControlSchema,
  DEFAULT_AUTOMATION_CONTROL,
  defaultAutomationConfig,
  parseAutomationConfig,
  type AutomationActionRow,
  type AutomationConfig,
  type AutomationControl,
  type AutomationOverview,
  type AutomationRuleInput,
  type AutomationRuleKey,
  type AutomationRuleState,
  type AutomationRunDetail,
  type AutomationRunRow,
  type AutomationTriggerKind,
  type Paginated,
} from "@mashkoor/shared";
import { AuditService } from "../../core/audit/audit.service";
import type { RequestUser } from "../../core/auth/request-user";
import { AppConfig } from "../../core/config/app-config.service";
import { AppError } from "../../core/http/app-error";
import { FieldEncryptionService } from "../../core/crypto/field-encryption.service";
import { LeaseService } from "../../core/jobs/lease.service";
import { MailService } from "../../core/mail/mail.service";
import { PrismaService } from "../../core/prisma/prisma.service";
import { RULE_EVALUATORS, type Candidate } from "./automation-rules";

const CONTROL_KEY = "automations.control";
/** Names of the claims that keep one run of a rule going at a time. */
const LEASE = "automation:";
const IST_OFFSET = 5.5 * 3_600_000;
/** How often the scheduler looks (JobsService ticks this often). */
export const PASS_MINUTES = 15;
const KEEP_DAYS = 90;
const isRule = (key: string): key is AutomationRuleKey => (AUTOMATION_RULE_KEYS as readonly string[]).includes(key);

/** The hour (0–23) it is in India. */
export const istHour = (now: Date) => new Date(now.getTime() + IST_OFFSET).getUTCHours();
export const inSendingHours = (control: Pick<AutomationControl, "sendFromHour" | "sendUntilHour">, now: Date) => {
  const h = istHour(now);
  return h >= control.sendFromHour && h < control.sendUntilHour;
};

/**
 * The automations. A fixed set of rules, each switched OFF until an administrator turns it on, all behind a master switch and a pause.
 * Every pass is recorded (what ran, when, what it did to which record and why), a preview shows what a rule would do without doing it,
 * and "run now" runs one by hand. A rule remembers what it has done (`dedupeKey`) so it never repeats itself, even after downtime, and
 * messages to customers keep to the sending hours and a daily limit per customer.
 */
@Injectable()
export class AutomationsService implements OnModuleInit {
  private readonly logger = new Logger("Automations");
  private control: AutomationControl = DEFAULT_AUTOMATION_CONTROL;
  private controlLoaded = false;
  private readonly running = new Set<string>();
  private lastPassAt: Date | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly leases: LeaseService,
    private readonly fields: FieldEncryptionService,
  ) {}

  /** A run that was in progress when the server stopped can never finish: say so, rather than showing "running" forever. */
  async onModuleInit() {
    if (this.config.get("NODE_ENV") === "test") return;
    await this.leases
      .held(LEASE)
      .then((busy) =>
        // Runs another copy of the API is working on right now are left alone.
        this.prisma.automationRun.updateMany({
          where: { status: "RUNNING", ruleKey: { notIn: busy.map((name) => name.slice(LEASE.length)) } },
          data: { status: "FAILED", finishedAt: new Date(), error: "Interrupted: the server restarted while this was running" },
        }),
      )
      .catch((error) => this.logger.warn(`Could not clean up interrupted runs: ${error instanceof Error ? error.message : error}`));
  }

  // ─── Switches ─────────────────────────────────────────────────────────────

  async getControl(): Promise<AutomationControl> {
    if (!this.controlLoaded) {
      const row = await this.prisma.setting.findUnique({ where: { key: CONTROL_KEY } });
      const parsed = automationControlSchema.safeParse({ ...DEFAULT_AUTOMATION_CONTROL, ...((row?.value as object) ?? {}) });
      this.control = parsed.success ? parsed.data : DEFAULT_AUTOMATION_CONTROL;
      this.controlLoaded = true;
    }
    return this.control;
  }

  async saveControl(actor: RequestUser, raw: unknown): Promise<AutomationOverview> {
    const before = await this.getControl();
    const next = automationControlSchema.parse(raw);
    await this.prisma.setting.upsert({ where: { key: CONTROL_KEY }, create: { key: CONTROL_KEY, value: next as unknown as Prisma.InputJsonValue, updatedById: actor.id }, update: { value: next as unknown as Prisma.InputJsonValue, updatedById: actor.id } });
    this.control = next; // a running pass sees a pause straight away
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "automations.control_updated", entityType: "Setting", entityId: CONTROL_KEY, before, after: next });
    return this.overview();
  }

  async saveRule(actor: RequestUser, key: string, input: AutomationRuleInput): Promise<AutomationOverview> {
    if (!isRule(key)) throw AppError.notFound("Automation");
    const row = await this.prisma.automationRule.findUnique({ where: { key } });
    const merged = { ...defaultAutomationConfig(key), ...((row?.config as AutomationConfig) ?? {}), ...(input.config ?? {}) };
    const parsed = parseAutomationConfig(key, merged);
    if (!parsed.ok) throw new AppError(422, "VALIDATION_FAILED", "Please check the highlighted fields", { fieldErrors: parsed.errors });
    const enabled = input.enabled ?? row?.enabled ?? false;
    const config = parsed.config as unknown as Prisma.InputJsonValue;
    await this.prisma.automationRule.upsert({ where: { key }, create: { key, enabled, config, updatedById: actor.id }, update: { enabled, config, updatedById: actor.id } });
    await this.audit.record({
      actorId: actor.id,
      portal: actor.portal,
      action: row?.enabled !== enabled ? (enabled ? "automations.rule_enabled" : "automations.rule_disabled") : "automations.rule_updated",
      entityType: "AutomationRule",
      entityId: key,
      before: row ? { enabled: row.enabled, config: row.config } : null,
      after: { enabled, config: parsed.config },
    });
    return this.overview();
  }

  // ─── What the page shows ──────────────────────────────────────────────────

  async overview(now = new Date()): Promise<AutomationOverview> {
    const control = await this.getControl();
    const rows = new Map((await this.prisma.automationRule.findMany()).map((r) => [r.key, r]));
    const hours = inSendingHours(control, now);
    const rules: AutomationRuleState[] = AUTOMATION_RULE_KEYS.map((key) => {
      const def = AUTOMATION_RULES[key];
      const row = rows.get(key);
      const enabled = row?.enabled ?? false;
      return {
        def,
        enabled,
        config: { ...defaultAutomationConfig(key), ...((row?.config as AutomationConfig) ?? {}) },
        lastRunAt: row?.lastRunAt?.toISOString() ?? null,
        lastSummary: row?.lastSummary ?? null,
        running: this.running.has(key),
        scheduleState: !enabled ? "off" : !control.masterEnabled ? "master_off" : control.paused ? "paused" : def.contactsCustomer && !hours ? "waiting_hours" : "active",
      };
    });
    const ist = new Date(now.getTime() + IST_OFFSET);
    return {
      control,
      scheduler: {
        intervalMinutes: PASS_MINUTES,
        lastPassAt: this.lastPassAt?.toISOString() ?? null,
        nextPassAt: this.lastPassAt ? new Date(this.lastPassAt.getTime() + PASS_MINUTES * 60_000).toISOString() : null,
        inSendingHours: hours,
        nowIst: ist.toISOString().replace("T", " ").slice(0, 16),
      },
      rules,
    };
  }

  async listRuns(query: { ruleKey?: string; trigger?: AutomationTriggerKind; page: number; pageSize: number }): Promise<Paginated<AutomationRunRow>> {
    const where: Prisma.AutomationRunWhereInput = { ...(query.ruleKey ? { ruleKey: query.ruleKey } : {}), ...(query.trigger ? { trigger: query.trigger } : {}) };
    const [total, rows] = await Promise.all([
      this.prisma.automationRun.count({ where }),
      this.prisma.automationRun.findMany({ where, orderBy: { startedAt: "desc" }, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ]);
    const users = await this.userNames(rows.map((r) => r.startedById));
    return { data: rows.map((r) => this.toRun(r, users)), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  async getRun(id: string): Promise<AutomationRunDetail> {
    const run = await this.prisma.automationRun.findUnique({ where: { id }, include: { actions: { orderBy: { at: "asc" }, take: 500 } } });
    if (!run) throw AppError.notFound("Run");
    const users = await this.userNames([run.startedById]);
    return { ...this.toRun(run, users), actions: run.actions.map((a) => this.toAction(a)) };
  }

  async listActions(query: { ruleKey?: string; outcome?: string; page: number; pageSize: number }): Promise<Paginated<AutomationActionRow>> {
    const where: Prisma.AutomationActionWhereInput = { ...(query.ruleKey ? { ruleKey: query.ruleKey } : {}), ...(query.outcome ? { outcome: query.outcome as AutomationActionRow["outcome"] } : {}) };
    const [total, rows] = await Promise.all([
      this.prisma.automationAction.count({ where }),
      this.prisma.automationAction.findMany({ where, orderBy: { at: "desc" }, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ]);
    return { data: rows.map((a) => this.toAction(a)), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  // ─── Running ──────────────────────────────────────────────────────────────

  /** Called by the job scheduler every pass. Runs each rule that is on, unless the master switch is off, everything is paused, or customers can't be messaged right now. */
  async tick(now = new Date()) {
    this.lastPassAt = now;
    const control = await this.getControl();
    await this.prisma.automationRun.deleteMany({ where: { startedAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } } });
    if (!control.masterEnabled || control.paused) return;
    const enabled = new Set((await this.prisma.automationRule.findMany({ where: { enabled: true }, select: { key: true } })).map((r) => r.key));
    for (const key of AUTOMATION_RULE_KEYS) {
      if (!enabled.has(key)) continue;
      if (AUTOMATION_RULES[key].contactsCustomer && !inSendingHours(control, now)) continue;
      try {
        await this.run(key, "SCHEDULE", { now });
      } catch (error) {
        this.logger.error(`Automation ${key} failed: ${error instanceof Error ? error.message : error}`);
      }
    }
  }

  /** Runs one rule. `PREVIEW` lists what it would do and changes nothing; `MANUAL` is "Run now"; `SCHEDULE` is the scheduler. */
  async run(key: string, trigger: AutomationTriggerKind, options: { actor?: RequestUser; now?: Date } = {}): Promise<AutomationRunDetail> {
    if (!isRule(key)) throw AppError.notFound("Automation");
    // One run of a rule at a time, across every copy of the API.
    const result = await this.leases.runExclusive(`${LEASE}${key}`, () => this.execute(key, trigger, options));
    if (!result.ran) throw AppError.conflict("This automation is running right now. Try again in a moment.");
    return result.value;
  }

  private async execute(key: AutomationRuleKey, trigger: AutomationTriggerKind, options: { actor?: RequestUser; now?: Date }): Promise<AutomationRunDetail> {
    const def = AUTOMATION_RULES[key];
    const now = options.now ?? new Date();
    const control = await this.getControl();
    if (trigger !== "PREVIEW") {
      if (!control.masterEnabled) throw AppError.conflict("Automations are switched off. Turn on the master switch first, or use Preview to see what would happen.");
      if (control.paused) throw AppError.conflict("Automations are paused. Resume them first, or use Preview.");
    }
    if (this.running.has(key)) throw AppError.conflict("This automation is running right now. Try again in a moment.");

    const row = await this.prisma.automationRule.findUnique({ where: { key } });
    const cfg = { ...defaultAutomationConfig(key), ...((row?.config as AutomationConfig) ?? {}) };
    const run = await this.prisma.automationRun.create({ data: { ruleKey: key, trigger, startedById: options.actor?.id ?? null, startedAt: now } });
    this.running.add(key);
    const counts = { considered: 0, acted: 0, skipped: 0, failed: 0 };
    let note: string | null = null;
    let error: string | null = null;
    try {
      if (trigger !== "PREVIEW" && def.contactsCustomer && !inSendingHours(control, now)) {
        note = `Outside the sending hours (${control.sendFromHour}:00 to ${control.sendUntilHour}:00 India time), so nothing was sent.`;
      } else {
        const candidates = await RULE_EVALUATORS[key]({ prisma: this.prisma, mail: this.mail, config: this.config, now, cfg, decrypt: (stored) => this.fields.decrypt(stored) });
        for (const candidate of candidates) {
          counts.considered++;
          // A pause or the master switch being turned off stops a pass between records.
          if (trigger !== "PREVIEW" && (this.control.paused || !this.control.masterEnabled)) {
            note = "Stopped part-way: automations were paused or switched off.";
            break;
          }
          await this.handle(key, def.contactsCustomer, run.id, trigger, candidate, now, counts);
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message.slice(0, 500) : String(e);
      this.logger.error(`Automation ${key} (${trigger}) failed: ${error}`);
    } finally {
      this.running.delete(key);
    }

    const summary = this.summary(trigger, counts, note, error);
    const idle = trigger === "SCHEDULE" && !error && counts.acted === 0 && counts.failed === 0;
    if (idle) await this.prisma.automationRun.delete({ where: { id: run.id } }); // a quiet check isn't worth a history entry; "last checked" still updates
    else await this.prisma.automationRun.update({ where: { id: run.id }, data: { status: error ? "FAILED" : "DONE", finishedAt: new Date(), ...counts, note, error } });
    if (trigger !== "PREVIEW") await this.prisma.automationRule.upsert({ where: { key }, create: { key, lastRunAt: now, lastSummary: summary }, update: { lastRunAt: now, lastSummary: summary } });
    if (trigger === "MANUAL") await this.audit.record({ actorId: options.actor?.id, portal: options.actor?.portal, action: "automations.run_now", entityType: "AutomationRule", entityId: key, after: { ...counts, note } });
    return idle ? { ...this.toRun({ ...run, status: "DONE", finishedAt: new Date(), ...counts, note, error }, new Map()), actions: [] } : this.getRun(run.id);
  }

  /** Decides what happens to one candidate: skip it, preview it, or do it, and records why. */
  private async handle(key: AutomationRuleKey, contactsCustomer: boolean, runId: string, trigger: AutomationTriggerKind, c: Candidate, now: Date, counts: { acted: number; skipped: number; failed: number }) {
    const log = (outcome: "SENT" | "TASK" | "SKIPPED" | "FAILED" | "WOULD_ACT", detail: string | null, remember = false) =>
      // Quiet "already done" skips on a scheduled pass would fill the log every 15 minutes, so only passes a person asked for keep them.
      outcome === "SKIPPED" && trigger === "SCHEDULE"
        ? undefined
        : this.prisma.automationAction.create({ data: { runId, ruleKey: key, outcome, entityType: c.entityType, entityId: c.entityId, label: c.label, detail, dedupeKey: remember ? c.dedupeKey : null, customerKey: remember && outcome === "SENT" ? (c.customerKey ?? null) : null, at: now } });

    const done = await this.prisma.automationAction.findFirst({ where: { ruleKey: key, dedupeKey: c.dedupeKey, outcome: { in: ["SENT", "TASK"] } }, select: { id: true } });
    if (done) {
      counts.skipped++;
      await log("SKIPPED", "Already done before");
      return;
    }
    if (c.skipReason) {
      counts.skipped++;
      await log("SKIPPED", c.skipReason);
      return;
    }
    if (contactsCustomer && c.customerKey) {
      const cap = this.control.customerDailyCap;
      const sent = await this.prisma.automationAction.count({ where: { customerKey: c.customerKey, outcome: "SENT", at: { gte: new Date(now.getTime() - 86_400_000) } } });
      if (sent >= cap) {
        counts.skipped++;
        await log("SKIPPED", `This customer already had ${sent} automated message${sent === 1 ? "" : "s"} in the last 24 hours (limit ${cap})`);
        return;
      }
    }
    if (trigger === "PREVIEW") {
      counts.acted++;
      await log("WOULD_ACT", c.describe);
      return;
    }
    try {
      const detail = (await c.act()) ?? null;
      counts.acted++;
      await log(c.kind, detail, true);
    } catch (e) {
      counts.failed++;
      await log("FAILED", e instanceof Error ? e.message.slice(0, 300) : "It could not be done");
    }
  }

  private summary(trigger: AutomationTriggerKind, c: { considered: number; acted: number; skipped: number; failed: number }, note: string | null, error: string | null) {
    if (error) return `Failed: ${error}`;
    if (note) return note;
    if (c.considered === 0) return "Checked: nothing to do";
    const verb = trigger === "PREVIEW" ? "Would act on" : "Acted on";
    return `${verb} ${c.acted} of ${c.considered}${c.skipped ? `, ${c.skipped} skipped` : ""}${c.failed ? `, ${c.failed} failed` : ""}`;
  }

  // ─── Shapes ───────────────────────────────────────────────────────────────

  private async userNames(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
    const users = wanted.length ? await this.prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true } }) : [];
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private toRun(r: { id: string; ruleKey: string; trigger: string; status: string; startedAt: Date; finishedAt: Date | null; considered: number; acted: number; skipped: number; failed: number; note: string | null; error: string | null; startedById: string | null }, users: Map<string, string>): AutomationRunRow {
    return {
      id: r.id,
      ruleKey: r.ruleKey,
      ruleTitle: isRule(r.ruleKey) ? AUTOMATION_RULES[r.ruleKey].title : r.ruleKey,
      trigger: r.trigger as AutomationRunRow["trigger"],
      status: r.status as AutomationRunRow["status"],
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      considered: r.considered,
      acted: r.acted,
      skipped: r.skipped,
      failed: r.failed,
      note: r.note,
      error: r.error,
      startedBy: r.startedById ? (users.get(r.startedById) ?? null) : null,
    };
  }

  private toAction(a: { id: string; runId: string; ruleKey: string; outcome: string; entityType: string; entityId: string; label: string; detail: string | null; at: Date }): AutomationActionRow {
    return { id: a.id, runId: a.runId, ruleKey: a.ruleKey, ruleTitle: isRule(a.ruleKey) ? AUTOMATION_RULES[a.ruleKey].title : a.ruleKey, outcome: a.outcome as AutomationActionRow["outcome"], entityType: a.entityType, entityId: a.entityId, label: a.label, detail: a.detail, at: a.at.toISOString() };
  }
}
