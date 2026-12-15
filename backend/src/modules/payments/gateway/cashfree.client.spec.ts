import { createHmac } from "node:crypto";
import { CashfreeClient, eventFromWebhook, GatewayError, isCashfreeOrderId, orderIdFor, refundEventFromWebhook, refundIdFor, rowIdFromRefundId } from "./cashfree.client";

const SECRET = "cfsk_ma_test_secret_for_tests_only";
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const client = (fetcher: typeof fetch, mode: "sandbox" | "production" = "sandbox") => new CashfreeClient({ appId: "TEST10000app", secretKey: SECRET, mode }, fetcher);

describe("calling Cashfree", () => {
  it("sends the App ID, secret and API version, to the host that matches the mode", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => (calls.push({ url, init }), respond(200, []))) as unknown as typeof fetch;
    await client(fetcher).fetchOrderPayments("mk_order-1");
    await client(fetcher, "production").fetchOrderPayments("mk_order-1");
    expect(calls[0]!.url).toBe("https://sandbox.cashfree.com/pg/orders/mk_order-1/payments");
    expect(calls[1]!.url).toBe("https://api.cashfree.com/pg/orders/mk_order-1/payments");
    expect(calls[0]!.init.headers).toMatchObject({ "x-client-id": "TEST10000app", "x-client-secret": SECRET, "x-api-version": "2023-08-01" });
  });

  it("creates an order in whole rupees with a 10-digit phone, and only sends an https notify url", async () => {
    const bodies: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const fetcher = (async (_url: string, init: RequestInit) => (bodies.push(JSON.parse(String(init.body))), respond(200, { payment_session_id: "sess" }))) as unknown as typeof fetch;
    const base = { orderId: "mk_x", amount: 500, returnUrl: "http://localhost:5173/pay/t", expiresAt: new Date("2030-01-01T00:00:00Z") };
    await client(fetcher).createOrder({ ...base, customer: { id: "c1", name: "A", email: null, phone: "+91 98765-01234" }, notifyUrl: "http://localhost:4000/hook" });
    await client(fetcher).createOrder({ ...base, customer: { id: "c1", name: "A", email: "a@x.com", phone: "123" }, notifyUrl: "https://app.test/hook" });
    expect(bodies[0]).toMatchObject({ order_amount: 500, order_currency: "INR", customer_details: { customer_phone: "9876501234" }, order_expiry_time: "2030-01-01T00:00:00.000Z" });
    expect(bodies[0]!.customer_details).not.toHaveProperty("customer_email");
    expect(bodies[0]!.order_meta).toEqual({ return_url: "http://localhost:5173/pay/t" });
    expect(bodies[1]).toMatchObject({ customer_details: { customer_phone: "9999999999", customer_email: "a@x.com" }, order_meta: { notify_url: "https://app.test/hook" } });
    await expect(client(fetcher).createOrder({ ...base, amount: 10.5, customer: { id: "c", name: "A", email: null, phone: null } })).rejects.toBeInstanceOf(GatewayError);
  });

  it("words a 401 as a keys problem and treats 4xx as definitive but 5xx and timeouts as unclear", async () => {
    const make = (status: number) => client((async () => respond(status, { message: "nope" })) as unknown as typeof fetch);
    const unauthorised = await make(401).fetchOrderPayments("mk_o1").catch((e: GatewayError) => e);
    expect(unauthorised).toMatchObject({ status: 401, definitive: true });
    expect((unauthorised as GatewayError).message).toMatch(/rejected these keys/);
    expect(await make(400).fetchOrderPayments("mk_o1").catch((e: GatewayError) => e.definitive)).toBe(true);
    expect(await make(500).fetchOrderPayments("mk_o1").catch((e: GatewayError) => e.definitive)).toBe(false);
    expect(await make(429).fetchOrderPayments("mk_o1").catch((e: GatewayError) => e.definitive)).toBe(false);
    const down = client((async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch);
    expect(await down.fetchOrderPayments("mk_o1").catch((e: GatewayError) => e.definitive)).toBe(false);
  });

  it("returns null for a refund Cashfree has no record of", async () => {
    expect(await client((async () => respond(404, { message: "not found" })) as unknown as typeof fetch).fetchRefund("mk_o1", "rfabc")).toBeNull();
  });

  it("treats 404 as proof the keys work when pinging, and 401 as proof they don't", async () => {
    await expect(client((async () => respond(404, {})) as unknown as typeof fetch).ping()).resolves.toBeUndefined();
    await expect(client((async () => respond(401, {})) as unknown as typeof fetch).ping()).rejects.toMatchObject({ status: 401 });
  });

  it("won't put a hand-crafted order id into a URL", async () => {
    await expect(client(fetch).fetchOrderPayments("../../x")).rejects.toBeInstanceOf(GatewayError);
  });
});

