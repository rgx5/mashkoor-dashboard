import { paymentInputSchema } from "@mashkoor/shared";
import { PaymentsService } from "./payments.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const actor = { id: "u1", role: "ACCOUNTS", portal: "admin" } as never;
const BOOKING = "33333333-3333-4333-8333-333333333333";
const booking = { id: BOOKING, refNo: "TVB-26-000001", ownerId: null, totalSell: 50_000, customer: { id: "c1", fullName: "Asha Patil" } };

const row = (overrides: Row): Row => ({
  id: "p",
  receiptNo: "TVR-26-000001",
  bookingId: BOOKING,
  booking,
  direction: "COLLECTION",
  method: "BANK_TRANSFER",
  amount: 10_000,
  reference: null,
  gatewayRef: null,
  refundOfId: null,
  status: "VERIFIED",
  notes: null,
  recordedById: null,
  verifiedById: null,
  verifiedAt: null,
  invoiceId: null,
  createdAt: new Date(),
  ...overrides,
});

function build(rows: Row[], options: { canCollect?: boolean } = {}) {
  const created: Row[] = [];
  const updated: Row[] = [];
  const tx = {
    /** The row lock; what it protects is proven against a real database in test/e2e. */
    $queryRaw: async () => [],
    payment: {
      findMany: async () => rows.filter((r) => r.status === "PENDING" || r.status === "VERIFIED"),
      create: async ({ data }: Row) => (created.push(data), { ...row({}), ...data, id: "new", booking }),
    },
  };
  const prisma = {
    booking: { findUnique: async () => booking, findUniqueOrThrow: async () => booking },
    payment: {
      ...tx.payment,
      findMany: async () => rows,
      findUnique: async ({ where }: Row) => rows.find((r) => r.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where }: Row) => rows.find((r) => r.id === where.id)!,
      updateMany: async ({ where, data }: Row) => {
        const found = rows.find((r) => r.id === where.id && r.status === where.status);
        if (found) updated.push({ id: where.id, ...data });
        if (found) Object.assign(found, data);
        return { count: found ? 1 : 0 };
      },
    },
    invoice: { findUnique: async () => null },
    user: { findMany: async () => [] },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  };
  const service = new PaymentsService(
    prisma as never,
    { forUser: () => ({ can: () => options.canCollect ?? true }) } as never,
    { next: async () => "TVR-26-000099" } as never,
    { record: async () => undefined } as never,
    { send: async () => undefined } as never,
  );
  return { service, created, updated };
}

const refundInput = (overrides: Row = {}) => paymentInputSchema.parse({ bookingId: BOOKING, direction: "REFUND", method: "BANK_TRANSFER", amount: 5_000, ...overrides });
const online = (overrides: Row = {}) => row({ id: "online", method: "GATEWAY", gatewayRef: "pay_TESTPAYMENT01", amount: 25_000, ...overrides });

describe("hand-recorded payments", () => {
  it("cannot be 'Online': online money comes only from the gateway", () => {
    expect(paymentInputSchema.safeParse({ bookingId: BOOKING, method: "GATEWAY", amount: 100 }).success).toBe(false);
    expect(paymentInputSchema.safeParse({ bookingId: BOOKING, method: "CASH", amount: 100 }).success).toBe(true);
  });

  it("can only link a refund to a payment, not a collection", async () => {
    const { service, created } = build([online()]);
    const input = paymentInputSchema.parse({ bookingId: BOOKING, direction: "COLLECTION", method: "CASH", amount: 100, refundOfId: "11111111-1111-4111-8111-111111111111" });
    await expect(service.record(actor, input)).rejects.toMatchObject({ status: 409 });
    expect(created).toHaveLength(0);
  });
});

