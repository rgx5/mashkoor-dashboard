import { AutomationsService, inSendingHours, istHour } from "./automations.service";
import * as rules from "./automation-rules";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

jest.mock("./automation-rules", () => ({ RULE_EVALUATORS: {} }));
const evaluators = (rules as unknown as { RULE_EVALUATORS: Record<string, (ctx: Row) => Promise<Row[]>> }).RULE_EVALUATORS;

const actor = { id: "admin1", portal: "admin", role: "SUPER_ADMIN" } as never;
// 12:00 IST, inside the default sending hours (9 to 20); 06:30 UTC = 12:00 IST.
const NOON = new Date("2026-11-02T06:30:00Z");
// 02:00 IST: outside them.
const NIGHT = new Date("2026-11-01T20:30:00Z");

function build() {
  const settings = new Map<string, unknown>();
  const rulesRows = new Map<string, Row>();
  const runs: Row[] = [];
  const actions: Row[] = [];
  const audits: string[] = [];
  let n = 0;
  const prisma = {
    setting: { findUnique: async ({ where }: Row) => (settings.has(where.key) ? { value: settings.get(where.key) } : null), upsert: async ({ where, create }: Row) => (settings.set(where.key, create.value), {}) },
    automationRule: {
      findUnique: async ({ where }: Row) => rulesRows.get(where.key) ?? null,
      findMany: async ({ where }: Row = {}) => [...rulesRows.values()].filter((r) => !where?.enabled || r.enabled),
      upsert: async ({ where, create, update }: Row) => {
        const row = rulesRows.get(where.key);
        rulesRows.set(where.key, row ? { ...row, ...update } : { enabled: false, config: {}, ...create });
        return rulesRows.get(where.key);
      },
    },
    automationRun: {
      create: async ({ data }: Row) => {
        const r = { id: `run${++n}`, status: "RUNNING", finishedAt: null, considered: 0, acted: 0, skipped: 0, failed: 0, note: null, error: null, ...data };
        runs.push(r);
        return r;
      },
      update: async ({ where, data }: Row) => Object.assign(runs.find((r) => r.id === where.id)!, data),
      delete: async ({ where }: Row) => void runs.splice(runs.findIndex((r) => r.id === where.id), 1),
      deleteMany: async () => ({ count: 0 }),
      updateMany: async () => ({ count: 0 }),
      findUnique: async ({ where }: Row) => {
        const r = runs.find((x) => x.id === where.id);
        return r ? { ...r, actions: actions.filter((a) => a.runId === r.id).map((a, i) => ({ id: `a${i}`, ...a })) } : null;
      },
    },
    automationAction: {
      create: async ({ data }: Row) => (actions.push(data), data),
      findFirst: async ({ where }: Row) => actions.find((a) => a.ruleKey === where.ruleKey && a.dedupeKey === where.dedupeKey && ["SENT", "TASK"].includes(a.outcome)) ?? null,
      count: async ({ where }: Row) => actions.filter((a) => a.customerKey === where.customerKey && a.outcome === "SENT" && a.at >= where.at.gte).length,
    },
    user: { findMany: async () => [{ id: "admin1", name: "Admin" }] },
  };
  // Only one copy here, so every claim succeeds; the real thing is tested on a database.
  const leases = { runExclusive: async (_name: string, job: () => Promise<unknown>) => ({ ran: true, value: await job() }), held: async () => [] };
  const service = new AutomationsService(prisma as never, { get: () => "development" } as never, {} as never, { record: async ({ action }: Row) => void audits.push(action) } as never, leases as never, {} as never);
  return { service, settings, rulesRows, runs, actions, audits };
}

const candidate = (id: string, over: Row = {}) => ({
  entityType: "Itinerary",
  entityId: id,
  label: `QT-${id}`,
  dedupeKey: `k:${id}`,
  customerKey: `c:${id}`,
  kind: "SENT",
  describe: `Email about ${id}`,
  act: jest.fn(async () => `Emailed ${id}`),
  ...over,
});
const turnOn = async (s: ReturnType<typeof build>, key = "proposal_nudge") => {
  await s.service.saveControl(actor, { masterEnabled: true, paused: false, sendFromHour: 9, sendUntilHour: 20, customerDailyCap: 1 });
  await s.service.saveRule(actor, key, { enabled: true });
};

