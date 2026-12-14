import { createHmac } from "node:crypto";
import { capturedEventFromPayment, eventFromWebhook, GatewayError, RazorpayClient, refundEventFromRefund, refundEventFromWebhook, refundNote } from "./razorpay.client";

const KEY_ID = "rzp_test_AbCdEf123456";
const KEY_SECRET = "key-secret-for-tests-only";
const WEBHOOK_SECRET = "webhook-secret-for-tests";

const sign = (secret: string, data: string | Buffer) => createHmac("sha256", secret).update(data).digest("hex");
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function build(fetcher: typeof fetch = (async () => respond(200, {})) as typeof fetch, webhookSecret: string | null = WEBHOOK_SECRET) {
  return new RazorpayClient({ keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret }, fetcher);
}

describe("RazorpayClient signatures", () => {
  const body = JSON.stringify({ event: "payment.captured", payload: {} });

  it("accepts a webhook signed with the webhook secret over the exact body", () => {
    expect(build().verifyWebhookSignature(body, sign(WEBHOOK_SECRET, body))).toBe(true);
    expect(build().verifyWebhookSignature(Buffer.from(body), sign(WEBHOOK_SECRET, body))).toBe(true);
  });

  it("rejects a tampered body, a wrong secret, a missing or malformed signature", () => {
    const good = sign(WEBHOOK_SECRET, body);
    expect(build().verifyWebhookSignature(body + " ", good)).toBe(false);
    expect(build().verifyWebhookSignature(body, sign("another-secret", body))).toBe(false);
    expect(build().verifyWebhookSignature(body, undefined)).toBe(false);
    expect(build().verifyWebhookSignature(body, "")).toBe(false);
    expect(build().verifyWebhookSignature(body, "not-hex-at-all")).toBe(false);
    expect(build().verifyWebhookSignature(body, good.slice(0, 20))).toBe(false);
  });

  it("rejects every webhook when no webhook secret is configured", () => {
    expect(build(undefined, null).verifyWebhookSignature(body, sign("", body))).toBe(false);
    expect(build(undefined, null).hasWebhookSecret).toBe(false);
  });

  it("verifies the checkout signature as HMAC(order|payment) under the key secret", () => {
    const good = sign(KEY_SECRET, "order_ABC123456|pay_XYZ123456");
    expect(build().verifyCheckoutSignature("order_ABC123456", "pay_XYZ123456", good)).toBe(true);
    expect(build().verifyCheckoutSignature("order_ABC123456", "pay_OTHER12345", good)).toBe(false);
    expect(build().verifyCheckoutSignature("order_ABC123456", "pay_XYZ123456", sign(WEBHOOK_SECRET, "order_ABC123456|pay_XYZ123456"))).toBe(false);
    expect(build().verifyCheckoutSignature("order_ABC123456", "pay_XYZ123456", undefined)).toBe(false);
  });

  it("knows test from live keys", () => {
    expect(build().testMode).toBe(true);
    expect(new RazorpayClient({ keyId: "rzp_live_AbCdEf123456", keySecret: "x".repeat(12) }).testMode).toBe(false);
  });
});

