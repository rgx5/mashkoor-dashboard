import { Prisma } from "@prisma/client";
import { refundEventFromRefund, RazorpayClient } from "../gateway/razorpay.client";
import { RefundsService } from "./refunds.service";

const PAY = "pay_TESTPAYMENT01";
const accounts = { id: "u-acc", role: "ACCOUNTS", portal: "admin" } as never;
const superAdmin = { id: "u-sa", role: "SUPER_ADMIN", portal: "admin" } as never;
const salesAgent = { id: "u-sales", role: "SALES_AGENT", portal: "admin" } as never;
const opsManager = { id: "u-ops", role: "OPS_MANAGER", portal: "admin" } as never;

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Options {
  connected?: boolean;
  /** How Razorpay answers the refund request. */
  reply?: { status: "pending" | "processed" | "failed" } | { error: number } | "network";
  originalAmount?: number;
  customerEmail?: string | null;
}

/** The real service, against an in-memory payments table and a fake Razorpay. */
function build(options: Options = {}) {
  const booking = { id: "booking-1", refNo: "TVB-26-000001", customer: { fullName: "Asha Patil", email: options.customerEmail === undefined ? "asha@example.com" : options.customerEmail } };
  const world = {
    payments: [
      { id: "orig-1", receiptNo: "TVR-26-000001", bookingId: "booking-1", direction: "COLLECTION", method: "GATEWAY", amount: options.originalAmount ?? 25_000, status: "VERIFIED", gatewayRef: PAY, refundOfId: null, notes: null, reference: null, createdAt: new Date(Date.now() - 3600_000) },
    ] as Row[],
    inbound: new Map<string, Row>(),
    refundCalls: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
    razorpayRefunds: new Map<string, Row>(),
    paymentRefunds: [] as Row[],
    customerMails: [] as Row[],
    staffMails: [] as string[][],
    audits: [] as string[],
    seq: 1,
    created: 0,
  };

  const match = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, value]) => {
      if (key === "OR") return (value as Row[]).some((w) => match(row, w));
      if (value !== null && typeof value === "object" && !(value instanceof Date)) {
        const v = value as Row;
        if ("in" in v) return v.in.includes(row[key]);
        if ("not" in v) return v.not === null ? row[key] != null : row[key] !== v.not;
        if ("lt" in v || "gt" in v) return (v.lt === undefined || row[key] < v.lt) && (v.gt === undefined || row[key] > v.gt);
      }
      return row[key] === value;
    });
  const withIncludes = (row: Row | undefined, include?: Row) =>
    row ? { ...row, ...(include?.booking ? { booking } : {}), ...(include?.refundOf ? { refundOf: world.payments.find((p) => p.id === row.refundOfId) ?? null } : {}) } : null;

  const duplicate = () => new Prisma.PrismaClientKnownRequestError("Unique constraint", { code: "P2002", clientVersion: "test" });
  let chain: Promise<unknown> = Promise.resolve();
  const prisma: Row = {
    payment: {
      findUnique: async ({ where, include }: Row) => withIncludes(world.payments.find((p) => p.id === where.id), include),
      findUniqueOrThrow: async ({ where }: Row) => world.payments.find((p) => p.id === where.id)!,
      findFirst: async ({ where, include }: Row) => withIncludes(world.payments.find((p) => match(p, where)), include),
      findMany: async ({ where, include, take }: Row) => world.payments.filter((p) => match(p, where)).slice(0, take ?? 1000).map((p) => withIncludes(p, include)),
      aggregate: async ({ where }: Row) => ({ _sum: { amount: world.payments.filter((p) => match(p, where)).reduce((s, p) => s + p.amount, 0) || null } }),
      create: async ({ data }: Row) => {
        const row = { id: `row-${++world.created}`, createdAt: new Date(), verifiedAt: null, gatewayRef: null, refundOfId: null, notes: null, reference: null, recordedById: null, ...data };
        world.payments.push(row);
        return { ...row };
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = world.payments.filter((p) => match(p, where));
        hit.forEach((p) => Object.assign(p, data));
        return { count: hit.length };
      },
    },
    inboundEvent: {
      create: async ({ data }: Row) => {
        if ([...world.inbound.values()].some((r) => r.externalId === data.externalId)) throw duplicate();
        const row = { id: `in-${world.inbound.size + 1}`, externalId: data.externalId, status: "RECEIVED", error: null };
        world.inbound.set(row.id, row);
        return row;
      },
      update: async ({ where, data }: Row) => Object.assign(world.inbound.get(where.id)!, data),
      delete: async ({ where }: Row) => void world.inbound.delete(where.id),
    },
    $queryRaw: async () => [],
    // A real database serialises transactions that lock the same row; so does this.
    $transaction: (fn: (tx: Row) => Promise<unknown>) => {
      const run = chain.then(() => fn(prisma));
      chain = run.catch(() => undefined);
      return run;
    },
  };

  const fetcher = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.razorpay.com/v1", "");
    if (init.method === "POST" && /^\/payments\/pay_\w+\/refund$/.test(path)) {
      const body = JSON.parse(String(init.body)) as Row;
      world.refundCalls.push({ path, ...body });
      const reply = options.reply ?? { status: "pending" as const };
      if (reply === "network") throw new TypeError("fetch failed");
      if ("error" in reply) return respond(reply.error, { error: { description: reply.error < 500 ? "The refund amount is more than the payment" : "Server trouble" } });
      return respond(200, { id: "rfnd_CREATED00001", payment_id: PAY, amount: body.amount, status: reply.status, notes: body.notes });
    }
    const one = path.match(/^\/refunds\/(rfnd_\w+)$/);
    if (one) return world.razorpayRefunds.has(one[1]!) ? respond(200, world.razorpayRefunds.get(one[1]!)) : respond(404, { error: { description: "not found" } });
    if (/^\/payments\/pay_\w+\/refunds$/.test(path)) return respond(200, { items: world.paymentRefunds });
    return respond(404, { error: { description: "unexpected " + path } });
  }) as unknown as typeof fetch;
  const client = new RazorpayClient({ keyId: "rzp_test_AbCdEf123456", keySecret: "secret-for-tests-only" }, fetcher);

  const service = new RefundsService(
    prisma as never,
    { forUser: (user: { role: string }) => ({ can: (action: string) => action === "refund" && ["SUPER_ADMIN", "ACCOUNTS"].includes(user.role) }) } as never,
    { next: async () => `TVR-26-${String(++world.seq).padStart(6, "0")}` } as never,
    { record: async (entry: { action: string }) => void world.audits.push(entry.action) } as never,
    { get: () => "http://app.test" } as never,
    { send: async (message: Row) => void world.customerMails.push(message), sendToStaff: async (roles: string[]) => void world.staffMails.push(roles) } as never,
    { razorpay: async () => (options.connected === false ? null : { client, enabled: true, source: "settings", verifiedAt: null }) } as never,
  );

  const refundRows = () => world.payments.filter((p) => p.direction === "REFUND");
  const pendingRefund = (overrides: Row = {}): Row => {
    const row: Row = { id: "refund-row", receiptNo: "TVR-26-000009", bookingId: "booking-1", direction: "REFUND", method: "GATEWAY", amount: 10_000, status: "PENDING", gatewayRef: "rfnd_PENDING00001", refundOfId: "orig-1", notes: "Refund: test", reference: null, createdAt: new Date(Date.now() - 10 * 60_000), ...overrides };
    world.payments.push(row);
    return row;
  };
  const event = (type: "processed" | "failed", overrides: Row = {}) => refundEventFromRefund({ id: "rfnd_PENDING00001", payment_id: PAY, amount: 1_000_000, status: type, notes: { paymentRowId: "refund-row" }, ...overrides }, type);

  return { service, world, refundRows, pendingRefund, event };
}