describe("everything starts off", () => {
  it("has the master switch and every rule off, so nothing runs by itself", async () => {
    const s = build();
    const o = await s.service.overview(NOON);
    expect(o.control).toMatchObject({ masterEnabled: false, paused: false, customerDailyCap: 1 });
    expect(o.rules).toHaveLength(6);
    expect(o.rules.every((r) => !r.enabled && r.scheduleState === "off")).toBe(true);
    const act = jest.fn();
    evaluators.proposal_nudge = async () => [candidate("1", { act })];
    await s.service.tick(NOON);
    expect(act).not.toHaveBeenCalled();
    expect(s.runs).toHaveLength(0);
  });

  it("refuses a real run while the master switch is off, but a preview always works", async () => {
    const s = build();
    evaluators.proposal_nudge = async () => [candidate("1")];
    await expect(s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON })).rejects.toThrow(/switched off/);
    const preview = await s.service.run("proposal_nudge", "PREVIEW", { actor, now: NOON });
    expect(preview.actions).toHaveLength(1);
  });
});

describe("a preview", () => {
  it("lists what would happen, does nothing, and remembers nothing", async () => {
    const s = build();
    await turnOn(s);
    const act = jest.fn(async () => "x");
    evaluators.proposal_nudge = async () => [candidate("1", { act }), candidate("2", { act })];
    const run = await s.service.run("proposal_nudge", "PREVIEW", { actor, now: NOON });
    expect(act).not.toHaveBeenCalled();
    expect(run).toMatchObject({ trigger: "PREVIEW", considered: 2, acted: 2 });
    expect(run.actions.map((a) => [a.outcome, a.detail])).toEqual([["WOULD_ACT", "Email about 1"], ["WOULD_ACT", "Email about 2"]]);
    // A real run afterwards still acts on both: the preview left no memory.
    const real = await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    expect(act).toHaveBeenCalledTimes(2);
    expect(real.acted).toBe(2);
  });

  it("doesn't count as a run of the rule (its last-run time stays as it was)", async () => {
    const s = build();
    await turnOn(s);
    evaluators.proposal_nudge = async () => [candidate("1")];
    await s.service.run("proposal_nudge", "PREVIEW", { actor, now: NOON });
    expect((await s.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!.lastRunAt).toBeNull();
  });
});

describe("running", () => {
  it("does the work, records each action with what happened, and a summary on the rule", async () => {
    const s = build();
    await turnOn(s);
    evaluators.proposal_nudge = async () => [candidate("1"), candidate("2", { skipReason: "No email address on file" }), candidate("3", { act: jest.fn(async () => { throw new Error("SMTP down"); }) })];
    const run = await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    expect(run).toMatchObject({ status: "DONE", considered: 3, acted: 1, skipped: 1, failed: 1, trigger: "MANUAL", startedBy: "Admin" });
    expect(run.actions.map((a) => [a.label, a.outcome, a.detail])).toEqual([["QT-1", "SENT", "Emailed 1"], ["QT-2", "SKIPPED", "No email address on file"], ["QT-3", "FAILED", "SMTP down"]]);
    const rule = (await s.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!;
    expect(rule.lastSummary).toBe("Acted on 1 of 3, 1 skipped, 1 failed");
    expect(s.audits).toContain("automations.run_now");
  });

  it("never does the same thing twice, however often it runs", async () => {
    const s = build();
    await turnOn(s);
    const act = jest.fn(async () => "ok");
    evaluators.proposal_nudge = async () => [candidate("1", { act })];
    await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    const again = await s.service.run("proposal_nudge", "MANUAL", { actor, now: new Date(NOON.getTime() + 3_600_000) });
    expect(act).toHaveBeenCalledTimes(1);
    expect(again).toMatchObject({ acted: 0, skipped: 1 });
    expect(again.actions[0]).toMatchObject({ outcome: "SKIPPED", detail: "Already done before" });
  });

  it("retries something that failed, since a failure isn't remembered as done", async () => {
    const s = build();
    await turnOn(s);
    let fail = true;
    const act = jest.fn(async () => {
      if (fail) throw new Error("down");
      return "ok";
    });
    evaluators.proposal_nudge = async () => [candidate("1", { act })];
    await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    fail = false;
    expect((await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON })).acted).toBe(1);
  });

  it("keeps a customer to the daily limit across every rule", async () => {
    const s = build();
    await turnOn(s);
    evaluators.proposal_nudge = async () => [candidate("1", { customerKey: "c:same" }), candidate("2", { customerKey: "c:same" })];
    const run = await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    expect(run).toMatchObject({ acted: 1, skipped: 1 });
    expect(run.actions[1]!.detail).toMatch(/already had 1 automated message.*limit 1/);
    // Raising the limit lets the second one through next time.
    await s.service.saveControl(actor, { masterEnabled: true, paused: false, sendFromHour: 9, sendUntilHour: 20, customerDailyCap: 2 });
    expect((await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON })).acted).toBe(1);
  });

  it("does not run twice at once", async () => {
    const s = build();
    await turnOn(s);
    let release!: () => void;
    evaluators.proposal_nudge = () => new Promise((resolve) => (release = () => resolve([])));
    const first = s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    await new Promise((r) => setTimeout(r, 10));
    expect((await s.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!.running).toBe(true);
    await expect(s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON })).rejects.toThrow(/running right now/);
    release();
    await first;
    expect((await s.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!.running).toBe(false);
  });

  it("stops between records when paused part-way", async () => {
    const s = build();
    await turnOn(s);
    const second = jest.fn(async () => "x");
    evaluators.proposal_nudge = async () => [
      candidate("1", { act: jest.fn(async () => { await s.service.saveControl(actor, { masterEnabled: true, paused: true, sendFromHour: 9, sendUntilHour: 20, customerDailyCap: 1 }); return "ok"; }) }),
      candidate("2", { act: second }),
    ];
    const run = await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    expect(second).not.toHaveBeenCalled();
    expect(run.note).toMatch(/paused or switched off/);
  });

  it("records a rule that blows up as a failed run, and frees it to run again", async () => {
    const s = build();
    await turnOn(s);
    evaluators.proposal_nudge = async () => {
      throw new Error("database gone");
    };
    const run = await s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON });
    expect(run).toMatchObject({ status: "FAILED", error: "database gone" });
    evaluators.proposal_nudge = async () => [];
    await expect(s.service.run("proposal_nudge", "MANUAL", { actor, now: NOON })).resolves.toBeDefined();
  });
});