describe("RazorpayClient requests", () => {
  it("creates an order in paise, authenticated with the key pair", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = build((async (url: string, init: RequestInit) => (calls.push({ url, init }), respond(200, { id: "order_NEW123456" }))) as unknown as typeof fetch);
    await expect(client.createOrder({ amount: 12_500, receipt: "link-1", notes: { bookingRef: "TVB-26-000001" } })).resolves.toEqual({ id: "order_NEW123456" });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.razorpay.com/v1/orders");
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64")}`);
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ amount: 1_250_000, currency: "INR", receipt: "link-1", notes: { bookingRef: "TVB-26-000001" } });
  });

  it("refuses an amount that isn't a whole number of rupees, without calling Razorpay", async () => {
    let called = false;
    const client = build((async () => ((called = true), respond(200, {}))) as unknown as typeof fetch);
    await expect(client.createOrder({ amount: 10.5, receipt: "r" })).rejects.toBeInstanceOf(GatewayError);
    await expect(client.createOrder({ amount: 0, receipt: "r" })).rejects.toBeInstanceOf(GatewayError);
    expect(called).toBe(false);
  });

  it("turns a 401 into a message about the keys, and Razorpay's own description otherwise", async () => {
    await expect(build((async () => respond(401, { error: { description: "Authentication failed" } })) as unknown as typeof fetch).ping()).rejects.toThrow(/rejected these keys/);
    await expect(build((async () => respond(400, { error: { description: "The amount must be at least INR 1.00" } })) as unknown as typeof fetch).createOrder({ amount: 5, receipt: "r" })).rejects.toThrow(/at least INR 1/);
  });

  it("explains a 404 as a mismatch between the keys and the payment, since that is what it means in practice", async () => {
    const client = build((async () => respond(404, {})) as unknown as typeof fetch);
    await expect(client.createRefund({ paymentId: "pay_ABC123456", amount: 10, receipt: "r" })).rejects.toThrow(/keys belong to the Razorpay account the customer paid through/);
  });

  it("turns a network failure into a friendly error", async () => {
    const client = build((async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    await expect(client.ping()).rejects.toThrow(/Couldn't reach Razorpay/);
  });

  it("only accepts well-formed ids, so a browser can't steer a request to another path", async () => {
    let called = false;
    const client = build((async () => ((called = true), respond(200, { items: [] }))) as unknown as typeof fetch);
    await expect(client.fetchPayment("pay_ABC/../../orders")).rejects.toBeInstanceOf(GatewayError);
    await expect(client.fetchPayment("order_ABC123456")).rejects.toBeInstanceOf(GatewayError);
    await expect(client.fetchOrderPayments("pay_ABC123456")).rejects.toBeInstanceOf(GatewayError);
    await expect(client.fetchOrderPayments("order_ABC?x=1")).rejects.toBeInstanceOf(GatewayError);
    expect(called).toBe(false);
    await expect(client.fetchOrderPayments("order_ABC123456")).resolves.toEqual([]);
    expect(called).toBe(true);
  });
});

const webhook = (event: string, payment: Record<string, unknown>) => ({ event, payload: { payment: { entity: payment } } });

describe("eventFromWebhook", () => {
  const entity = { id: "pay_ABC123456", order_id: "order_XYZ123456", amount: 2_500_000, method: "upi", status: "captured" };

  it("maps a captured payment: paise become rupees, and one key per payment", () => {
    expect(eventFromWebhook(webhook("payment.captured", entity), "evt_header_1")).toEqual({
      eventId: "evt_header_1",
      dedupeKey: "razorpay:pay_ABC123456:captured",
      type: "payment.captured",
      orderId: "order_XYZ123456",
      paymentId: "pay_ABC123456",
      amount: 25_000,
      method: "upi",
    });
  });

  it("maps a failed payment and falls back to a derived event id without the header", () => {
    const event = eventFromWebhook(webhook("payment.failed", { ...entity, status: "failed" }));
    expect(event).toMatchObject({ type: "payment.failed", eventId: "rzp_pay_ABC123456_payment.failed", dedupeKey: "razorpay:pay_ABC123456:failed" });
  });

  it("keeps fractional rupees visible so the amount check can reject them", () => {
    expect(eventFromWebhook(webhook("payment.captured", { ...entity, amount: 1050 }))!.amount).toBe(10.5);
  });

  it("ignores other events and malformed bodies", () => {
    expect(eventFromWebhook(webhook("refund.processed", entity))).toBeNull();
    expect(eventFromWebhook(webhook("order.paid", entity))).toBeNull();
    expect(eventFromWebhook({ event: "payment.captured" })).toBeNull();
    expect(eventFromWebhook(webhook("payment.captured", { ...entity, order_id: null }))).toBeNull();
    expect(eventFromWebhook(webhook("payment.captured", { ...entity, amount: "2500" }))).toBeNull();
    expect(eventFromWebhook(null)).toBeNull();
    expect(eventFromWebhook("nope")).toBeNull();
  });
});

describe("capturedEventFromPayment", () => {
  it("builds the same event the webhook would, so all routes share one idempotency key", () => {
    const payment = { id: "pay_ABC123456", order_id: "order_XYZ123456", status: "captured", amount: 500_000, method: "card" };
    const fromApi = capturedEventFromPayment(payment, "order_XYZ123456");
    const fromWebhook = eventFromWebhook(webhook("payment.captured", payment), "evt_1")!;
    expect(fromApi.dedupeKey).toBe(fromWebhook.dedupeKey);
    expect(fromApi).toMatchObject({ type: "payment.captured", amount: 5000, paymentId: "pay_ABC123456", orderId: "order_XYZ123456", method: "card" });
  });
});

describe("RazorpayClient refunds", () => {
  it("sends a refund in paise at normal speed, with the receipt and notes that let us match it later", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = build((async (url: string, init: RequestInit) => (calls.push({ url, init }), respond(200, { id: "rfnd_NEW1234567", payment_id: "pay_ABC123456", amount: 500_000, status: "pending" }))) as unknown as typeof fetch);
    const refund = await client.createRefund({ paymentId: "pay_ABC123456", amount: 5000, receipt: "TVR-26-000007", notes: { paymentRowId: "row-1" } });
    expect(refund).toMatchObject({ id: "rfnd_NEW1234567", status: "pending" });
    expect(calls[0]!.url).toBe("https://api.razorpay.com/v1/payments/pay_ABC123456/refund");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ amount: 500_000, speed: "normal", receipt: "TVR-26-000007", notes: { paymentRowId: "row-1" } });
  });

  it("refuses a bad payment id or amount before calling Razorpay", async () => {
    let called = false;
    const client = build((async () => ((called = true), respond(200, {}))) as unknown as typeof fetch);
    await expect(client.createRefund({ paymentId: "pay_ABC/../refund", amount: 10, receipt: "r" })).rejects.toBeInstanceOf(GatewayError);
    await expect(client.createRefund({ paymentId: "order_ABC123456", amount: 10, receipt: "r" })).rejects.toBeInstanceOf(GatewayError);
    await expect(client.createRefund({ paymentId: "pay_ABC123456", amount: 10.5, receipt: "r" })).rejects.toBeInstanceOf(GatewayError);
    await expect(client.createRefund({ paymentId: "pay_ABC123456", amount: 0, receipt: "r" })).rejects.toBeInstanceOf(GatewayError);
    await expect(client.fetchRefund("pay_ABC123456")).rejects.toBeInstanceOf(GatewayError);
    await expect(client.fetchRefund("rfnd_ABC?x=1")).rejects.toBeInstanceOf(GatewayError);
    expect(called).toBe(false);
  });

  it("fetches one refund and the refunds on a payment", async () => {
    const urls: string[] = [];
    const client = build((async (url: string) => (urls.push(url), url.endsWith("/refunds") ? respond(200, { items: [{ id: "rfnd_A12345678" }] }) : respond(200, { id: "rfnd_A12345678", status: "processed" }))) as unknown as typeof fetch);
    await expect(client.fetchRefund("rfnd_A12345678")).resolves.toMatchObject({ status: "processed" });
    await expect(client.fetchPaymentRefunds("pay_ABC123456")).resolves.toHaveLength(1);
    expect(urls).toEqual(["https://api.razorpay.com/v1/refunds/rfnd_A12345678", "https://api.razorpay.com/v1/payments/pay_ABC123456/refunds"]);
  });

  it("tells a clear refusal from an uncertain failure, because only the first means nothing was sent", async () => {
    const failure = async (status: number) => {
      const client = build((async () => respond(status, { error: { description: "nope" } })) as unknown as typeof fetch);
      return client.createRefund({ paymentId: "pay_ABC123456", amount: 10, receipt: "r" }).catch((e: GatewayError) => e);
    };
    expect(await failure(400)).toMatchObject({ definitive: true, status: 400 });
    expect(await failure(401)).toMatchObject({ definitive: true });
    expect(await failure(404)).toMatchObject({ definitive: true });
    expect(await failure(429)).toMatchObject({ definitive: false });
    expect(await failure(408)).toMatchObject({ definitive: false });
    expect(await failure(500)).toMatchObject({ definitive: false });
    expect(await failure(503)).toMatchObject({ definitive: false });
    const network = build((async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);
    expect(await network.createRefund({ paymentId: "pay_ABC123456", amount: 10, receipt: "r" }).catch((e: GatewayError) => e)).toMatchObject({ definitive: false });
  });
});

