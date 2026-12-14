import { createHmac } from "node:crypto";
import { Prisma } from "@prisma/client";
import { PaymentLinksService } from "./payment-links.service";
import { RazorpayClient } from "../gateway/razorpay.client";

const KEY_ID = "rzp_test_AbCdEf123456";
const KEY_SECRET = "key-secret-for-tests-only";
const WEBHOOK_SECRET = "webhook-secret-for-tests";
const ORDER = "order_TESTORDER001";
const PAY = "pay_TESTPAYMENT01";

const sign = (secret: string, data: string | Buffer) => createHmac("sha256", secret).update(data).digest("hex");
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Options {
  amount?: number;
  status?: "ACTIVE" | "EXPIRED" | "CANCELLED" | "PAID";
  orderId?: string | null;
  currency?: string;
  connected?: boolean;
  webhookSecret?: boolean;
  razorpayDown?: boolean;
  /** Open invoices on the booking, to test which one an online payment is attached to. */
  openInvoices?: { id: string }[];
  /** What is still owing on the booking, for the reminder pay links. */
  owing?: number;
}

/** An in-memory stand-in for the database and for Razorpay, so the real service code runs end to end. */
function build(options: Options = {}) {
  const world = {
    link: {
      id: "link-1",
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
    razorpayPayments: new Map<string, Record<string, unknown>>(),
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
      findMany: async () => (world.link.gatewayOrderId?.startsWith("order_") && ["ACTIVE", "EXPIRED"].includes(world.link.status) ? [world.link] : []),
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
    if (options.razorpayDown) throw new TypeError("fetch failed");
    const path = url.replace("https://api.razorpay.com/v1", "");
    if (init.method === "POST" && path === "/orders") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      world.ordersCreated.push(body);
      return respond(200, { id: `order_CREATED${world.ordersCreated.length}00` });
    }
    const payment = path.match(/^\/payments\/(pay_\w+)$/);
    if (payment) return world.razorpayPayments.has(payment[1]!) ? respond(200, world.razorpayPayments.get(payment[1]!)) : respond(404, { error: { description: "not found" } });
    const forOrder = path.match(/^\/orders\/(order_\w+)\/payments$/);
    if (forOrder) return respond(200, { items: world.orderPayments.get(forOrder[1]!) ?? [] });
    return respond(404, { error: { description: "unexpected call " + path } });
  }) as unknown as typeof fetch;

  const client = new RazorpayClient({ keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: options.webhookSecret === false ? null : WEBHOOK_SECRET }, fetcher);
  const gateways = {
    razorpay: async () => (options.connected === false ? null : { client, enabled: true, source: "settings" as const, verifiedAt: null }),
    active: async () => (options.connected === false ? null : { name: "razorpay" as const, client }),
    activeName: async () => (options.connected === false ? null : ("razorpay" as const)),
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

  const captured = (overrides: Record<string, unknown> = {}) => ({ id: PAY, order_id: ORDER, status: "captured", amount: world.link.amount * 100, method: "upi", ...overrides });
  const webhookBody = (event: string, entity: Record<string, unknown> = captured()) => Buffer.from(JSON.stringify({ event, payload: event.startsWith("refund.") ? { refund: { entity } } : { payment: { entity } } }));
  const deliver = (event: string, payment?: Record<string, unknown>, eventId = "evt_1") => {
    const raw = webhookBody(event, payment);
    return service.handleRazorpayWebhook(raw, sign(WEBHOOK_SECRET, raw), eventId);
  };
  const confirmInput = (paymentId = PAY, orderId = ORDER) => ({ orderId, paymentId, signature: sign(KEY_SECRET, `${orderId}|${paymentId}`) });

  return { service, world, deliver, webhookBody, captured, confirmInput };
}