describe("the scheduler pass", () => {
  it("runs only the rules that are on, and is silent when there is nothing to do", async () => {
    const s = build();
    await turnOn(s);
    const other = jest.fn(async () => []);
    evaluators.lead_stale = other;
    evaluators.proposal_nudge = async () => [];
    await s.service.tick(NOON);
    expect(other).not.toHaveBeenCalled(); // switched off
    expect(s.runs).toHaveLength(0); // an idle check leaves no history entry...
    const rule = (await s.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!;
    expect(rule.lastSummary).toBe("Checked: nothing to do"); // ...but the rule still shows it was checked
    expect(rule.lastRunAt).toBe(NOON.toISOString());
    expect((await s.service.overview(NOON)).scheduler.lastPassAt).toBe(NOON.toISOString());
  });

  it("keeps a history entry when it acts, and logs only what it did, not every skip", async () => {
    const s = build();
    await turnOn(s);
    evaluators.proposal_nudge = async () => [candidate("1"), candidate("2", { skipReason: "No email address on file" })];
    await s.service.tick(NOON);
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0]).toMatchObject({ trigger: "SCHEDULE", acted: 1, skipped: 1 });
    expect(s.actions.map((a) => a.outcome)).toEqual(["SENT"]);
  });

  it("does nothing while paused or with the master switch off, whatever each rule says", async () => {
    const paused = build();
    await turnOn(paused);
    await paused.service.saveControl(actor, { masterEnabled: true, paused: true, sendFromHour: 9, sendUntilHour: 20, customerDailyCap: 1 });
    const act = jest.fn(async () => "x");
    evaluators.proposal_nudge = async () => [candidate("1", { act })];
    await paused.service.tick(NOON);
    expect(act).not.toHaveBeenCalled();
    const o = await paused.service.overview(NOON);
    expect(o.rules.find((r) => r.def.key === "proposal_nudge")!.scheduleState).toBe("paused");
    await expect(paused.service.run("proposal_nudge", "MANUAL", { actor, now: NOON })).rejects.toThrow(/paused/);

    const off = build();
    await turnOn(off);
    await off.service.saveControl(actor, { masterEnabled: false, paused: false, sendFromHour: 9, sendUntilHour: 20, customerDailyCap: 1 });
    await off.service.tick(NOON);
    expect(act).not.toHaveBeenCalled();
    expect((await off.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!.scheduleState).toBe("master_off");
  });
});