describe("refund events", () => {
  const refund = { id: "rfnd_REFUND000001", payment_id: "pay_ABC123456", amount: 250_000, status: "processed", notes: { paymentRowId: "row-9" } };
  const body = (event: string, entity: unknown = refund) => ({ event, payload: { refund: { entity } } });

  it("maps refund.processed and refund.failed: paise to rupees, our row from the note, one key per refund and outcome", () => {
    expect(refundEventFromWebhook(body("refund.processed"), "evt_r1")).toEqual({
      eventId: "evt_r1",
      dedupeKey: "razorpay:rfnd_REFUND000001:refund-processed",
      type: "refund.processed",
      refundId: "rfnd_REFUND000001",
      paymentId: "pay_ABC123456",
      amount: 2500,
      rowId: "row-9",
    });
    expect(refundEventFromWebhook(body("refund.failed", { ...refund, status: "failed" }))).toMatchObject({ type: "refund.failed", dedupeKey: "razorpay:rfnd_REFUND000001:refund-failed", eventId: "rzp_rfnd_REFUND000001_failed" });
  });

  it("copes with Razorpay's empty-array notes, and with a refund made in its dashboard (no note of ours)", () => {
    expect(refundNote({ notes: [] }, "paymentRowId")).toBeNull();
    expect(refundNote({ notes: null }, "paymentRowId")).toBeNull();
    expect(refundNote({ notes: { paymentRowId: "x" } }, "paymentRowId")).toBe("x");
    expect(refundEventFromWebhook(body("refund.processed", { ...refund, notes: [] }))!.rowId).toBeNull();
  });

  it("ignores every other event and anything malformed", () => {
    expect(refundEventFromWebhook(body("refund.created"))).toBeNull();
    expect(refundEventFromWebhook(body("refund.speed_changed"))).toBeNull();
    expect(refundEventFromWebhook({ event: "payment.captured", payload: { payment: { entity: {} } } })).toBeNull();
    expect(refundEventFromWebhook(body("refund.processed", { ...refund, id: undefined }))).toBeNull();
    expect(refundEventFromWebhook(body("refund.processed", { ...refund, amount: "2500" }))).toBeNull();
    expect(refundEventFromWebhook(null)).toBeNull();
  });

  it("builds the same dedupe key from a fetched refund as from the webhook, so reconciliation can't double up", () => {
    expect(refundEventFromRefund(refund, "processed").dedupeKey).toBe(refundEventFromWebhook(body("refund.processed"), "evt")!.dedupeKey);
  });

  it("never mistakes a refund for a payment event", () => {
    expect(eventFromWebhook(body("refund.processed"))).toBeNull();
  });
});