describe("webhook signatures", () => {
  const body = '{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"payment":{"payment_amount":170.00}}}';
  const sign = (timestamp: string, raw: string) => createHmac("sha256", SECRET).update(timestamp + raw).digest("base64");
  const c = client(fetch);

  it("accepts base64(HMAC-SHA256(timestamp + raw body))", () => {
    expect(c.verifyWebhookSignature(body, "1760000000000", sign("1760000000000", body))).toBe(true);
    expect(c.verifyWebhookSignature(Buffer.from(body), "1760000000000", sign("1760000000000", body))).toBe(true);
  });

  it("rejects a different body, timestamp or secret, and anything malformed, without throwing", () => {
    const good = sign("1760000000000", body);
    expect(c.verifyWebhookSignature(body.replace("170.00", "170"), "1760000000000", good)).toBe(false); // re-serialised JSON would break the signature too
    expect(c.verifyWebhookSignature(body, "1760000000001", good)).toBe(false);
    expect(c.verifyWebhookSignature(body, "1760000000000", createHmac("sha256", "other").update("1760000000000" + body).digest("base64"))).toBe(false);
    for (const bad of [undefined, "", "not base64!!", "AAAA"]) expect(c.verifyWebhookSignature(body, "1760000000000", bad)).toBe(false);
    expect(c.verifyWebhookSignature(body, undefined, good)).toBe(false);
  });
});

describe("ids", () => {
  it("makes order ids Cashfree accepts, and recognises only its own", () => {
    const id = orderIdFor("11111111-2222-3333-4444-555555555555");
    expect(id).toMatch(/^[A-Za-z0-9_-]{3,45}$/);
    expect(isCashfreeOrderId(id)).toBe(true);
    for (const other of ["mock_order_abc", "order_Razorpay1234567890", null, undefined, ""]) expect(isCashfreeOrderId(other)).toBe(false);
  });

  it("round-trips a payment row id through a refund id of at most 40 letters and digits", () => {
    const row = "aaaaaaaa-bbbb-4ccc-8ddd-000000000001";
    const refundId = refundIdFor(row);
    expect(refundId).toMatch(/^[A-Za-z0-9]{3,40}$/);
    expect(rowIdFromRefundId(refundId)).toBe(row);
    expect(rowIdFromRefundId("made-in-the-dashboard")).toBeNull();
  });
});

describe("reading webhooks", () => {
  const payment = (status: string, amount = 2500) => ({ cf_payment_id: 99, payment_status: status, payment_amount: amount, payment_group: "upi" });

  it("maps success and failure to events keyed by the payment, and ignores the rest", () => {
    const ok = eventFromWebhook({ type: "PAYMENT_SUCCESS_WEBHOOK", data: { order: { order_id: "mk_o1" }, payment: payment("SUCCESS") } });
    expect(ok).toMatchObject({ type: "payment.captured", orderId: "mk_o1", paymentId: "99", amount: 2500, method: "upi", dedupeKey: "cashfree:99:captured" });
    expect(eventFromWebhook({ type: "PAYMENT_FAILED_WEBHOOK", data: { order: { order_id: "mk_o1" }, payment: payment("FAILED") } })).toMatchObject({ type: "payment.failed", dedupeKey: "cashfree:99:failed" });
    for (const body of [{ type: "PAYMENT_USER_DROPPED_WEBHOOK", data: { order: { order_id: "o" }, payment: payment("USER_DROPPED") } }, { type: "PAYMENT_SUCCESS_WEBHOOK", data: {} }, null, "x", {}]) expect(eventFromWebhook(body)).toBeNull();
  });

  it("maps a finished or cancelled refund, and ignores one still in progress", () => {
    const refund = (status: string) => ({ type: "REFUND_STATUS_WEBHOOK", data: { refund: { cf_refund_id: 7, refund_id: refundIdFor("aaaaaaaa-bbbb-4ccc-8ddd-000000000001"), order_id: "mk_o1", cf_payment_id: 99, refund_amount: 1000, refund_status: status } } });
    expect(refundEventFromWebhook(refund("SUCCESS"))).toMatchObject({ type: "refund.processed", refundId: "7", amount: 1000, rowId: "aaaaaaaa-bbbb-4ccc-8ddd-000000000001", dedupeKey: "cashfree:7:refund-processed" });
    expect(refundEventFromWebhook(refund("CANCELLED"))).toMatchObject({ type: "refund.failed" });
    expect(refundEventFromWebhook(refund("PENDING"))).toBeNull();
    expect(refundEventFromWebhook({ type: "PAYMENT_SUCCESS_WEBHOOK" })).toBeNull();
  });
});
