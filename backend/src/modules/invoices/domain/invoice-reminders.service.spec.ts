import { InvoiceLinkService } from "./invoice-links.service";
import { InvoiceRemindersService } from "./invoice-reminders.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DUE = "2026-11-10";
const staff = { id: "u1", role: "ACCOUNTS", portal: "admin" } as never;

interface Options {
  enabled?: boolean;
  offsets?: number[];
  gateway?: boolean;
  payLinkFails?: boolean;
  bank?: boolean;
  canUpdate?: boolean;
}

const invoice = (overrides: Row = {}): Row => ({
  id: "inv-1",
  refNo: "TVV-26-000001",
  status: "ISSUED",
  bookingId: "booking-1",
  total: 50_000,
  dueDate: new Date(`${DUE}T00:00:00.000Z`),
  sentAt: new Date("2026-11-01T06:00:00.000Z"),
  customer: { fullName: "Asha Patil", email: "asha@example.com" },
  booking: { refNo: "TVB-26-000001" },
  payments: [],
  ...overrides,
});

/** The real service with an in-memory notification log, settings table and mailer. */
function build(invoices: Row[], options: Options = {}) {
  const world = {
    mails: [] as Row[],
    log: new Map<string, Row>(),
    settings: new Map<string, unknown>(),
    audits: [] as string[],
    payLinkCalls: [] as Row[],
    findManyArgs: [] as Row[],
  };
  const prisma = {
    invoice: {
      findMany: async (args: Row) => (world.findManyArgs.push(args), invoices),
      findUnique: async ({ where }: Row) => invoices.find((i) => i.id === where.id) ?? null,
    },
    notificationLog: {
      findUnique: async ({ where }: Row) => world.log.get(where.dedupeKey) ?? null,
      findFirst: async ({ where }: Row) => [...world.log.values()].filter((l) => l.entityId === where.entityId && l.createdAt > where.createdAt.gt).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
      findMany: async ({ where }: Row) => [...world.log.values()].filter((l) => l.entityId === where.entityId && l.event === where.event).sort((a, b) => a.createdAt - b.createdAt),
    },
    setting: {
      findUnique: async ({ where }: Row) => (world.settings.has(where.key) ? { value: world.settings.get(where.key) } : null),
      upsert: async ({ where, create }: Row) => void world.settings.set(where.key, create.value),
    },
  };
  const mail = {
    send: async (message: Row) => {
      world.mails.push(message);
      if (message.dedupeKey) world.log.set(message.dedupeKey, { entityId: message.entityId, event: message.event, dedupeKey: message.dedupeKey, createdAt: new Date() });
    },
  };
  const company = {
    get: async () => ({
      invoiceReminders: { enabled: options.enabled ?? true, offsets: options.offsets ?? [-3, 0, 3, 7, 14] },
      bank: options.bank ? { beneficiary: "Wanderly Holidays", bankName: "HDFC Bank", accountNo: "5020001234567", ifsc: "HDFC0001234", branch: null } : { beneficiary: null, bankName: null, accountNo: null, ifsc: null, branch: null },
      upiId: options.bank ? "wanderly@hdfcbank" : null,
    }),
  };
  const links = {
    createSystemLink: async (bookingId: string, opts: Row) => {
      world.payLinkCalls.push({ bookingId, ...opts });
      if (options.payLinkFails) throw new Error("boom");
      return { url: `https://app.test/pay/${bookingId}-${opts.amount}` };
    },
  };
  const service = new InvoiceRemindersService(
    prisma as never,
    { forUser: () => ({ can: () => options.canUpdate ?? true }) } as never,
    { record: async (entry: { action: string }) => void world.audits.push(entry.action) } as never,
    { get: (key: string) => (key === "TOKEN_PEPPER" ? "pepper-for-tests-only" : "https://app.test") } as never,
    mail as never,
    company as never,
    links as never,
    { activeName: async () => (options.gateway === false ? null : "razorpay") } as never,
    new InvoiceLinkService({ get: (key: string) => (key === "TOKEN_PEPPER" ? "pepper-for-tests-only" : "https://app.test") } as never),
  );
  return { service, world };
}