describe("Razorpay webhook", () => {
  it("records a captured payment: a verified GATEWAY collection, the link paid, a receipt sent", async () => {
    const { world, deliver } = build();
    expect(await deliver("payment.captured")).toEqual({ status: "processed" });
    expect(world.payments).toHaveLength(1);
    expect(world.payments[0]).toMatchObject({ bookingId: "booking-1", direction: "COLLECTION", method: "GATEWAY", amount: 25_000, status: "VERIFIED", gatewayRef: PAY, paymentLinkId: "link-1" });
    expect(world.link.status).toBe("PAID");
    expect(world.link.paidAt).toBeInstanceOf(Date);
    expect(world.receipts).toHaveLength(1);
    expect([...world.inbound.values()][0]).toMatchObject({ status: "PROCESSED" });
  });

  it("rejects a bad signature before looking at the body, and records nothing", async () => {
    const { service, world, webhookBody } = build();
    const raw = webhookBody("payment.captured");
    await expect(service.handleRazorpayWebhook(raw, sign("wrong-secret", raw), "evt_1")).rejects.toMatchObject({ status: 401 });
    await expect(service.handleRazorpayWebhook(raw, undefined, "evt_1")).rejects.toMatchObject({ status: 401 });
    await expect(service.handleRazorpayWebhook(Buffer.from(raw.toString() + " "), sign(WEBHOOK_SECRET, raw), "evt_1")).rejects.toMatchObject({ status: 401 });
    expect(world.payments).toHaveLength(0);
    expect(world.inbound.size).toBe(0);
  });

  it("is not available when Razorpay or its webhook secret isn't configured", async () => {
    for (const options of [{ connected: false }, { webhookSecret: false }]) {
      const { service, world, webhookBody } = build(options);
      const raw = webhookBody("payment.captured");
      await expect(service.handleRazorpayWebhook(raw, sign(WEBHOOK_SECRET, raw), "evt_1")).rejects.toMatchObject({ status: 404 });
      expect(world.payments).toHaveLength(0);
    }
  });

  it("credits a payment once however many times Razorpay delivers it", async () => {
    const { world, deliver } = build();
    expect(await deliver("payment.captured", undefined, "evt_1")).toEqual({ status: "processed" });
    expect(await deliver("payment.captured", undefined, "evt_1")).toEqual({ status: "duplicate" });
    expect(await deliver("payment.captured", undefined, "evt_2")).toEqual({ status: "duplicate" }); // a different event id for the same payment
    expect(world.payments).toHaveLength(1);
  });

  it("does not record a payment whose amount differs from the link", async () => {
    const { world, deliver, captured } = build();
    expect(await deliver("payment.captured", captured({ amount: 1_000_00 }))).toEqual({ status: "ignored" });
    expect(await deliver("payment.captured", captured({ id: "pay_FRACTION0001", amount: 25_000 * 100 + 50 }))).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
    expect(world.link.status).toBe("ACTIVE");
    expect([...world.inbound.values()].map((r) => r.status)).toEqual(["FAILED", "FAILED"]);
  });

  it("ignores a payment for an order it doesn't know", async () => {
    const { world, deliver, captured } = build();
    expect(await deliver("payment.captured", captured({ order_id: "order_SOMEONEELSE1" }))).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
  });

  it("notes a failed payment but leaves the link open for another try", async () => {
    const { world, deliver, captured } = build();
    expect(await deliver("payment.failed", captured({ status: "failed" }))).toEqual({ status: "processed" });
    expect(world.payments).toHaveLength(0);
    expect(world.link.status).toBe("ACTIVE");
  });

  it("hands refund events to the refund code, and never treats them as payments", async () => {
    const { service, world, webhookBody } = build();
    const raw = webhookBody("refund.processed", { id: "rfnd_REFUND000001", payment_id: PAY, amount: 1_000_00, status: "processed", notes: { paymentRowId: "row-1" } });
    expect(await service.handleRazorpayWebhook(raw, sign(WEBHOOK_SECRET, raw), "evt_refund")).toEqual({ status: "processed" });
    expect(world.refundEvents).toHaveLength(1);
    expect(world.refundEvents[0]).toMatchObject({ type: "refund.processed", refundId: "rfnd_REFUND000001", paymentId: PAY, amount: 1000, rowId: "row-1" });
    expect(world.payments).toHaveLength(0);
    expect(world.link.status).toBe("ACTIVE");
  });

  it("acknowledges other Razorpay events without doing anything", async () => {
    const { world, deliver } = build();
    expect(await deliver("refund.created")).toEqual({ status: "ignored" });
    expect(await deliver("order.paid")).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
    expect(world.refundEvents).toHaveLength(0);
    expect(world.inbound.size).toBe(0);
  });

  it("still records money that arrives after the link expired", async () => {
    const { world, deliver } = build({ status: "EXPIRED" });
    expect(await deliver("payment.captured")).toEqual({ status: "processed" });
    expect(world.link.status).toBe("PAID");
    expect(world.payments).toHaveLength(1);
  });

  it("does not credit a link that is already paid", async () => {
    const { world, deliver } = build({ status: "PAID" });
    expect(await deliver("payment.captured")).toEqual({ status: "ignored" });
    expect(world.payments).toHaveLength(0);
  });

  it("lets a retry succeed after a failure part-way, instead of treating it as a repeat", async () => {
    const { world, deliver } = build();
    world.failTransaction = true;
    await expect(deliver("payment.captured")).rejects.toThrow("database went away");
    expect(world.payments).toHaveLength(0);
    expect(world.inbound.size).toBe(0); // forgotten, so Razorpay's retry isn't turned away

    world.failTransaction = false;
    expect(await deliver("payment.captured")).toEqual({ status: "processed" });
    expect(world.payments).toHaveLength(1);
  });
});

