import { createHmac } from "node:crypto";
import { Prisma } from "@prisma/client";
import { PaymentLinksService } from "./payment-links.service";
import { CashfreeClient } from "../gateway/cashfree.client";

const APP_ID = "TEST10000000app";
const SECRET = "cfsk_ma_test_secret_for_tests_only";
const LINK_ID = "11111111-2222-3333-4444-555555555555";
const ORDER = `mk_${LINK_ID}`;
const PAY = "5114910000001";
const TS = "1760000000000";

const signed = (data: string | Buffer, timestamp = TS, secret = SECRET) => createHmac("sha256", secret).update(timestamp + data.toString()).digest("base64");
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Options {
  amount?: number;
  status?: "ACTIVE" | "EXPIRED" | "CANCELLED" | "PAID";
  orderId?: string | null;
  currency?: string;
  connected?: boolean;
    cashfreeDown?: boolean;
  /** Open invoices on the booking, to test which one an online payment is attached to. */
  openInvoices?: { id: string }[];
  /** What is still owing on the booking, for the reminder pay links. */
  owing?: number;
}

/** An in-memory stand-in for the database and for Cashfree, so the real service code runs end to end. */
function build(options: Options = {}) {
  const world = {
    link: {
      id: LINK_ID,
      token: "tok-1",
      bookingId: "booking-1",
      amount: options.amount ?? 25_000,
      status: options.status ?? "ACTIVE",
      expiresAt: new Date(Date.now() + 3600_000),
      note: null,
      gatewayOrderId: options.orderId === undefined ? ORDER : options.orderId,
      paidAt: null as Date | null,
      createdAt: new Date(),
      booking: { id: "booking-1", refNo: "TVB-26-000001", customerId: "cust-1", currency: options.currency ?? "INR", productType: "HOLIDAY", destination: "Goa", customer: { fullName: "Asha Patil", email: "asha@example.com", phone: "+919876501234" } },
    },
    inbound: new Map<string, { id: string; externalId: string; status: string; error: string | null }>(),
    payments: [] as Record<string, unknown>[],
    receipts: [] as string[],
    refundEvents: [] as unknown[],
    leadChecks: [] as (string | null)[],
    systemLinks: [] as Record<string, unknown>[],
    ordersCreated: [] as Record<string, unknown>[],
    cashfreePayments: new Map<string, Record<string, unknown>>(),
    orderPayments: new Map<string, Record<string, unknown>[]>(),
    failTransaction: false,
    seq: 0,
  };

  const duplicate = () => new Prisma.PrismaClientKnownRequestError("Unique constraint", { code: "P2002", clientVersion: "test" });
  const tx = {
    payment: { create: async ({ data }: { data: Record<string, unknown> }) => (world.payments.push(data), { id: `payrow-${world.payments.length}`, ...data }) },
    paymentLink: {
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(world.link, data),
    },
    activity: { create: async () => ({}) },
    invoice: { findMany: async () => options.openInvoices ?? [] },
  };
  const prisma = {
    ...tx,
    inboundEvent: {
      create: async ({ data }: { data: { externalId: string } }) => {
        if ([...world.inbound.values()].some((r) => r.externalId === data.externalId)) throw duplicate();
        const row = { id: `in-${++world.seq}`, externalId: data.externalId, status: "RECEIVED", error: null };
        world.inbound.set(row.id, row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<{ status: string; error: string | null }> }) => Object.assign(world.inbound.get(where.id)!, data),
      delete: async ({ where }: { where: { id: string } }) => void world.inbound.delete(where.id),
    },
    paymentLink: {
      findUnique: async ({ where }: { where: { gatewayOrderId?: string; token?: string } }) => {
        if (where.gatewayOrderId) return where.gatewayOrderId === world.link.gatewayOrderId ? world.link : null;
        return where.token === world.link.token ? world.link : null;
      },
      update: tx.paymentLink.update,
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => (world.systemLinks.push(data), { id: "sys-link", createdAt: new Date(), paidAt: null, status: "ACTIVE", note: null, ...data }),
      findMany: async () => (world.link.gatewayOrderId?.startsWith("mk_") && ["ACTIVE", "EXPIRED"].includes(world.link.status) ? [world.link] : []),
    },
    payment: { ...tx.payment, findFirst: async () => null },
    booking: { findUniqueOrThrow: async () => world.link.booking },
    setting: { findUnique: async () => null },
    $transaction: async (fn: (t: typeof tx) => unknown) => {
      if (world.failTransaction) throw new Error("database went away");
      return fn(tx);
    },
  };

  const fetcher = (async (url: string, init: RequestInit) => {
    if (options.cashfreeDown) throw new TypeError("fetch failed");
    const path = url.replace("https://sandbox.cashfree.com/pg", "");
    if (init.method === "POST" && path === "/orders") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      world.ordersCreated.push(body);
      return respond(200, { order_id: body.order_id, payment_session_id: `session_${world.ordersCreated.length}` });
    }
    const one = path.match(/^\/orders\/([\w-]+)$/);
    if (one) return respond(200, { order_id: one[1], payment_session_id: "session_existing", order_status: "ACTIVE" });
    const forOrder = path.match(/^\/orders\/([\w-]+)\/payments$/);
    if (forOrder) return respond(200, world.orderPayments.get(forOrder[1]!) ?? []);
    return respond(404, { message: "unexpected call " + path });
  }) as unknown as typeof fetch;

  const client = new CashfreeClient({ appId: APP_ID, secretKey: SECRET, mode: "sandbox" }, fetcher);
  const gateways = {
    cashfree: async () => (options.connected === false ? null : { client, enabled: true, source: "settings" as const, verifiedAt: null }),
    active: async () => (options.connected === false ? null : { name: "cashfree" as const, client }),
    activeName: async () => (options.connected === false ? null : ("cashfree" as const)),
  };

  const service = new PaymentLinksService(
    prisma as never,
    {} as never,
    { next: async () => `TVR-26-${String(world.payments.length + 1).padStart(6, "0")}` } as never,
    { record: async () => undefined } as never,
    { get: () => "http://app.test" } as never,
    { send: async () => undefined, sendToStaff: async () => undefined } as never,
    { sendReceipt: async (id: string) => void world.receipts.push(id), computeBalance: async () => options.owing ?? 0, closeLeadIfInvoicePaid: async (id: string | null) => void world.leadChecks.push(id) } as never,
    { enabled: false } as never,
    gateways as never,
    { handleEvent: async (event: unknown) => (world.refundEvents.push(event), { status: "processed" as const }) } as never,
  );

  const captured = (overrides: Record<string, unknown> = {}) => ({ cf_payment_id: PAY, payment_status: "SUCCESS", payment_amount: world.link.amount, payment_group: "upi", ...overrides });
  /** A Cashfree webhook body: payment events carry the order and payment, refund events a refund. */
  const webhookBody = (type: string, payment: Record<string, unknown> = captured(), orderId = ORDER) =>
    Buffer.from(JSON.stringify(type === "REFUND_STATUS_WEBHOOK" ? { type, data: { refund: payment } } : { type, data: { order: { order_id: orderId }, payment } }));
  const deliver = (type: string, payment?: Record<string, unknown>, orderId = ORDER) => {
    const raw = webhookBody(type, payment, orderId);
    return service.handleCashfreeWebhook(raw, signed(raw), TS);
  };
  const confirmInput = (orderId = ORDER) => ({ orderId });
  return { service, world, deliver, webhookBody, captured, confirmInput };
}