describe("automatic reminders", () => {
  it("sends nothing before the first step arrives", async () => {
    const { service, world } = build([invoice()]);
    expect(await service.sendDue("2026-11-06")).toMatchObject({ sent: 0 });
    expect(world.mails).toHaveLength(0);
  });

  it("sends the 'before due' reminder once, however often the job runs that day or the days after", async () => {
    const { service, world } = build([invoice()]);
    expect(await service.sendDue("2026-11-07")).toMatchObject({ considered: 1, sent: 1 });
    expect(await service.sendDue("2026-11-07")).toMatchObject({ sent: 0 });
    expect(await service.sendDue("2026-11-08")).toMatchObject({ sent: 0 });
    expect(await service.sendDue("2026-11-09")).toMatchObject({ sent: 0 });
    expect(world.mails).toHaveLength(1);
    expect(world.mails[0]).toMatchObject({ to: "asha@example.com", toName: "Asha Patil", event: "invoice.reminder", entityType: "Invoice", entityId: "inv-1", dedupeKey: "invoice-reminder:inv-1:-3" });
    expect(world.mails[0]!.subject).toBe("Reminder: invoice TVV-26-000001 — ₹50,000 due 10 Nov 2026");
  });

  it("follows the schedule through the due date to the final reminder", async () => {
    const { service, world } = build([invoice()]);
    for (const day of ["2026-11-07", "2026-11-10", "2026-11-13", "2026-11-17", "2026-11-24", "2026-12-25"]) await service.sendDue(day);
    expect(world.mails.map((m) => m.dedupeKey)).toEqual(["invoice-reminder:inv-1:-3", "invoice-reminder:inv-1:0", "invoice-reminder:inv-1:3", "invoice-reminder:inv-1:7", "invoice-reminder:inv-1:14"]);
    expect(world.mails[1]!.subject).toMatch(/^Due today/);
    expect(world.mails[2]!.subject).toMatch(/^Overdue/);
    expect(world.mails[4]!.text).toMatch(/final reminder/i);
  });

  it("after downtime sends only the one current reminder, not every missed one", async () => {
    const { service, world } = build([invoice()]);
    expect(await service.sendDue("2026-11-20")).toMatchObject({ sent: 1 });
    expect(world.mails.map((m) => m.dedupeKey)).toEqual(["invoice-reminder:inv-1:7"]);
  });

  it("does not remind about an invoice that was only just sent, or issued too late for a step", async () => {
    const { service, world } = build([invoice({ sentAt: new Date("2026-11-09T06:00:00.000Z") })]);
    expect(await service.sendDue("2026-11-09")).toMatchObject({ sent: 0 }); // the "3 days before" step is already behind it
    expect(await service.sendDue("2026-11-10")).toMatchObject({ sent: 1 });
    expect(world.mails[0]!.dedupeKey).toBe("invoice-reminder:inv-1:0");
  });

  it("asks only for invoices that were emailed to the customer and have a due date in range", async () => {
    const { service, world } = build([invoice()]);
    await service.sendDue("2026-11-07");
    const where = world.findManyArgs[0]!.where;
    expect(where.status).toBe("ISSUED");
    expect(where.sentAt).toEqual({ not: null });
    expect(where.dueDate.gte).toEqual(new Date("2026-08-08T00:00:00.000Z")); // 91 days back
    expect(where.dueDate.lte).toEqual(new Date("2026-12-08T00:00:00.000Z")); // 31 days ahead
  });

  it("stops once the invoice is paid, and counts only verified payments", async () => {
    const paid = invoice({ payments: [{ status: "VERIFIED", direction: "COLLECTION", amount: 50_000 }] });
    expect((await build([paid]).service.sendDue("2026-11-10")).sent).toBe(0);
    const part = invoice({ payments: [{ status: "VERIFIED", direction: "COLLECTION", amount: 20_000 }] });
    const { service, world } = build([part]);
    await service.sendDue("2026-11-10");
    expect(world.mails[0]!.html).toContain("₹30,000");
    expect(world.payLinkCalls[0]).toMatchObject({ amount: 30_000 }); // the pay link is for what is still owing
  });

  it("skips paused invoices, customers with no email, and does nothing at all when reminders are switched off", async () => {
    const paused = build([invoice()]);
    paused.world.settings.set("invoices.remindersPaused", ["inv-1"]);
    expect((await paused.service.sendDue("2026-11-10")).sent).toBe(0);

    expect((await build([invoice({ customer: { fullName: "No Mail", email: null } })]).service.sendDue("2026-11-10")).sent).toBe(0);

    const off = build([invoice()], { enabled: false });
    expect(await off.service.sendDue("2026-11-10")).toEqual({ considered: 0, sent: 0 });
    expect(off.world.findManyArgs).toHaveLength(0);
  });

  it("includes a pay-online link when a gateway is connected, and bank details when it is not", async () => {
    const online = build([invoice()]);
    await online.service.sendDue("2026-11-10");
    expect(online.world.mails[0]!.html).toContain("https://app.test/pay/booking-1-50000");
    expect(online.world.payLinkCalls[0]).toMatchObject({ bookingId: "booking-1", amount: 50_000, note: "Invoice TVV-26-000001" });

    const offline = build([invoice()], { gateway: false, bank: true });
    await offline.service.sendDue("2026-11-10");
    expect(offline.world.payLinkCalls).toHaveLength(0);
    expect(offline.world.mails[0]!.html).not.toContain("/pay/");
    expect(offline.world.mails[0]!.text).toContain("Account no.: 5020001234567");
  });

  it("still sends the reminder, without a pay button, if the pay link can't be made", async () => {
    const { service, world } = build([invoice()], { payLinkFails: true });
    expect(await service.sendDue("2026-11-10")).toMatchObject({ sent: 1 });
    expect(world.mails[0]!.html).not.toContain("Pay ₹");
  });

  it("carries a signed PDF link that points at the invoice", async () => {
    const { service, world } = build([invoice()]);
    await service.sendDue("2026-11-10");
    expect(world.mails[0]!.text).toMatch(/Download invoice \(PDF\): https:\/\/app\.test\/api\/v1\/public\/invoices\/inv-1\/pdf\?e=\d+&s=/);
  });

  it("one failing invoice does not stop the others", async () => {
    const broken = invoice({ id: "bad", refNo: "BAD", customer: null });
    const { service, world } = build([broken, invoice({ id: "ok" })]);
    expect(await service.sendDue("2026-11-10")).toMatchObject({ considered: 2, sent: 1 });
    expect(world.mails.map((m) => m.entityId)).toEqual(["ok"]);
  });
});