describe("recording a refund by hand", () => {
  it("is allowed up to what was collected and not yet refunded", async () => {
    const { service, created } = build([row({ id: "a", amount: 10_000 }), row({ id: "b", amount: 5_000, status: "PENDING" })]);
    await service.record(actor, refundInput({ amount: 10_000 }));
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ direction: "REFUND", amount: 10_000 });
  });

  it("is refused when it would exceed what was collected (pending collections don't count yet)", async () => {
    const { service, created } = build([row({ id: "a", amount: 10_000 }), row({ id: "b", amount: 5_000, status: "PENDING" })]);
    await expect(service.record(actor, refundInput({ amount: 10_001 }))).rejects.toThrow(/can't be more than what has been collected.*₹10,000/);
    expect(created).toHaveLength(0);
  });

  it("counts refunds already made or pending, and ignores rejected ones", async () => {
    const rows = [row({ id: "a", amount: 10_000 }), row({ id: "r1", direction: "REFUND", amount: 4_000, status: "VERIFIED" }), row({ id: "r2", direction: "REFUND", amount: 3_000, status: "PENDING" }), row({ id: "r3", direction: "REFUND", amount: 2_000, status: "REJECTED" })];
    const { service } = build(rows);
    await expect(service.record(actor, refundInput({ amount: 3_001 }))).rejects.toThrow(/₹3,000/);
    await expect(service.record(actor, refundInput({ amount: 3_000 }))).resolves.toBeDefined();
  });

  it("when it names the payment it returns, can't exceed what's left of that payment", async () => {
    const rows = [row({ id: "11111111-1111-4111-8111-111111111111", amount: 8_000 }), row({ id: "other", amount: 20_000 }), row({ id: "r1", direction: "REFUND", amount: 3_000, refundOfId: "11111111-1111-4111-8111-111111111111" })];
    const { service } = build(rows);
    await expect(service.record(actor, refundInput({ amount: 5_001, refundOfId: "11111111-1111-4111-8111-111111111111" }))).rejects.toThrow(/Only ₹5,000 is left/);
    await expect(service.record(actor, refundInput({ amount: 5_000, refundOfId: "11111111-1111-4111-8111-111111111111" }))).resolves.toBeDefined();
  });

  it("refuses to link to a payment that isn't a verified collection on this booking", async () => {
    const { service } = build([row({ id: "11111111-1111-4111-8111-111111111111", amount: 8_000, status: "PENDING" }), row({ id: "other", amount: 20_000 })]);
    await expect(service.record(actor, refundInput({ amount: 100, refundOfId: "11111111-1111-4111-8111-111111111111" }))).rejects.toThrow(/isn't a verified payment/);
    await expect(service.record(actor, refundInput({ amount: 100, refundOfId: "22222222-2222-4222-8222-222222222222" }))).rejects.toThrow(/isn't a verified payment/);
  });

  it("is not capped for an ordinary payment", async () => {
    const { service, created } = build([]);
    await service.record(actor, paymentInputSchema.parse({ bookingId: BOOKING, method: "CASH", amount: 999_999 }));
    expect(created).toHaveLength(1);
  });
});

describe("the booking summary", () => {
  it("shows what can still be refunded on each online payment, counting pending refunds", async () => {
    const rows = [
      online({ id: "online-a", amount: 25_000 }),
      online({ id: "online-b", amount: 5_000, gatewayRef: "pay_SECONDPAYMENT1" }),
      row({ id: "cash", amount: 8_000 }),
      row({ id: "r1", direction: "REFUND", method: "GATEWAY", amount: 10_000, status: "PENDING", refundOfId: "online-a" }),
      row({ id: "r2", direction: "REFUND", method: "GATEWAY", amount: 4_000, status: "VERIFIED", refundOfId: "online-a" }),
      row({ id: "r3", direction: "REFUND", method: "GATEWAY", amount: 9_999, status: "REJECTED", refundOfId: "online-a" }),
    ];
    const summary = await build(rows).service.summaryForBooking(actor, BOOKING);
    const by = (id: string) => summary.payments.find((p) => p.id === id)!;
    expect(by("online-a").refundableAmount).toBe(11_000); // 25,000 − 10,000 pending − 4,000 done; the rejected one doesn't count
    expect(by("online-b").refundableAmount).toBe(5_000);
    expect(by("cash").refundableAmount).toBeNull();
    expect(by("r1").refundableAmount).toBeNull();
    expect(by("r1").refundOfId).toBe("online-a");
  });

  it("changes the balance only when a refund is verified", async () => {
    const rows = [online({ id: "a", amount: 25_000 }), row({ id: "r1", direction: "REFUND", method: "GATEWAY", amount: 10_000, status: "PENDING", refundOfId: "a" })];
    expect((await build(rows).service.summaryForBooking(actor, BOOKING)).balanceDue).toBe(25_000); // 50,000 − 25,000, the pending refund hasn't moved it
    rows[1]!.status = "VERIFIED";
    expect((await build(rows).service.summaryForBooking(actor, BOOKING)).balanceDue).toBe(35_000);
  });
});

describe("pending payments handled by the gateway", () => {
  it("can't be verified or rejected by hand", async () => {
    const pending = row({ id: "g", direction: "REFUND", method: "GATEWAY", status: "PENDING", amount: 1_000 });
    const { service, updated } = build([pending]);
    await expect(service.verify(actor, "g")).rejects.toThrow(/handled by the payment gateway/);
    await expect(service.reject(actor, "g", "no")).rejects.toThrow(/handled by the payment gateway/);
    expect(updated).toHaveLength(0);
  });

  it("while a hand-recorded one still can be", async () => {
    const pending = row({ id: "m", direction: "REFUND", method: "CASH", status: "PENDING", amount: 1_000 });
    const { service, updated } = build([pending]);
    await expect(service.reject(actor, "m", "wrong amount")).resolves.toBeDefined();
    expect(updated).toHaveLength(1);
  });
});