describe("Cashfree webhook", () => {
  it("records a successful payment: a verified GATEWAY collection, the link paid, a receipt sent", async () => {
    const { world, deliver } = build();
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK")).toEqual({ status: "processed" });
    expect(world.payments).toHaveLength(1);
    expect(world.payments[0]).toMatchObject({ bookingId: "booking-1", direction: "COLLECTION", method: "GATEWAY", amount: 25_000, status: "VERIFIED", gatewayRef: PAY, paymentLinkId: LINK_ID });
    expect(world.link.status).toBe("PAID");
    expect(world.link.paidAt).toBeInstanceOf(Date);
    expect(world.receipts).toHaveLength(1);
    expect([...world.inbound.values()][0]).toMatchObject({ status: "PROCESSED" });
  });

  it("rejects a bad signature, a missing or altered timestamp, or an altered body, and records nothing", async () => {
    const { service, world, webhookBody } = build();
    const raw = webhookBody("PAYMENT_SUCCESS_WEBHOOK");
    await expect(service.handleCashfreeWebhook(raw, signed(raw, TS, "wrong-secret"), TS)).rejects.toMatchObject({ status: 401 });
    await expect(service.handleCashfreeWebhook(raw, undefined, TS)).rejects.toMatchObject({ status: 401 });
    await expect(service.handleCashfreeWebhook(raw, signed(raw), undefined)).rejects.toMatchObject({ status: 401 });
    await expect(service.handleCashfreeWebhook(raw, signed(raw), "1760000000001")).rejects.toMatchObject({ status: 401 });
    await expect(service.handleCashfreeWebhook(Buffer.from(raw.toString() + " "), signed(raw), TS)).rejects.toMatchObject({ status: 401 });
    expect(world.payments).toHaveLength(0);
    expect(world.inbound.size).toBe(0);
  });

  it("is not available when Cashfree isn't connected", async () => {
    const { service, world, webhookBody } = build({ connected: false });
    const raw = webhookBody("PAYMENT_SUCCESS_WEBHOOK");
    await expect(service.handleCashfreeWebhook(raw, signed(raw), TS)).rejects.toMatchObject({ status: 404 });
    expect(world.payments).toHaveLength(0);
  });

  it("credits a payment once however many times Cashfree delivers it", async () => {
    const { world, deliver } = build();
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK")).toEqual({ status: "processed" });
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK")).toEqual({ status: "duplicate" });
    expect(world.payments).toHaveLength(1);
  });

  it("does not record a payment whose amount differs from the link", async () => {
    const { world, deliver, captured } = build();
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK", captured({ payment_amount: 1_000 }))).toEqual({ status: "ignored" });
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK", captured({ cf_payment_id: "5114910000002", payment_amount: 25_000.5 }))).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
    expect(world.link.status).toBe("ACTIVE");
    expect([...world.inbound.values()].map((r) => r.status)).toEqual(["FAILED", "FAILED"]);
  });

  it("ignores a payment for an order it doesn't know", async () => {
    const { world, deliver } = build();
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK", undefined, "mk_someone-elses-order")).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
  });

  it("notes a failed payment but leaves the link open for another try", async () => {
    const { world, deliver, captured } = build();
    expect(await deliver("PAYMENT_FAILED_WEBHOOK", captured({ payment_status: "FAILED" }))).toEqual({ status: "processed" });
    expect(world.payments).toHaveLength(0);
    expect(world.link.status).toBe("ACTIVE");
  });

  it("hands refund events to the refund code, and never treats them as payments", async () => {
    const { world, deliver } = build();
    const rowId = "22222222-3333-4444-5555-666666666666";
    const refund = { cf_refund_id: "rfcf001", refund_id: `rf${rowId.replace(/-/g, "")}`, order_id: ORDER, cf_payment_id: PAY, refund_amount: 1_000, refund_status: "SUCCESS" };
    expect(await deliver("REFUND_STATUS_WEBHOOK", refund)).toEqual({ status: "processed" });
    expect(world.refundEvents).toHaveLength(1);
    expect(world.refundEvents[0]).toMatchObject({ type: "refund.processed", refundId: "rfcf001", paymentId: PAY, amount: 1000, rowId });
    expect(await deliver("REFUND_STATUS_WEBHOOK", { ...refund, cf_refund_id: "rfcf002", refund_status: "CANCELLED" })).toEqual({ status: "processed" });
    expect(world.refundEvents[1]).toMatchObject({ type: "refund.failed" });
    expect(world.payments).toHaveLength(0);
    expect(world.link.status).toBe("ACTIVE");
  });

  it("acknowledges other Cashfree events without doing anything", async () => {
    const { world, deliver } = build();
    expect(await deliver("PAYMENT_USER_DROPPED_WEBHOOK", { ...{ cf_payment_id: PAY, payment_amount: 25_000 }, payment_status: "USER_DROPPED" })).toEqual({ status: "ignored" });
    expect(await deliver("PAYMENT_CHARGES_WEBHOOK")).toEqual({ status: "ignored" });
    expect(await deliver("REFUND_STATUS_WEBHOOK", { cf_refund_id: "x1", refund_id: "rfx", order_id: ORDER, refund_amount: 5, refund_status: "PENDING" })).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
    expect(world.refundEvents).toHaveLength(0);
    expect(world.inbound.size).toBe(0);
  });

  it("still records money that arrives after the link expired", async () => {
    const { world, deliver } = build({ status: "EXPIRED" });
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK")).toEqual({ status: "processed" });
    expect(world.link.status).toBe("PAID");
    expect(world.payments).toHaveLength(1);
  });

  it("does not credit a link that is already paid", async () => {
    const { world, deliver } = build({ status: "PAID" });
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK")).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
  });

  it("lets a retry succeed after a failure part-way, instead of treating it as a repeat", async () => {
    const { world, deliver } = build();
    world.failTransaction = true;
    await expect(deliver("PAYMENT_SUCCESS_WEBHOOK")).rejects.toThrow("database went away");
    expect(world.payments).toHaveLength(0);
    expect(world.inbound.size).toBe(0); // forgotten, so Cashfree's retry isn't turned away

    world.failTransaction = false;
    expect(await deliver("PAYMENT_SUCCESS_WEBHOOK")).toEqual({ status: "processed" });
    expect(world.payments).toHaveLength(1);
  });
});