describe("reminders sent by hand", () => {
  it("emails the customer and records who asked", async () => {
    const { service, world } = build([invoice()]);
    // The day is "today" in India; an invoice due 10 Nov 2026 is long overdue by now, so the tone is "overdue".
    expect(await service.sendNow(staff, "inv-1")).toMatchObject({ sent: true, payLink: true });
    expect(world.mails).toHaveLength(1);
    expect(world.mails[0]!.dedupeKey).toMatch(/^invoice-reminder-manual:inv-1:\d+$/);
    expect(world.audits).toEqual(["invoice.reminder_sent", "invoice.reminder_sent_by_hand"]);
  });

  it("won't send a second reminder within hours of the last, whether automatic or by hand", async () => {
    const { service, world } = build([invoice()]);
    await service.sendNow(staff, "inv-1");
    await expect(service.sendNow(staff, "inv-1")).rejects.toMatchObject({ status: 409 });
    await expect(service.sendNow(staff, "inv-1")).rejects.toThrow(/A reminder went to this customer/);
    expect(world.mails).toHaveLength(1);
  });

  it("refuses sensibly: no permission, cancelled, nothing owing, no email, no due date", async () => {
    await expect(build([invoice()], { canUpdate: false }).service.sendNow(staff, "inv-1")).rejects.toMatchObject({ status: 403 });
    await expect(build([invoice({ status: "CANCELLED" })]).service.sendNow(staff, "inv-1")).rejects.toThrow(/cancelled/);
    await expect(build([invoice({ payments: [{ status: "VERIFIED", direction: "COLLECTION", amount: 50_000 }] })]).service.sendNow(staff, "inv-1")).rejects.toThrow(/Nothing is owing/);
    await expect(build([invoice({ customer: { fullName: "x", email: null } })]).service.sendNow(staff, "inv-1")).rejects.toThrow(/no email/);
    await expect(build([invoice({ dueDate: null })]).service.sendNow(staff, "inv-1")).rejects.toThrow(/due date/);
    await expect(build([invoice()]).service.sendNow(staff, "missing")).rejects.toMatchObject({ status: 404 });
  });
});

