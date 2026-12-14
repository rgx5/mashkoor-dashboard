import { defaultAutomationConfig } from "@mashkoor/shared";
import { RULE_EVALUATORS, type RuleContext } from "./automation-rules";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = new Date("2026-11-02T06:30:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

function ctx(data: Row, cfg: Row = {}, key = "deposit_reminder") {
  const mails: Row[] = [];
  const staffMails: Row[] = [];
  const tasks: Row[] = [];
  const it = (id: string) => (data.itineraries ?? []).find((i: Row) => i.id === id);
  const prisma = {
    paymentLink: {
      findMany: async ({ where }: Row) => (data.links ?? []).filter((l: Row) => (where.status?.in ? where.status.in.includes(l.status) : where.status ? l.status === where.status : true) && (where.itineraryId?.in ? where.itineraryId.in.includes(l.itineraryId) : true) && (where.expiresAt?.gt ? l.expiresAt > where.expiresAt.gt : true) && (where.expiresAt?.lte ? l.expiresAt <= where.expiresAt.lte && l.expiresAt >= where.expiresAt.gte : true)),
    },
    itinerary: {
      findMany: async ({ where }: Row) => (where.id?.in ? where.id.in.map(it).filter(Boolean) : (data.itineraries ?? []).filter((i: Row) => i.status === where.status && !i.archivedAt && !i.declinedAt && !i.changesRequestedAt && (!where.sharedAt || i.sharedAt <= where.sharedAt.lte) && (!where.validUntil || (where.validUntil.gt ? i.validUntil > where.validUntil.gt && i.validUntil <= where.validUntil.lte : true)) && (!where.viewCount || i.viewCount > 0))),
    },
    customer: { findUnique: async ({ where }: Row) => (data.customers ?? {})[where.id] ?? null },
    lead: {
      findUnique: async ({ where }: Row) => (data.leads ?? []).find((l: Row) => l.id === where.id) ?? null,
      findMany: async ({ where }: Row) => (data.leads ?? []).filter((l: Row) => (where.stage?.in ? where.stage.in.includes(l.stage) : l.stage === where.stage) && (where.ownerId?.not === null ? l.ownerId : true) && (where.lastContactedAt === null ? l.lastContactedAt === null : true) && (where.createdAt?.lte ? l.createdAt <= where.createdAt.lte : true)),
    },
    user: { findFirst: async ({ where }: Row) => (data.users ?? []).find((u: Row) => u.id === where.id) ?? null },
    task: { count: async () => data.openTasks ?? 0, create: async ({ data: d }: Row) => void tasks.push(d) },
  };
  const context = {
    prisma,
    mail: { send: async (m: Row) => void mails.push(m), sendToStaff: async (_r: string[], b: () => Row) => void staffMails.push(b()) },
    config: { get: () => "https://app.test" },
    now: NOW,
    cfg: { ...defaultAutomationConfig(key as never), ...cfg },
  } as unknown as RuleContext;
  return { context, mails, staffMails, tasks };
}

const customers = { c1: { fullName: "Asha Patil", email: "asha@example.com" }, c2: { fullName: "No Email", email: null } };
const itinerary = (over: Row = {}) => ({ id: "it1", refNo: "QT-1", title: "Umrah", customerId: "c1", leadId: null, ownerId: "u1", archivedAt: null, declinedAt: null, changesRequestedAt: null, status: "SHARED", shareToken: "tok", sharedAt: ago(3 * DAY), validUntil: ahead(5 * DAY), viewCount: 1, totalPrice: 80_000, ...over });
const link = (over: Row = {}) => ({ id: "pl1", itineraryId: "it1", status: "ACTIVE", amount: 20_000, token: "paytok", createdAt: ago(30 * HOUR), expiresAt: ahead(40 * HOUR), ...over });
const users = [{ id: "u1", name: "Priya", email: "priya@x.in" }];

describe("unpaid deposit reminder", () => {
  const run = async (data: Row, cfg: Row = {}) => {
    const c = ctx({ customers, users, itineraries: [itinerary({ title: "Umrah" })], ...data }, cfg);
    return { ...c, found: await RULE_EVALUATORS.deposit_reminder(c.context) };
  };

  it("does nothing for a link that is too new, and is not near expiry", async () => {
    expect((await run({ links: [link({ createdAt: ago(5 * HOUR) })] })).found).toHaveLength(0);
  });

  it("sends the first reminder once the link is old enough (24 hours by default)", async () => {
    const { found, mails } = await run({ links: [link({ createdAt: ago(25 * HOUR) })] });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ dedupeKey: "first:pl1", kind: "SENT", customerKey: "c:c1", skipReason: undefined });
    await found[0]!.act();
    expect(mails[0]).toMatchObject({ to: "asha@example.com", event: "automation.deposit_reminder" });
    expect(mails[0].text).toContain("/pay/paytok");
  });

  it("sends the last one in the final hours before expiry, instead of the first", async () => {
    const { found } = await run({ links: [link({ createdAt: ago(60 * HOUR), expiresAt: ahead(5 * HOUR) })] });
    expect(found).toHaveLength(1);
    expect(found[0]!.dedupeKey).toBe("last:pl1");
  });

  it("follows the options: a reminder set to 0 is off, a later delay waits longer", async () => {
    const aged = { links: [link({ createdAt: ago(25 * HOUR) })] };
    expect((await run(aged, { firstAfterHours: 0 })).found).toHaveLength(0);
    expect((await run(aged, { firstAfterHours: 48 })).found).toHaveLength(0);
    expect((await run({ links: [link({ createdAt: ago(60 * HOUR), expiresAt: ahead(5 * HOUR) })] }, { finalBeforeExpiryHours: 0, firstAfterHours: 0 })).found).toHaveLength(0);
  });

  it("skips, with the reason, when there is no email, the quotation is archived, or a deposit was already paid", async () => {
    const aged = link({ createdAt: ago(25 * HOUR) });
    expect((await run({ links: [aged], itineraries: [itinerary({ customerId: "c2" })] })).found[0]!.skipReason).toBe("No email address on file");
    expect((await run({ links: [aged], itineraries: [itinerary({ archivedAt: NOW })] })).found[0]!.skipReason).toBe("The quotation is archived");
    expect((await run({ links: [aged, link({ id: "pl2", status: "PAID" })] })).found[0]!.skipReason).toMatch(/already been paid/);
  });

  it("makes a task for the owner when a deposit link expired unpaid, and not when a newer link is waiting or it was paid", async () => {
    const expired = link({ status: "EXPIRED", expiresAt: ago(2 * HOUR) });
    const { found, tasks } = await run({ links: [expired] });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ dedupeKey: "expired:pl1", kind: "TASK" });
    await found[0]!.act();
    expect(tasks[0]).toMatchObject({ assigneeId: "u1", title: expect.stringContaining("Deposit not paid: QT-1") });
    expect((await run({ links: [expired, link({ id: "pl2" })] })).found.every((f) => !f.dedupeKey.startsWith("expired"))).toBe(true);
    expect((await run({ links: [expired, link({ id: "pl3", status: "PAID" })] })).found).toHaveLength(0);
    expect((await run({ links: [expired] }, { ownerOnExpiry: false })).found).toHaveLength(0);
  });

  it("ignores links that expired long ago", async () => {
    expect((await run({ links: [link({ status: "EXPIRED", expiresAt: ago(5 * DAY) })] })).found).toHaveLength(0);
  });
});