describe("an online payment and the customer's invoice", () => {
  it("is attached to the booking's only open invoice, so its balance drops and the lead can be won", async () => {
    const { world, deliver } = build({ openInvoices: [{ id: "inv-1" }] });
    await deliver("payment.captured");
    expect(world.payments[0]).toMatchObject({ invoiceId: "inv-1", amount: 25_000 });
    expect(world.leadChecks).toEqual(["inv-1"]);
  });

  it("is left unattached when there is no open invoice, or several (staff decide which)", async () => {
    for (const openInvoices of [[], [{ id: "a" }, { id: "b" }]]) {
      const { world, deliver } = build({ openInvoices });
      await deliver("payment.captured");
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
  it("re-checks the payment with Razorpay, then records it", async () => {
    const { service, world, confirmInput, captured } = build();
    world.razorpayPayments.set(PAY, captured());
    const view = await service.confirmCheckout("tok-1", confirmInput());
    expect(view.status).toBe("PAID");
    expect(world.payments).toHaveLength(1);
    expect(world.payments[0]).toMatchObject({ amount: 25_000, gatewayRef: PAY });
  });

  it("records it once even when the webhook and the browser both report it", async () => {
    const { service, world, deliver, confirmInput, captured } = build();
    world.razorpayPayments.set(PAY, captured());
    await deliver("payment.captured");
    await service.confirmCheckout("tok-1", confirmInput());
    expect(world.payments).toHaveLength(1);
  });

  it("refuses a signature that doesn't match, without asking Razorpay or recording anything", async () => {
    const { service, world, confirmInput, captured } = build();
    world.razorpayPayments.set(PAY, captured());
    await expect(service.confirmCheckout("tok-1", { ...confirmInput(), signature: "0".repeat(64) })).rejects.toMatchObject({ status: 400 });
    expect(world.payments).toHaveLength(0);
  });

  it("refuses an order that isn't this link's", async () => {
    const { service, world, confirmInput } = build();
    await expect(service.confirmCheckout("tok-1", confirmInput(PAY, "order_ANOTHERORDER1"))).rejects.toMatchObject({ status: 409 });
    expect(world.payments).toHaveLength(0);
  });

  it("does not record a payment Razorpay says is not captured (or belongs to another order)", async () => {
    const { service, world, confirmInput, captured } = build();
    world.razorpayPayments.set(PAY, captured({ status: "authorized" }));
    await service.confirmCheckout("tok-1", confirmInput());
    expect(world.payments).toHaveLength(0);
    world.razorpayPayments.set(PAY, captured({ order_id: "order_ANOTHERORDER1" }));
    await service.confirmCheckout("tok-1", confirmInput());
    expect(world.payments).toHaveLength(0);
  });

  it("leaves the link open (to be recorded later) when Razorpay can't be reached", async () => {
    const { service, world, confirmInput } = build({ razorpayDown: true });
    const view = await service.confirmCheckout("tok-1", confirmInput());
    expect(view.status).toBe("ACTIVE");
    expect(world.payments).toHaveLength(0);
  });
});

describe("reconciliation", () => {
  it("records a captured payment the webhook missed", async () => {
    const { service, world, captured } = build();
    world.orderPayments.set(ORDER, [captured({ status: "failed", id: "pay_FAILEDONE0001" }), captured()]);
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 1 });
    expect(world.payments).toHaveLength(1);
    expect(world.link.status).toBe("PAID");
  });

  it("records nothing when the order has no captured payment, and is safe to repeat", async () => {
    const { service, world, captured } = build();
    world.orderPayments.set(ORDER, [captured({ status: "failed" })]);
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 0 });
    world.orderPayments.set(ORDER, [captured()]);
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 1 });
    expect(await service.reconcileGatewayPayments()).toEqual({ checked: 0, recorded: 0 }); // now PAID, no longer open
    expect(world.payments).toHaveLength(1);
  });

  it("carries on when Razorpay errors, and does nothing when it isn't connected", async () => {
    expect(await build({ razorpayDown: true }).service.reconcileGatewayPayments()).toEqual({ checked: 1, recorded: 0 });
    expect(await build({ connected: false }).service.reconcileGatewayPayments()).toEqual({ checked: 0, recorded: 0 });
  });
});

