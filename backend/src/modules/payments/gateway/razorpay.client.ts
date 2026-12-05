import { createHmac, timingSafeEqual } from "node:crypto";
import type { GatewayEvent } from "./mock-gateway";

const API = "https://api.razorpay.com/v1";
const TIMEOUT_MS = 15_000;

/** Anything that went wrong talking to Razorpay, worded so it can be shown to staff. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }

  /**
   * True when Razorpay clearly refused the request (a 4xx other than "try again"), so nothing happened on its side.
   * False when we can't be sure: no answer, a timeout or a server error — the action may or may not have gone through.
   */
  get definitive() {
    return this.status !== undefined && this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
  /** Only needed to verify webhooks; orders, confirmation and reconciliation work without it. */
  webhookSecret?: string | null;
}

/** A refund as Razorpay reports it. Amounts are in paise. `notes` is an object, or an empty array when there are none. */
export interface RazorpayRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: "pending" | "processed" | "failed" | string;
  receipt?: string | null;
  notes?: Record<string, string> | unknown[] | null;
}

/** A note we attached when creating the refund, read back from Razorpay's object or webhook. */
export const refundNote = (refund: Pick<RazorpayRefund, "notes">, key: string): string | null => {
  const notes = refund.notes;
  if (!notes || Array.isArray(notes)) return null;
  const value = notes[key];
  return typeof value === "string" ? value : null;
};

/** The parts of a Razorpay payment we read. Amounts are in paise. */
export interface RazorpayPayment {
  id: string;
  order_id: string | null;
  status: string;
  amount: number;
  method?: string | null;
}

const hex = (value: string) => (/^[a-f0-9]+$/i.test(value) && value.length % 2 === 0 ? Buffer.from(value, "hex") : Buffer.alloc(0));

/** Constant-time comparison of two hex signatures; false (never a throw) for anything malformed. */
function sameHex(expected: string, given: string | undefined): boolean {
  const a = hex(expected);
  const b = hex(given ?? "");
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Razorpay over plain HTTPS (no SDK to keep up to date). Rupee amounts in, paise on the wire: every amount in this app is a
 * whole number of rupees, so the conversion is exact. `fetcher` is injectable so tests never touch the network.
 */
export class RazorpayClient {
  constructor(
    private readonly credentials: RazorpayCredentials,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  get keyId() {
    return this.credentials.keyId;
  }

  get testMode() {
    return this.credentials.keyId.startsWith("rzp_test_");
  }

  get hasWebhookSecret() {
    return Boolean(this.credentials.webhookSecret);
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const auth = Buffer.from(`${this.credentials.keyId}:${this.credentials.keySecret}`).toString("base64");
    // One timeout for the whole exchange, cleared as soon as it ends so no timer outlives the request.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      let res: Response;
      try {
        res = await this.fetcher(`${API}${path}`, {
          method,
          headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json", Accept: "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
      } catch {
        throw new GatewayError("Couldn't reach Razorpay. Check the connection and try again.");
      }
      const json = (await res.json().catch(() => ({}))) as { error?: { description?: string } };
      if (!res.ok) {
        const reason =
          res.status === 401
            ? "Razorpay rejected these keys. Check the key id and secret."
            : (json.error?.description ?? (res.status === 404 ? "Razorpay couldn't find that payment or order. Check the keys belong to the Razorpay account the customer paid through (test and live keys are separate)." : `Razorpay returned an error (${res.status}).`));
        throw new GatewayError(reason, res.status);
      }
      return json as T;
    } finally {
      clearTimeout(timer);
    }
  }
  /** Creates an order for `amount` rupees. The customer then pays it in Razorpay Checkout. */
  async createOrder(input: { amount: number; receipt: string; notes?: Record<string, string> }): Promise<{ id: string }> {
    if (!Number.isInteger(input.amount) || input.amount < 1) throw new GatewayError("The amount must be a whole number of rupees.");
    const order = await this.call<{ id: string }>("POST", "/orders", { amount: input.amount * 100, currency: "INR", receipt: input.receipt, notes: input.notes });
    return { id: order.id };
  }

  async fetchOrderPayments(orderId: string): Promise<RazorpayPayment[]> {
    if (!/^order_[A-Za-z0-9]+$/.test(orderId)) throw new GatewayError("Invalid order id.");
    return (await this.call<{ items?: RazorpayPayment[] }>("GET", `/orders/${orderId}/payments`)).items ?? [];
  }

  async fetchPayment(paymentId: string): Promise<RazorpayPayment> {
    if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new GatewayError("Invalid payment id.");
    return this.call<RazorpayPayment>("GET", `/payments/${paymentId}`);
  }

  /**
   * Sends `amount` rupees of a captured payment back to the customer, at normal speed (no instant-refund fee). `receipt` and `notes`
   * come back on the refund and its webhooks, which is how a refund is matched to our own record even if the answer to this call is lost.
   */
  async createRefund(input: { paymentId: string; amount: number; receipt: string; notes?: Record<string, string> }): Promise<RazorpayRefund> {
    if (!/^pay_[A-Za-z0-9]+$/.test(input.paymentId)) throw new GatewayError("Invalid payment id.");
    if (!Number.isInteger(input.amount) || input.amount < 1) throw new GatewayError("The amount must be a whole number of rupees.");
    return this.call<RazorpayRefund>("POST", `/payments/${input.paymentId}/refund`, { amount: input.amount * 100, speed: "normal", receipt: input.receipt, notes: input.notes });
  }

  async fetchRefund(refundId: string): Promise<RazorpayRefund> {
    if (!/^rfnd_[A-Za-z0-9]+$/.test(refundId)) throw new GatewayError("Invalid refund id.");
    return this.call<RazorpayRefund>("GET", `/refunds/${refundId}`);
  }

  async fetchPaymentRefunds(paymentId: string): Promise<RazorpayRefund[]> {
    if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) throw new GatewayError("Invalid payment id.");
    return (await this.call<{ items?: RazorpayRefund[] }>("GET", `/payments/${paymentId}/refunds`)).items ?? [];
  }

  /** A cheap authenticated call, used by the "Test connection" button. */
  async ping(): Promise<void> {
    await this.call("GET", "/orders?count=1");
  }

  /** A webhook is genuine only if its signature is the HMAC-SHA256 of the exact raw body under the webhook secret. */
  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    const secret = this.credentials.webhookSecret;
    if (!secret) return false;
    return sameHex(createHmac("sha256", secret).update(rawBody).digest("hex"), signature);
  }

  /** What Checkout hands the browser after a successful payment: HMAC-SHA256 of `order|payment` under the key secret. */
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string | undefined): boolean {
    return sameHex(createHmac("sha256", this.credentials.keySecret).update(`${orderId}|${paymentId}`).digest("hex"), signature);
  }
}