describe("unanswered proposal nudge", () => {
  const run = async (its: Row[], cfg: Row = {}) => {
    const c = ctx({ customers, users, itineraries: its }, cfg, "proposal_nudge");
    return { ...c, found: await RULE_EVALUATORS.proposal_nudge(c.context) };
  };

  it("nudges after the set days, once per share, naming the owner", async () => {
    expect((await run([itinerary({ sharedAt: ago(1 * DAY) })])).found).toHaveLength(0);
    const { found, mails } = await run([itinerary({ sharedAt: ago(3 * DAY) })]);
    expect(found).toHaveLength(1);
    expect(found[0]!.dedupeKey).toMatch(/^nudge:it1:\d+$/);
    await found[0]!.act();
    expect(mails[0]).toMatchObject({ to: "asha@example.com", event: "automation.proposal_nudge" });
    expect(mails[0].text).toContain("/i/tok");
    expect(mails[0].text).toContain("Priya");
  });

  it("starts over when the proposal is shared again", async () => {
    const a = (await run([itinerary({ sharedAt: ago(3 * DAY) })])).found[0]!.dedupeKey;
    const b = (await run([itinerary({ sharedAt: ago(2.5 * DAY) })])).found[0]!.dedupeKey;
    expect(a).not.toBe(b);
  });

  it("leaves out answered, declined, expired and archived proposals", async () => {
    for (const over of [{ declinedAt: ago(DAY) }, { changesRequestedAt: ago(DAY) }, { archivedAt: NOW }, { status: "ACCEPTED" }]) expect((await run([itinerary({ sharedAt: ago(3 * DAY), ...over })])).found).toHaveLength(0);
  });

  it("can be limited to customers who opened it", async () => {
    expect((await run([itinerary({ sharedAt: ago(3 * DAY), viewCount: 0 })], { onlyIfOpened: true })).found).toHaveLength(0);
    expect((await run([itinerary({ sharedAt: ago(3 * DAY), viewCount: 0 })], { onlyIfOpened: false })).found).toHaveLength(1);
  });

  it("skips someone with no email address", async () => {
    expect((await run([itinerary({ sharedAt: ago(3 * DAY), customerId: "c2" })])).found[0]!.skipReason).toBe("No email address on file");
  });
});