describe("an online payment and the customer's invoice", () => {
  it("is attached to the booking's only open invoice, so its balance drops and the lead can be won", async () => {
    const { world, deliver } = build({ openInvoices: [{ id: "inv-1" }] });
    await deliver("PAYMENT_SUCCESS_WEBHOOK");
    expect(world.payments[0]).toMatchObject({ invoiceId: "inv-1", amount: 25_000 });
    expect(world.leadChecks).toEqual(["inv-1"]);
  });

  it("is left unattached when there is no open invoice, or several (staff decide which)", async () => {
    for (const openInvoices of [[], [{ id: "a" }, { id: "b" }]]) {
      const { world, deliver } = build({ openInvoices });
      await deliver("PAYMENT_SUCCESS_WEBHOOK");
      expect(world.payments[0]).toMatchObject({ invoiceId: null });
      expect(world.leadChecks).toEqual([null]);
    }
  });
});

describe("pay links made for reminders", () => {
  it("can ask for less than the booking balance (an invoice's share), never more", async () => {
    const { service, world } = build({ owing: 40_000 });
    await service.createSystemLink("booking-1", { amount: 30_000, note: "Invoice TVV-1" });
    await service.createSystemLink("booking-1", { amount: 90_000 });
    await service.createSystemLink("booking-1");
    expect(world.systemLinks.map((l) => l.amount)).toEqual([30_000, 40_000, 40_000]);
    expect(world.systemLinks.map((l) => l.note)).toEqual(["Invoice TVV-1", "Balance reminder", "Balance reminder"]);
  });

  it("makes no link when nothing is owing", async () => {
    const { service, world } = build({ owing: 0 });
    expect(await service.createSystemLink("booking-1", { amount: 5_000 })).toBeNull();
    expect(world.systemLinks).toHaveLength(0);
  });
});