describe("starting a Razorpay checkout", () => {
  it("creates one order for the link, in paise, and reuses it on the next attempt", async () => {
    const { service, world } = build({ orderId: null });
    const first = await service.startCheckout("tok-1");
    expect(first).toMatchObject({ gateway: "razorpay", amount: 25_000, orderId: "order_CREATED100", razorpay: { keyId: KEY_ID, testMode: true, description: "Booking TVB-26-000001", prefill: { name: "Asha Patil", email: "asha@example.com", contact: "+919876501234" } } });
    expect(world.ordersCreated).toEqual([{ amount: 2_500_000, currency: "INR", receipt: "link-1", notes: { bookingRef: "TVB-26-000001", paymentLinkId: "link-1" } }]);
    expect(world.link.gatewayOrderId).toBe("order_CREATED100");

    const second = await service.startCheckout("tok-1");
    expect(second.orderId).toBe("order_CREATED100");
    expect(world.ordersCreated).toHaveLength(1); // a payment started in an older tab still matches this link
  });

  it("replaces a test-gateway order id left over from before Razorpay was connected", async () => {
    const { service, world } = build({ orderId: "mock_order_abc" });
    const order = await service.startCheckout("tok-1");
    expect(order.orderId).toBe("order_CREATED100");
    expect(world.ordersCreated).toHaveLength(1);
  });

  it("is only for rupee bookings, and never for a closed link", async () => {
    await expect(build({ orderId: null, currency: "USD" }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 409 });
    await expect(build({ status: "CANCELLED" }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 409 });
  });

  it("explains itself when no gateway is connected", async () => {
    await expect(build({ connected: false }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 409 });
  });

  it("reports a Razorpay outage as a friendly error, not a stack trace", async () => {
    await expect(build({ orderId: null, razorpayDown: true }).service.startCheckout("tok-1")).rejects.toMatchObject({ status: 502 });
  });
});