/** Turns a captured payment fetched from the API into the event shape the rest of the app understands. */
export function capturedEventFromPayment(payment: RazorpayPayment, orderId: string): GatewayEvent {
  return {
    eventId: `rzp_${payment.id}`,
    dedupeKey: `razorpay:${payment.id}:captured`,
    type: "payment.captured",
    orderId,
    paymentId: payment.id,
    amount: payment.amount / 100,
    method: payment.method ?? "online",
  };
}

interface WebhookBody {
  event?: string;
  payload?: { payment?: { entity?: RazorpayPayment } };
}

/**
 * Maps a Razorpay webhook body to our event. Only payment.captured and payment.failed matter; anything else (or anything
 * malformed) is null and gets acknowledged without effect. `headerEventId` is the unique X-Razorpay-Event-Id, used as the id.
 */
export function eventFromWebhook(body: unknown, headerEventId?: string): GatewayEvent | null {
  const { event, payload } = (body ?? {}) as WebhookBody;
  const payment = payload?.payment?.entity;
  if ((event !== "payment.captured" && event !== "payment.failed") || !payment?.id || !payment.order_id || typeof payment.amount !== "number") return null;
  const type = event;
  return {
    eventId: headerEventId || `rzp_${payment.id}_${type}`,
    // One payment is credited once however it reaches us: webhook, browser confirmation or the reconciliation job.
    dedupeKey: `razorpay:${payment.id}:${type === "payment.captured" ? "captured" : "failed"}`,
    type,
    orderId: payment.order_id,
    paymentId: payment.id,
    amount: payment.amount / 100,
    method: payment.method ?? "online",
  };
}

/** A refund finishing (or failing) at Razorpay, in the shape the refund code works with. */
export interface RefundEvent {
  eventId: string;
  /** One key per refund and outcome, so the webhook, the reconciliation job and a repeat delivery all collapse into one. */
  dedupeKey: string;
  type: "refund.processed" | "refund.failed";
  refundId: string;
  paymentId: string;
  /** Rupees. */
  amount: number;
  /** Our own payment row for this refund, when we started it (read from the note we attached). */
  rowId: string | null;
}

interface RefundWebhookBody {
  event?: string;
  payload?: { refund?: { entity?: RazorpayRefund } };
}

/** Maps refund.processed and refund.failed webhooks. Anything else (refund.created, speed changes …) is null: acknowledged, not acted on. */
export function refundEventFromWebhook(body: unknown, headerEventId?: string): RefundEvent | null {
  const { event, payload } = (body ?? {}) as RefundWebhookBody;
  const refund = payload?.refund?.entity;
  if ((event !== "refund.processed" && event !== "refund.failed") || !refund?.id || !refund.payment_id || typeof refund.amount !== "number") return null;
  return refundEventFromRefund(refund, event === "refund.processed" ? "processed" : "failed", headerEventId);
}

/** The same event built from a refund fetched from the API (used by reconciliation), so every route shares one dedupe key. */
export function refundEventFromRefund(refund: RazorpayRefund, outcome: "processed" | "failed", headerEventId?: string): RefundEvent {
  return {
    eventId: headerEventId || `rzp_${refund.id}_${outcome}`,
    dedupeKey: `razorpay:${refund.id}:refund-${outcome}`,
    type: outcome === "processed" ? "refund.processed" : "refund.failed",
    refundId: refund.id,
    paymentId: refund.payment_id,
    amount: refund.amount / 100,
    rowId: refundNote(refund, "paymentRowId"),
  };
}