describe("confirming a payment from the browser", () => {
  it("asks Cashfree what happened, then records it", async () => {
    const { service, world, confirmInput, captured } = build();
    world.orderPayments.set(ORDER, [captured({ cf_payment_id: "5114910000009", payment_status: "FAILED" }), captured()]);
    const view = await service.confirmCheckout("tok-1", confirmInput());
    expect(view.status).toBe("PAID");
    expect(world.payments).toHaveLength(1);
    expect(world.payments[0]).toMatchObject({ amount: 25_000, gatewayRef: PAY });
  });

  it("records it once even when the webhook and the browser both report it", async () => {
    const { service, world, deliver, confirmInput, captured } = build();
    world.orderPayments.set(ORDER, [captured()]);
    await deliver("PAYMENT_SUCCESS_WEBHOOK");
    await service.confirmCheckout("tok-1", confirmInput());
    expect(world.payments).toHaveLength(1);
  });

  it("refuses an order that isn't this link's", async () => {
    const { service, world, confirmInput } = build();
    await expect(service.confirmCheckout("tok-1", confirmInput("mk_another-order-id-here"))).rejects.toMatchObject({ status: 409 });
    expect(world.payments).toHaveLength(0);
  });

  it("does not trust the browser: nothing is recorded unless Cashfree reports a successful payment", async () => {
    const { service, world, confirmInput, captured } = build();
    world.orderPayments.set(ORDER, [captured({ payment_status: "PENDING" }), captured({ cf_payment_id: "5114910000003", payment_status: "USER_DROPPED" })]);
    await service.confirmCheckout("tok-1", confirmInput());
    expect(world.payments).toHaveLength(0);
  });

  it("leaves the link open (to be recorded later) when Cashfree can't be reached", async () => {
    const { service, world, confirmInput } = build({ cashfreeDown: true });
    const view = await service.confirmCheckout("tok-1", confirmInput());
    expect(view.status).toBe("ACTIVE");
    expect(world.payments).toHaveLength(0);
  });
});

