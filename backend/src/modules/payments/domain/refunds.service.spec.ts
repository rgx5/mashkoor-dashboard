import { Prisma } from "@prisma/client";
import { CashfreeClient, refundEventFromRefund, refundIdFor } from "../gateway/cashfree.client";
import { RefundsService } from "./refunds.service";

const PAY = "5114910000001";
const ORDER = "mk_11111111-2222-3333-4444-555555555555";
/** The id of a refund row we started; real ones are uuids, which is what lets a refund be matched back to its row. */
const ROW = "aaaaaaaa-bbbb-4ccc-8ddd-000000000001";
const uuid = (n: number) => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, "0")}`;
const accounts = { id: "u-acc", role: "ACCOUNTS", portal: "admin" } as never;
const superAdmin = { id: "u-sa", role: "SUPER_ADMIN", portal: "admin" } as never;
const salesAgent = { id: "u-sales", role: "SALES_AGENT", portal: "admin" } as never;
const opsManager = { id: "u-ops", role: "OPS_MANAGER", portal: "admin" } as never;

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Options {
  connected?: boolean;
  /** How Cashfree answers the refund request. */
  reply?: { status: "PENDING" | "SUCCESS" | "CANCELLED" } | { error: number } | "network";
  originalAmount?: number;
  customerEmail?: string | null;
}

/** The real service, against an in-memory payments table and a fake Cashfree. */
function build(options: Options = {}) {
  const booking = { id: "booking-1", refNo: "TVB-26-000001", customer: { fullName: "Asha Patil", email: options.customerEmail === undefined ? "asha@example.com" : options.customerEmail } };
  const world = {
    payments: [
      { id: "orig-1", receiptNo: "TVR-26-000001", bookingId: "booking-1", direction: "COLLECTION", method: "GATEWAY", amount: options.originalAmount ?? 25_000, status: "VERIFIED", gatewayRef: PAY, paymentLinkId: "link-1", refundOfId: null, notes: null, reference: null, createdAt: new Date(Date.now() - 3600_000) },
    ] as Row[],
    inbound: new Map<string, Row>(),
    refundCalls: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
    cashfreeRefunds: new Map<string, Row>(),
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
  const withIncludes = (row: Row | undefined, include?: Row): Row | null => {
    if (!row) return null;
    const link = row.paymentLinkId ? { gatewayOrderId: ORDER } : null;
    return {
      ...row,
      ...(include?.booking ? { booking } : {}),
      ...(include?.paymentLink ? { paymentLink: link } : {}),
      ...(include?.refundOf ? { refundOf: withIncludes(world.payments.find((p) => p.id === row.refundOfId), include.refundOf.include) } : {}),
    };
  };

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
        const row = { id: uuid(++world.created + 100), createdAt: new Date(), verifiedAt: null, gatewayRef: null, refundOfId: null, notes: null, reference: null, recordedById: null, ...data };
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
    const path = url.replace("https://sandbox.cashfree.com/pg", "");
    if (init.method === "POST" && /^\/orders\/[\w-]+\/refunds$/.test(path)) {
      const body = JSON.parse(String(init.body)) as Row;
      world.refundCalls.push({ path, ...body });
      const reply = options.reply ?? { status: "PENDING" as const };
      if (reply === "network") throw new TypeError("fetch failed");
      if ("error" in reply) return respond(reply.error, { message: reply.error < 500 ? "The refund amount is more than the payment" : "Server trouble" });
      return respond(200, { cf_refund_id: "cfr_CREATED1", refund_id: body.refund_id, order_id: ORDER, cf_payment_id: PAY, refund_amount: body.refund_amount, refund_status: reply.status });
    }
    const one = path.match(/^\/orders\/[\w-]+\/refunds\/(\w+)$/);
    if (one) return world.cashfreeRefunds.has(one[1]!) ? respond(200, world.cashfreeRefunds.get(one[1]!)) : respond(404, { message: "refund not found" });
    return respond(404, { message: "unexpected " + path });
  }) as unknown as typeof fetch;
  const client = new CashfreeClient({ appId: "TEST10000app", secretKey: "secret-for-tests-only", mode: "sandbox" }, fetcher);

  const service = new RefundsService(
    prisma as never,
    { forUser: (user: { role: string }) => ({ can: (action: string) => action === "refund" && ["SUPER_ADMIN", "ACCOUNTS"].includes(user.role) }) } as never,
    { next: async () => `TVR-26-${String(++world.seq).padStart(6, "0")}` } as never,
    { record: async (entry: { action: string }) => void world.audits.push(entry.action) } as never,
    { get: () => "http://app.test" } as never,
    { send: async (message: Row) => void world.customerMails.push(message), sendToStaff: async (roles: string[]) => void world.staffMails.push(roles) } as never,
    { cashfree: async () => (options.connected === false ? null : { client, enabled: true, source: "settings", verifiedAt: null }) } as never,
  );

  const refundRows = () => world.payments.filter((p) => p.direction === "REFUND");
  const pendingRefund = (overrides: Row = {}): Row => {
    const row: Row = { id: ROW, receiptNo: "TVR-26-000009", bookingId: "booking-1", direction: "REFUND", method: "GATEWAY", amount: 10_000, status: "PENDING", gatewayRef: "cfr_PENDING1", refundOfId: "orig-1", notes: "Refund: test", reference: null, createdAt: new Date(Date.now() - 10 * 60_000), ...overrides };
    world.payments.push(row);
    return row;
  };
  const event = (type: "processed" | "failed", overrides: Row = {}) =>
    refundEventFromRefund({ cf_refund_id: "cfr_PENDING1", refund_id: refundIdFor(ROW), order_id: ORDER, cf_payment_id: PAY, refund_amount: 10_000, refund_status: type === "processed" ? "SUCCESS" : "CANCELLED", ...overrides }, type);

  return { service, world, refundRows, pendingRefund, event };
}

describe("asking for a refund", () => {
  it("reserves the amount as a pending refund linked to the payment, and sends it to Cashfree in rupees", async () => {
    const { service, world, refundRows } = build();
    const result = await service.request(accounts, "orig-1", { amount: 10_000, reason: "Trip cancelled" });
    expect(result).toMatchObject({ status: "PENDING", amount: 10_000 });
    expect(result.message).toMatch(/5–7 working days/);

    expect(refundRows()).toHaveLength(1);
    expect(refundRows()[0]).toMatchObject({ direction: "REFUND", method: "GATEWAY", amount: 10_000, status: "PENDING", refundOfId: "orig-1", bookingId: "booking-1", gatewayRef: "cfr_CREATED1", recordedById: "u-acc" });
    expect(world.refundCalls).toHaveLength(1);
    expect(world.refundCalls[0]).toMatchObject({ path: `/orders/${ORDER}/refunds`, refund_amount: 10_000, refund_speed: "STANDARD", refund_id: refundIdFor(refundRows()[0]!.id) });
    expect(world.refundCalls[0]!.refund_note).toMatch(/Trip cancelled/);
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
      { ...base, id: "no-order", paymentLinkId: null }, // e.g. paid through another gateway: there is no Cashfree order to refund
    ];
    world.payments.push(...variants);
    for (const v of variants) await expect(service.request(accounts, v.id, { reason: "x1" })).rejects.toMatchObject({ status: 409 });
    await expect(service.request(accounts, "missing", { reason: "x1" })).rejects.toMatchObject({ status: 404 });
    expect(refundRows().filter((r) => r.status === "PENDING" && !variants.includes(r))).toHaveLength(0);
  });

  it("needs Cashfree to be connected", async () => {
    const { service, refundRows } = build({ connected: false });
    await expect(service.request(accounts, "orig-1", { reason: "x1" })).rejects.toThrow(/isn't connected/);
    expect(refundRows()).toHaveLength(0);
  });

  it("rejects the row and says why when Cashfree clearly refuses, freeing the amount to try again", async () => {
    const options: Options = { reply: { error: 400 } };
    const { service, refundRows } = build(options);
    await expect(service.request(accounts, "orig-1", { amount: 10_000, reason: "x1" })).rejects.toThrow(/more than the payment/);
    expect(refundRows()[0]).toMatchObject({ status: "REJECTED" });
    expect(refundRows()[0]!.notes).toMatch(/Cashfree refused/);
    options.reply = { status: "PENDING" }; // Cashfree is fine on the retry
    await expect(service.request(accounts, "orig-1", { amount: 25_000, reason: "retry" })).resolves.toMatchObject({ amount: 25_000 }); // the rejected 10,000 no longer counts against the 25,000
  });

  it("leaves the refund pending, and doesn't claim it failed, when Cashfree's answer is unclear", async () => {
    for (const reply of ["network", { error: 500 }] as const) {
      const { service, refundRows } = build({ reply });
      const result = await service.request(accounts, "orig-1", { amount: 10_000, reason: "x1" });
      expect(result).toMatchObject({ status: "PENDING" });
      expect(result.message).toMatch(/please don't send it again/);
      expect(refundRows()[0]).toMatchObject({ status: "PENDING", gatewayRef: null });
    }
  });

  it("finishes at once when Cashfree has already processed it, and emails the customer", async () => {
    const { service, refundRows, world } = build({ reply: { status: "SUCCESS" } });
    const result = await service.request(accounts, "orig-1", { amount: 10_000, reason: "x1" });
    expect(result).toMatchObject({ status: "VERIFIED" });
    expect(refundRows()[0]).toMatchObject({ status: "VERIFIED", gatewayRef: "cfr_CREATED1" });
    expect(world.customerMails).toHaveLength(1);
    expect(world.customerMails[0]).toMatchObject({ to: "asha@example.com", dedupeKey: `refund:${refundRows()[0]!.id}` });
  });
});

describe("Cashfree reports a refund", () => {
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

  it("matches our row by the refund id we chose when the webhook beats the reply to our own request", async () => {
    const { service, pendingRefund, event } = build();
    const row = pendingRefund({ gatewayRef: null });
    expect(await service.handleEvent(event("processed", { cf_refund_id: "cfr_ARRIVEDFIRST" }))).toEqual({ status: "processed" });
    expect(row).toMatchObject({ status: "VERIFIED", gatewayRef: "cfr_ARRIVEDFIRST" });
  });

  it("marks the refund rejected and alerts staff when Cashfree gives up on it", async () => {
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
    const failed = pendingRefund({ id: uuid(2), status: "REJECTED", gatewayRef: "cfr_OTHER0001" });
    expect(await service.handleEvent(event("processed", { cf_refund_id: "cfr_OTHER0001", refund_id: refundIdFor(uuid(2)) }))).toEqual({ status: "ignored" });
    expect(failed.status).toBe("REJECTED");
  });

  it("does not trust an amount that differs from ours", async () => {
    const { service, pendingRefund, event, world } = build();
    const row = pendingRefund();
    expect(await service.handleEvent(event("processed", { refund_amount: 9_999 }))).toEqual({ status: "ignored" });
    expect(row.status).toBe("PENDING");
    expect([...world.inbound.values()][0]).toMatchObject({ status: "FAILED" });
  });

  it("records a refund made in the Cashfree dashboard, so the books match", async () => {
    const { service, world, refundRows, event } = build();
    expect(await service.handleEvent(event("processed", { cf_refund_id: "cfr_DASH0001", refund_id: "madeindashboard", refund_amount: 6_000 }))).toEqual({ status: "processed" });
    expect(refundRows()).toHaveLength(1);
    expect(refundRows()[0]).toMatchObject({ direction: "REFUND", method: "GATEWAY", amount: 6000, status: "VERIFIED", refundOfId: "orig-1", gatewayRef: "cfr_DASH0001", bookingId: "booking-1" });
    expect(world.customerMails).toHaveLength(1);
    expect(await service.handleEvent(event("processed", { cf_refund_id: "cfr_DASH0001", refund_id: "madeindashboard", refund_amount: 6_000 }))).toEqual({ status: "duplicate" });
    expect(refundRows()).toHaveLength(1);
  });

  it("ignores a dashboard refund for a payment it doesn't know, and a failed refund it never started", async () => {
    const { service, refundRows, event } = build();
    expect(await service.handleEvent(event("processed", { cf_refund_id: "cfr_STRANGER1", refund_id: "madeindashboard", cf_payment_id: "999" }))).toEqual({ status: "ignored" });
    expect(await service.handleEvent(event("failed", { cf_refund_id: "cfr_STRANGER2", refund_id: "madeindashboard" }))).toEqual({ status: "ignored" });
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
  const cashfreeRefund = (status: string, overrides: Row = {}) => ({ cf_refund_id: "cfr_PENDING1", refund_id: refundIdFor(ROW), order_id: ORDER, cf_payment_id: PAY, refund_amount: 10_000, refund_status: status, ...overrides });

  it("settles a pending refund that Cashfree has finished", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund();
    world.cashfreeRefunds.set(refundIdFor(ROW), cashfreeRefund("SUCCESS"));
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 1 });
    expect(row.status).toBe("VERIFIED");
    expect(world.customerMails).toHaveLength(1);
    expect(await service.reconcilePending()).toEqual({ checked: 0, resolved: 0 }); // nothing pending any more
  });

  it("leaves a refund alone while Cashfree still has it pending, and skips very recent ones", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund();
    world.cashfreeRefunds.set(refundIdFor(ROW), cashfreeRefund("PENDING"));
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 0 });
    expect(row.status).toBe("PENDING");
    const fresh = pendingRefund({ id: uuid(3), createdAt: new Date(), gatewayRef: null });
    expect((await service.reconcilePending()).checked).toBe(1); // the fresh one isn't looked at yet
    expect(fresh.status).toBe("PENDING");
  });

  it("finds a refund whose reply we lost, by the refund id we chose, and settles it", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund({ gatewayRef: null });
    world.cashfreeRefunds.set(refundIdFor(ROW), cashfreeRefund("SUCCESS", { cf_refund_id: "cfr_OURS0001" }));
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 1 });
    expect(row).toMatchObject({ status: "VERIFIED", gatewayRef: "cfr_OURS0001" });
  });

  it("rejects a refund Cashfree cancelled, and alerts staff", async () => {
    const { service, world, pendingRefund } = build();
    const row = pendingRefund();
    world.cashfreeRefunds.set(refundIdFor(ROW), cashfreeRefund("CANCELLED"));
    expect(await service.reconcilePending()).toEqual({ checked: 1, resolved: 1 });
    expect(row.status).toBe("REJECTED");
    expect(world.staffMails).toHaveLength(1);
  });

  it("frees the amount when an old request never reached Cashfree, but waits if it is recent", async () => {
    const { service, world, pendingRefund } = build();
    const recent = pendingRefund({ id: uuid(4), gatewayRef: null, createdAt: new Date(Date.now() - 5 * 60_000) });
    const old = pendingRefund({ id: uuid(5), gatewayRef: null, createdAt: new Date(Date.now() - 30 * 60_000) });
    expect(await service.reconcilePending()).toEqual({ checked: 2, resolved: 1 });
    expect(recent.status).toBe("PENDING");
    expect(old.status).toBe("REJECTED");
    expect(old.notes).toMatch(/no record of this refund/);
    expect(world.staffMails).toHaveLength(0);
  });

  it("does nothing when Cashfree isn't connected", async () => {
    expect(await build({ connected: false }).service.reconcilePending()).toEqual({ checked: 0, resolved: 0 });
  });
});