describe("sending hours", () => {
  it("tells the time in India and the window", () => {
    expect(istHour(NOON)).toBe(12);
    expect(istHour(NIGHT)).toBe(2);
    expect(inSendingHours({ sendFromHour: 9, sendUntilHour: 20 }, NOON)).toBe(true);
    expect(inSendingHours({ sendFromHour: 9, sendUntilHour: 20 }, NIGHT)).toBe(false);
    expect(inSendingHours({ sendFromHour: 9, sendUntilHour: 20 }, new Date("2026-11-02T14:30:00Z"))).toBe(false); // 20:00 sharp is already outside
  });

  it("holds back rules that message customers at night, while staff-only rules carry on", async () => {
    const s = build();
    await turnOn(s, "proposal_nudge");
    await s.service.saveRule(actor, "lead_stale", { enabled: true });
    const customerAct = jest.fn(async () => "x");
    const staffAct = jest.fn(async () => "task");
    evaluators.proposal_nudge = async () => [candidate("1", { act: customerAct })];
    evaluators.lead_stale = async () => [candidate("2", { act: staffAct, kind: "TASK" })];
    await s.service.tick(NIGHT);
    expect(customerAct).not.toHaveBeenCalled();
    expect(staffAct).toHaveBeenCalledTimes(1);
    const o = await s.service.overview(NIGHT);
    expect(o.rules.find((r) => r.def.key === "proposal_nudge")!.scheduleState).toBe("waiting_hours");
    expect(o.scheduler.inSendingHours).toBe(false);
    // The same customer message goes at noon.
    await s.service.tick(NOON);
    expect(customerAct).toHaveBeenCalledTimes(1);
  });

  it("explains a hand-started run at night instead of sending", async () => {
    const s = build();
    await turnOn(s);
    const act = jest.fn(async () => "x");
    evaluators.proposal_nudge = async () => [candidate("1", { act })];
    const run = await s.service.run("proposal_nudge", "MANUAL", { actor, now: NIGHT });
    expect(act).not.toHaveBeenCalled();
    expect(run.note).toMatch(/Outside the sending hours \(9:00 to 20:00 India time\)/);
  });
});

describe("changing options", () => {
  it("saves a rule's options within their limits and audits the change", async () => {
    const s = build();
    await s.service.saveRule(actor, "proposal_nudge", { enabled: true, config: { afterDays: 4, onlyIfOpened: true } });
    const rule = (await s.service.overview(NOON)).rules.find((r) => r.def.key === "proposal_nudge")!;
    expect(rule).toMatchObject({ enabled: true, config: { afterDays: 4, onlyIfOpened: true } });
    expect(s.audits).toEqual(["automations.rule_enabled"]);
    await s.service.saveRule(actor, "proposal_nudge", { config: { afterDays: 5 } });
    expect(s.audits.at(-1)).toBe("automations.rule_updated");
    await s.service.saveRule(actor, "proposal_nudge", { enabled: false });
    expect(s.audits.at(-1)).toBe("automations.rule_disabled");
  });

  it("rejects values outside the limits, naming the field, and an unknown rule", async () => {
    const s = build();
    await expect(s.service.saveRule(actor, "proposal_nudge", { config: { afterDays: 0 } })).rejects.toMatchObject({ status: 422, details: { fieldErrors: { afterDays: expect.stringContaining("1 to 30") } } });
    await expect(s.service.saveRule(actor, "proposal_expiring", { config: { notify: "carrier pigeon" } })).rejects.toMatchObject({ status: 422 });
    await expect(s.service.saveRule(actor, "nope", { enabled: true })).rejects.toMatchObject({ status: 404 });
  });

  it("rejects a sending window that ends before it starts", async () => {
    const s = build();
    await expect(s.service.saveControl(actor, { masterEnabled: true, paused: false, sendFromHour: 20, sendUntilHour: 9, customerDailyCap: 1 })).rejects.toBeDefined();
  });
});