describe("reconciliation", () => {
  it("records a successful payment the webhook missed", async () => {
    const { service, world, captured } = build();
    world.orderPayments.set(ORDER, [captured({ payment_status: "FAILED", cf_payment_id: "5114910000008" }), captured()]);
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 1 });
    expect(world.payments).toHaveLength(1);
    expect(world.link.status).toBe("PAID");
  });

  it("records nothing when the order has no successful payment, and is safe to repeat", async () => {
    const { service, world, captured } = build();
    world.orderPayments.set(ORDER, [captured({ payment_status: "FAILED" })]);
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 0 });
    world.orderPayments.set(ORDER, [captured()]);
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 1 });
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 0, recorded: 0 }); // now PAID, no longer open
    expect(world.payments).toHaveLength(1);
  });

  it("carries on when Cashfree errors, and does nothing when it isn't connected", async () => {
    expect(await build({ cashfreeDown: true }).service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 0 });
    expect(await build({ connected: false }).service.reconcileGatewayPayments()).toEqual({ checked: 0, recorded: 0 });
  });
});

describe("starting a Cashfree checkout", () => {
  it("creates one order for the link, in rupees, and reuses it on the next attempt", async () => {
    const { service, world } = build({ orderId: null });
    const first = await service.startCheckout("tok-1");
    expect(first).toMatchObject({ gateway: "cashfree", amount: 25_000, orderId: ORDER, cashfree: { paymentSessionId: "session_1", mode: "sandbox" } });
    expect(world.ordersCreated).toHaveLength(1);
    expect(world.ordersCreated[0]).toMatchObject({
      order_id: ORDER,
      order_amount: 25_000,
      order_currency: "INR",
      order_note: "Booking TVB-26-000001",
      customer_details: { customer_id: "cust1", customer_name: "Asha Patil", customer_email: "asha@example.com", customer_phone: "9876501234" },
      order_meta: { return_url: "http://app.test/pay/tok-1" },
    });
    expect(world.link.gatewayOrderId).toBe(ORDER);

    const second = await service.startCheckout("tok-1");
    expect(second).toMatchObject({ orderId: ORDER, cashfree: { paymentSessionId: "session_existing" } });
    expect(world.ordersCreated).toHaveLength(1); // a payment started in an older tab still matches this link
  });

  it("replaces a test-gateway order id left over from before Cashfree was connected", async () => {
    const { service, world } = build({ orderId: "mock_order_abc" });
    expect((await service.startCheckout("tok-1")).orderId).toBe(ORDER);
    expect(world.ordersCreated).toHaveLength(1);
  });

  it("is only for rupee bookings, and never for a closed link", async () => {
    await expect(build({ orderId: null, currency: "USD" }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 409 });
    await expect(build({ status: "CANCELLED" }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 409 });
  });

  it("explains itself when no gateway is connected", async () => {
    await expect(build({ connected: false }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 409 });
  });

  it("reports a Cashfree outage as a friendly error, not a stack trace", async () => {
    await expect(build({ orderId: null, cashfreeDown: true }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 502 });
  });
});