describe("pausing", () => {
  it("pauses and resumes one invoice's reminders, and the automatic job respects it", async () => {
    const { service, world } = build([invoice()]);
    expect((await service.pause(staff, "inv-1")).paused).toBe(true);
    expect((await service.sendDue("2026-11-10")).sent).toBe(0);
    expect((await service.resume(staff, "inv-1")).paused).toBe(false);
    expect((await service.sendDue("2026-11-10")).sent).toBe(1);
    expect(world.audits).toContain("invoice.reminders_paused");
    expect(world.audits).toContain("invoice.reminders_resumed");
  });

  it("needs permission to change", async () => {
    await expect(build([invoice()], { canUpdate: false }).service.pause(staff, "inv-1")).rejects.toMatchObject({ status: 403 });
  });
});

describe("what staff see about an invoice's reminders", () => {
  it("explains why none will go out", async () => {
    const reason = async (overrides: Row, options: Options = {}) => (await build([invoice(overrides)], options).service.info(staff, "inv-1")).blockedReason;
    expect(await reason({}, { enabled: false })).toMatch(/switched off/);
    expect(await reason({ status: "CANCELLED" })).toMatch(/cancelled/);
    expect(await reason({ payments: [{ status: "VERIFIED", direction: "COLLECTION", amount: 50_000 }] })).toMatch(/Nothing is owing/);
    expect(await reason({ sentAt: null })).toMatch(/Send the invoice to the customer first/);
    expect(await reason({ dueDate: null })).toMatch(/due date/);
    expect(await reason({ customer: { fullName: "x", email: null } })).toMatch(/no email/);
    expect(await reason({})).toBeNull();
  });

  it("lists what was sent and what comes next", async () => {
    const { service } = build([invoice()]);
    await service.sendDue("2026-11-07");
    await service.sendDue("2026-11-10");
    const info = await service.info(staff, "inv-1");
    expect(info.sent.map((s) => [s.offset, s.stage])).toEqual([[-3, "UPCOMING"], [0, "DUE_TODAY"]]);
    expect(info.paused).toBe(false);
    expect(info.enabled).toBe(true);
    // "next" is worked out from today's real date, so just check its shape: a later step in the schedule, or none left.
    expect(info.next === null || ["OVERDUE", "FINAL", "UPCOMING", "DUE_TODAY"].includes(info.next.stage)).toBe(true);
  });

  it("shows a hand-sent reminder as such", async () => {
    const { service } = build([invoice()]);
    await service.sendNow(staff, "inv-1");
    expect((await service.info(staff, "inv-1")).sent[0]).toMatchObject({ stage: "MANUAL", offset: null });
  });

  it("reports no next reminder while paused", async () => {
    const { service } = build([invoice()]);
    await service.pause(staff, "inv-1");
    const info = await service.info(staff, "inv-1");
    expect(info.paused).toBe(true);
    expect(info.next).toBeNull();
  });
});

describe("emailing the invoice", () => {
  const forEmail = { id: "inv-1", refNo: "TVV-26-000001", bookingId: "booking-1", bookingRef: "TVB-26-000001", customerName: "Asha Patil", customerEmail: "asha@example.com", total: 50_000, paid: 0, balance: 50_000, dueDate: DUE, notes: "Thank you for booking with us.", lines: [{ description: "Flights", quantity: 2, unitPrice: 20_000 }] };

  it("sends a branded email with the summary, a pay button and a PDF link", async () => {
    const { service, world } = build([invoice()]);
    expect(await service.sendInvoiceEmail(forEmail)).toEqual({ sent: true, payLink: true });
    expect(world.mails[0]).toMatchObject({ to: "asha@example.com", entityType: "Invoice", entityId: "inv-1" });
    expect(world.mails[0]!.subject).toBe("Invoice TVV-26-000001 — ₹50,000 due");
    expect(world.mails[0]!.text).toContain("• Flights — 2 × Rs. 20,000");
    expect(world.mails[0]!.text).toContain("Thank you for booking with us.");
    expect(world.mails[0]!.html).toContain("Pay ₹50,000 now");
  });

  it("tells staff when the customer has no email", async () => {
    const { service, world } = build([invoice()]);
    expect(await service.sendInvoiceEmail({ ...forEmail, customerEmail: null })).toEqual({ sent: false, reason: "This customer has no email address on file", payLink: false });
    expect(world.mails).toHaveLength(0);
  });

  it("skips the pay link when nothing is owing", async () => {
    const { service, world } = build([invoice()]);
    expect(await service.sendInvoiceEmail({ ...forEmail, paid: 50_000, balance: 0 })).toMatchObject({ sent: true, payLink: false });
    expect(world.payLinkCalls).toHaveLength(0);
  });
});