describe("proposal about to expire", () => {
  const run = async (its: Row[], cfg: Row = {}) => {
    const c = ctx({ customers, users, itineraries: its }, cfg, "proposal_expiring");
    return { ...c, found: await RULE_EVALUATORS.proposal_expiring(c.context) };
  };

  it("warns the owner inside the window, with a task by default", async () => {
    expect((await run([itinerary({ validUntil: ahead(3 * DAY) })])).found).toHaveLength(0);
    const { found, tasks, mails } = await run([itinerary({ validUntil: ahead(10 * HOUR) })]);
    expect(found).toHaveLength(1);
    await found[0]!.act();
    expect(tasks).toHaveLength(1);
    expect(mails).toHaveLength(0);
  });

  it("can email instead, or do both, and skips a quotation with no owner", async () => {
    const soon = itinerary({ validUntil: ahead(10 * HOUR) });
    const email = await run([soon], { notify: "email" });
    await email.found[0]!.act();
    expect(email.mails[0]).toMatchObject({ to: "priya@x.in" });
    expect(email.tasks).toHaveLength(0);
    const both = await run([soon], { notify: "both" });
    await both.found[0]!.act();
    expect(both.mails).toHaveLength(1);
    expect(both.tasks).toHaveLength(1);
    expect((await run([itinerary({ validUntil: ahead(10 * HOUR), ownerId: null })])).found[0]!.skipReason).toMatch(/no owner/);
  });
});

describe("lead nobody has contacted", () => {
  const lead = (over: Row = {}) => ({ id: "l1", refNo: "TVL-1", contactName: "Rahul", stage: "NEW", lastContactedAt: null, createdAt: ago(3 * HOUR), ownerId: "u1", customerId: null, ...over });
  const run = async (leads: Row[], cfg: Row = {}) => {
    const c = ctx({ users, leads }, cfg, "lead_no_contact");
    return { ...c, found: await RULE_EVALUATORS.lead_no_contact(c.context) };
  };

  it("alerts after the set hours, by email by default, once per lead", async () => {
    expect((await run([lead({ createdAt: ago(1 * HOUR) })])).found).toHaveLength(0);
    const { found, mails } = await run([lead()]);
    expect(found[0]).toMatchObject({ dedupeKey: "nocontact:l1", kind: "SENT" });
    await found[0]!.act();
    expect(mails[0]).toMatchObject({ to: "priya@x.in", event: "automation.lead_no_contact" });
  });

  it("makes a task when asked, and always emails the ops managers when there is no owner", async () => {
    const task = await run([lead()], { notify: "task" });
    await task.found[0]!.act();
    expect(task.tasks[0]).toMatchObject({ assigneeId: "u1", leadId: "l1" });
    const orphan = await run([lead({ ownerId: null })], { notify: "task" });
    await orphan.found[0]!.act();
    expect(orphan.staffMails).toHaveLength(1);
    expect(orphan.tasks).toHaveLength(0);
  });

  it("ignores leads that were contacted or have moved on", async () => {
    expect((await run([lead({ lastContactedAt: ago(HOUR) })])).found).toHaveLength(0);
    expect((await run([lead({ stage: "CONTACTED" })])).found).toHaveLength(0);
  });
});

describe("stale lead", () => {
  const lead = (over: Row = {}) => ({ id: "l1", refNo: "TVL-1", contactName: "Rahul", stage: "QUOTATION", lastContactedAt: ago(6 * DAY), stageChangedAt: ago(8 * DAY), createdAt: ago(10 * DAY), ownerId: "u1", customerId: null, ...over });
  const run = async (leads: Row[], cfg: Row = {}, extra: Row = {}) => {
    const c = ctx({ users, leads, ...extra }, cfg, "lead_stale");
    return { ...c, found: await RULE_EVALUATORS.lead_stale(c.context) };
  };

  it("makes a follow-up task when the last touch (contact or stage change) is old enough", async () => {
    const { found, tasks } = await run([lead()]);
    expect(found).toHaveLength(1);
    await found[0]!.act();
    expect(tasks[0]).toMatchObject({ assigneeId: "u1", leadId: "l1", title: expect.stringContaining("quiet for 6 days") });
    expect(tasks[0].dueAt.getTime()).toBe(NOW.getTime() + 24 * HOUR);
  });

  it("counts the most recent of contact, stage change and creation", async () => {
    expect((await run([lead({ stageChangedAt: ago(1 * DAY) })])).found).toHaveLength(0);
    expect((await run([lead({ lastContactedAt: ago(2 * DAY) })])).found).toHaveLength(0);
  });

  it("follows the options and skips a lead that already has an open task", async () => {
    expect((await run([lead()], { afterDays: 7 })).found).toHaveLength(0);
    expect((await run([lead()], {}, { openTasks: 1 })).found[0]!.skipReason).toBe("It already has an open task");
  });

  it("leaves out closed leads and leads with no owner", async () => {
    expect((await run([lead({ stage: "WON" })])).found).toHaveLength(0);
    expect((await run([lead({ ownerId: null })])).found).toHaveLength(0);
  });
});