describe("asking for a refund", () => {
  it("reserves the amount as a pending refund linked to the payment, and sends it to Razorpay in paise", async () => {
    const { service, world, refundRows } = build();
    const result = await service.request(accounts, "orig-1", { amount: 10_000, reason: "Trip cancelled" });
    expect(result).toMatchObject({ status: "PENDING", amount: 10_000 });
    expect(result.message).toMatch(/5–7 working days/);

    expect(refundRows()).toHaveLength(1);
    expect(refundRows()[0]).toMatchObject({ direction: "REFUND", method: "GATEWAY", amount: 10_000, status: "PENDING", refundOfId: "orig-1", bookingId: "booking-1", gatewayRef: "rfnd_CREATED00001", recordedById: "u-acc" });
    expect(world.refundCalls).toHaveLength(1);
    expect(world.refundCalls[0]).toMatchObject({ path: `/payments/${PAY}/refund`, amount: 1_000_000, speed: "normal", notes: { paymentRowId: refundRows()[0]!.id } });
    expect(world.customerMails).toHaveLength(0); // not refunded yet
    expect(world.audits).toContain("payment.refund_requested");
  });

  it("refunds everything still refundable when no amount is given", async () => {
    const { service, refundRows } = build();
    await service.request(superAdmin, "orig-1", { reason: "Full refund" });
    expect(refundRows()[0]!.amount).toBe(25_000);
  });

  it("is only for Super Admin and Accounts", async () => {
    const { service, refundRows, world } = build();
    for (const actor of [salesAgent, opsManager]) await expect(service.request(actor, "orig-1", { reason: "x1" })).rejects.toMatchObject({ status: 403 });
    expect(refundRows()).toHaveLength(0);
    expect(world.refundCalls).toHaveLength(0);
  });

  it("will not refund more than is left, counting refunds still pending", async () => {
    const { service, refundRows, world } = build();
    await expect(service.request(accounts, "orig-1", { amount: 25_001, reason: "too much" })).rejects.toMatchObject({ status: 409 });
    await service.request(accounts, "orig-1", { amount: 10_000, reason: "first" });
    await expect(service.request(accounts, "orig-1", { amount: 15_001, reason: "second" })).rejects.toThrow(/Only ₹15,000/);
    await service.request(accounts, "orig-1", { amount: 15_000, reason: "the rest" });
    await expect(service.request(accounts, "orig-1", { reason: "again" })).rejects.toThrow(/Nothing is left/);
    expect(refundRows()).toHaveLength(2);
    expect(world.refundCalls).toHaveLength(2);
  });

  it("lets only one of two simultaneous requests take the same money", async () => {
    const { service, refundRows } = build();
    const results = await Promise.allSettled([service.request(accounts, "orig-1", { amount: 20_000, reason: "a" }), service.request(superAdmin, "orig-1", { amount: 20_000, reason: "b" })]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(refundRows()).toHaveLength(1);
  });

  it("only refunds a verified online payment", async () => {
    const { service, world, refundRows } = build();
    const base = world.payments[0]!;
    const variants: Row[] = [
      { ...base, id: "cash", method: "CASH", gatewayRef: null },
      { ...base, id: "pending", status: "PENDING" },
      { ...base, id: "a-refund", direction: "REFUND" },
      { ...base, id: "no-ref", gatewayRef: null },
      { ...base, id: "odd-ref", gatewayRef: "rfnd_SOMETHING" },
    ];
    world.payments.push(...variants);
    for (const v of variants) await expect(service.request(accounts, v.id, { reason: "x1" })).rejects.toMatchObject({ status: 409 });
    await expect(service.request(accounts, "missing", { reason: "x1" })).rejects.toMatchObject({ status: 404 });
    expect(refundRows().filter((r) => r.status === "PENDING" && !variants.includes(r))).toHaveLength(0);
  });

  it("needs Razorpay to be connected", async () => {
    const { service, refundRows } = build({ connected: false });
    await expect(service.request(accounts, "orig-1", { reason: "x1" })).rejects.toThrow(/isn't connected/);
    expect(refundRows()).toHaveLength(0);
  });

  it("rejects the row and says why when Razorpay clearly refuses, freeing the amount to try again", async () => {
    const options: Options = { reply: { error: 400 } };
    const { service, refundRows } = build(options);
    await expect(service.request(accounts, "orig-1", { amount: 10_000, reason: "x1" })).rejects.toThrow(/more than the payment/);
    expect(refundRows()[0]).toMatchObject({ status: "REJECTED" });
    expect(refundRows()[0]!.notes).toMatch(/Razorpay refused/);
    options.reply = { status: "pending" }; // Razorpay is fine on the retry
    await expect(service.request(accounts, "orig-1", { amount: 25_000, reason: "retry" })).resolves.toMatchObject({ amount: 25_000 }); // the rejected 10,000 no longer counts against the 25,000
  });

  it("leaves the refund pending, and doesn't claim it failed, when Razorpay's answer is unclear", async () => {
    for (const reply of ["network", { error: 500 }] as const) {
      const { service, refundRows } = build({ reply });
      const result = await service.request(accounts, "orig-1", { amount: 10_000, reason: "x1" });
      expect(result).toMatchObject({ status: "PENDING" });
      expect(result.message).toMatch(/please don't send it again/);
      expect(refundRows()[0]).toMatchObject({ status: "PENDING", gatewayRef: null });
    }
  });

  it("finishes at once when Razorpay has already processed it, and emails the customer", async () => {
    const { service, refundRows, world } = build({ reply: { status: "processed" } });
    const result = await service.request(accounts, "orig-1", { amount: 10_000, reason: "x1" });
    expect(result).toMatchObject({ status: "VERIFIED" });
    expect(refundRows()[0]).toMatchObject({ status: "VERIFIED", gatewayRef: "rfnd_CREATED00001" });
    expect(world.customerMails).toHaveLength(1);
    expect(world.customerMails[0]).toMatchObject({ to: "asha@example.com", dedupeKey: `refund:${refundRows()[0]!.id}` });
  });
});

describe("Razorpay reports a refund", () => {
  it("verifies our pending refund and emails the customer once", async () => {
    const { service, world, pendingRefund, event } = build();
    const row = pendingRefund();
    expect(await service.handleEvent(event("processed"))).toEqual({ status: "processed" });
    expect(row.status).toBe("VERIFIED");
    expect(row.verifiedAt).toBeInstanceOf(Date);
    expect(world.customerMails).toHaveLength(1);
    expect(await service.handleEvent(event("processed"))).toEqual({ status: "duplicate" });
    expect(world.customerMails).toHaveLength(1);
    expect(world.audits).toContain("payment.refund_processed");
  });

  it("matches our row by the note when the webhook beats the reply to our own request", async () => {
    const { service, pendingRefund, event } = build();
    const row = pendingRefund({ gatewayRef: null });
    expect(await service.handleEvent(event("processed", { id: "rfnd_ARRIVEDFIRST1" }))).toEqual({ status: "processed" });
    expect(row).toMatchObject({ status: "VERIFIED", gatewayRef: "rfnd_ARRIVEDFIRST1" });
  });

  it("marks the refund rejected and alerts staff when Razorpay fails it", async () => {
    const { service, world, pendingRefund, event } = build();
    const row = pendingRefund();
    expect(await service.handleEvent(event("failed"))).toEqual({ status: "processed" });
    expect(row.status).toBe("REJECTED");
    expect(row.notes).toMatch(/could not complete/);
    expect(world.staffMails).toEqual([["SUPER_ADMIN", "ACCOUNTS"]]);
    expect(world.customerMails).toHaveLength(0); // the customer hasn't been refunded, so no "refunded" email
  });

  it("never reverses a refund that already reached a final state", async () => {
    const { service, pendingRefund, event } = build();
    const done = pendingRefund({ status: "VERIFIED" });
    expect(await service.handleEvent(event("failed"))).toEqual({ status: "ignored" });
    expect(done.status).toBe("VERIFIED");
    const failed = pendingRefund({ id: "refund-row-2", status: "REJECTED", gatewayRef: "rfnd_OTHER0000001" });
    expect(await service.handleEvent(event("processed", { id: "rfnd_OTHER0000001", notes: { paymentRowId: "refund-row-2" } }))).toEqual({ status: "ignored" });
    expect(failed.status).toBe("REJECTED");
  });

  it("does not trust an amount that differs from ours", async () => {
    const { service, pendingRefund, event, world } = build();
    const row = pendingRefund();
    expect(await service.handleEvent(event("processed", { amount: 999_900 }))).toEqual({ status: "ignored" });
    expect(row.status).toBe("PENDING");
    expect([...world.inbound.values()][0]).toMatchObject({ status: "FAILED" });
  });

  it("records a refund made in the Razorpay dashboard, so the books match", async () => {
    const { service, world, refundRows, event } = build();
    expect(await service.handleEvent(event("processed", { id: "rfnd_DASHBOARD0001", amount: 600_000, notes: [] }))).toEqual({ status: "processed" });
    expect(refundRows()).toHaveLength(1);
    expect(refundRows()[0]).toMatchObject({ direction: "REFUND", method: "GATEWAY", amount: 6000, status: "VERIFIED", refundOfId: "orig-1", gatewayRef: "rfnd_DASHBOARD0001", bookingId: "booking-1" });
    expect(world.customerMails).toHaveLength(1);
    expect(await service.handleEvent(event("processed", { id: "rfnd_DASHBOARD0001", amount: 600_000, notes: [] }))).toEqual({ status: "duplicate" });
    expect(refundRows()).toHaveLength(1);
  });

  it("ignores a dashboard refund for a payment it doesn't know, and a failed refund it never started", async () => {
    const { service, refundRows, event } = build();
    expect(await service.handleEvent(event("processed", { id: "rfnd_STRANGER00001", payment_id: "pay_UNKNOWNPAY0001", notes: [] }))).toEqual({ status: "ignored" });
    expect(await service.handleEvent(event("failed", { id: "rfnd_STRANGER00002", notes: [] }))).toEqual({ status: "ignored" });
    expect(refundRows()).toHaveLength(0);
  });

  it("lets a retry through if processing failed part-way", async () => {
    const { service, world, pendingRefund, event } = build();
    pendingRefund();
    const originalFindFirst = (service as never as { prisma: Row }).prisma.payment.findFirst;
    (service as never as { prisma: Row }).prisma.payment.findFirst = async () => {
      throw new Error("database went away");
    };
    await expect(service.handleEvent(event("processed"))).rejects.toThrow("database went away");
    expect(world.inbound.size).toBe(0);
    (service as never as { prisma: Row }).prisma.payment.findFirst = originalFindFirst;
    expect(await service.handleEvent(event("processed"))).toEqual({ status: "processed" });
  });
});

describe("refund reconciliation", () => {
  it("settles a pending refund that Razorpay has finished", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund();
    world.razorpayRefunds.set("rfnd_PENDING00001", { id: "rfnd_PENDING00001", payment_id: PAY, amount: 1_000_000, status: "processed" });
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 1 });
    expect(row.status).toBe("VERIFIED");
    expect(world.customerMails).toHaveLength(1);
    expect(await service.reconcilePending()).toEqual({ checked: 0, resolved: 0 }); // nothing pending any more
  });

  it("leaves a refund alone while Razorpay still has it pending, and skips very recent ones", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund();
    world.razorpayRefunds.set("rfnd_PENDING00001", { id: "rfnd_PENDING00001", payment_id: PAY, amount: 1_000_000, status: "pending" });
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 0 });
    expect(row.status).toBe("PENDING");
    const fresh = pendingRefund({ id: "fresh", createdAt: new Date(), gatewayRef: null });
    expect((await service.reconcilePending()).checked).toBe(1); // the fresh one isn't looked at yet
    expect(fresh.status).toBe("PENDING");
  });

  it("finds a refund whose id we never learned, by the note we attached, and settles it", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund({ gatewayRef: null });
    world.paymentRefunds.push({ id: "rfnd_OTHERONE00001", payment_id: PAY, amount: 500_000, status: "processed", notes: { paymentRowId: "someone-else" } }, { id: "rfnd_OURS000000001", payment_id: PAY, amount: 1_000_000, status: "processed", notes: { paymentRowId: "refund-row" } });
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 1 });
    expect(row).toMatchObject({ status: "VERIFIED", gatewayRef: "rfnd_OURS000000001" });
  });

  it("frees the amount when an old request never reached Razorpay, but waits if it is recent", async () => {
    const { service, world, pendingRefund } = build();
    const recent = pendingRefund({ id: "recent", gatewayRef: null, createdAt: new Date(Date.now() - 5 * 60_000) });
    const old = pendingRefund({ id: "old", gatewayRef: null, createdAt: new Date(Date.now() - 30 * 60_000) });
    expect(await service.reconcilePending()).toEqual({ checked: 2, resolved: 1 });
    expect(recent.status).toBe("PENDING");
    expect(old.status).toBe("REJECTED");
    expect(old.notes).toMatch(/no record of this refund/);
    expect(world.staffMails).toHaveLength(0);
  });

  it("carries on when Razorpay can't be reached, and does nothing when it isn't connected", async () => {
    const down = build();
    const row = down.pendingRefund();
    expect(await down.service.reconcilePending()).toEqual({ checked: 1, resolved: 0 }); // fetch of an unknown refund 404s: skipped
    expect(row.status).toBe("PENDING");
    expect(await build({ connected: false }).service.reconcilePending()).toEqual({ checked: 0, resolved: 0 });
  });
});
