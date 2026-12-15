import { createHmac, timingSafeEqual } from "node:crypto";
import type { GatewayEvent } from "./mock-gateway";

const HOSTS = { sandbox: "https://sandbox.cashfree.com/pg", production: "https://api.cashfree.com/pg" } as const;
const API_VERSION = "2023-08-01";
const TIMEOUT_MS = 15_000;

export type CashfreeMode = keyof typeof HOSTS;

/** Anything that went wrong talking to Cashfree, worded so it can be shown to staff. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }

  /**
   * True when Cashfree clearly refused the request (a 4xx other than "try again"), so nothing happened on its side.
   * False when we can't be sure: no answer, a timeout or a server error — the action may or may not have gone through.
   */
  get definitive() {
    return this.status !== undefined && this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

export interface CashfreeCredentials {
  appId: string;
  /** Also signs webhooks: Cashfree has no separate webhook secret. */
  secretKey: string;
  mode: CashfreeMode;
}

/** The parts of a Cashfree payment we read. `payment_amount` is in rupees (it can carry decimals). */
export interface CashfreePayment {
  cf_payment_id: string | number;
  order_id?: string | null;
  payment_status: "SUCCESS" | "FAILED" | "PENDING" | "NOT_ATTEMPTED" | "USER_DROPPED" | "VOID" | "CANCELLED" | string;
  payment_amount: number;
  payment_group?: string | null;
}

/** A refund as Cashfree reports it. `refund_id` is the one we chose, so it ties the refund back to our own record. */
export interface CashfreeRefund {
  cf_refund_id: string | number;
  refund_id: string;
  order_id: string;
  cf_payment_id?: string | number | null;
  refund_amount: number;
  refund_status: "SUCCESS" | "PENDING" | "PENDING_APPROVAL" | "CANCELLED" | "ONHOLD" | "REJECTED" | string;
}

const b64 = (value: string) => Buffer.from(value, "base64");

/** Constant-time comparison of two base64 signatures; false (never a throw) for anything malformed. */
function sameSignature(expected: string, given: string | undefined): boolean {
  const a = b64(expected);
  const b = b64(given ?? "");
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** Our refund id for a payment row: Cashfree wants 3–40 letters and digits, so the row's uuid without dashes, behind "rf". */
export const refundIdFor = (rowId: string) => `rf${rowId.replace(/-/g, "")}`;

/** The row id back out of a refund id we made, or null for any refund that isn't ours (made in Cashfree's own dashboard). */
export function rowIdFromRefundId(refundId: string): string | null {
  const m = /^rf([a-f0-9]{8})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{4})([a-f0-9]{12})$/i.exec(refundId);
  return m ? m.slice(1).join("-").toLowerCase() : null;
}

/** Our Cashfree order id for a payment link. Letters, digits, `_` and `-` only, at most 45 characters; a uuid keeps it unique. */
export const orderIdFor = (linkId: string) => `mk_${linkId}`;
export const isCashfreeOrderId = (id: string | null | undefined): id is string => Boolean(id && /^mk_[A-Za-z0-9-]{20,40}$/.test(id));

/**
 * Cashfree over plain HTTPS (no SDK to keep up to date). Amounts are whole rupees here and on the wire. `fetcher` is injectable so
 * tests never touch the network.
 */
export class CashfreeClient {
  constructor(
    private readonly credentials: CashfreeCredentials,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  get appId() {
    return this.credentials.appId;
  }

  get mode(): CashfreeMode {
    return this.credentials.mode;
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      let res: Response;
      try {
        res = await this.fetcher(`${HOSTS[this.credentials.mode]}${path}`, {
          method,
          headers: {
            "x-client-id": this.credentials.appId,
            "x-client-secret": this.credentials.secretKey,
            "x-api-version": API_VERSION,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
      } catch {
        throw new GatewayError("Couldn't reach Cashfree. Check the connection and try again.");
      }
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        const reason =
          res.status === 401
            ? `Cashfree rejected these keys. Check the App ID and secret key, and that they are ${this.credentials.mode} keys (test and live keys are separate).`
            : (json.message ?? (res.status === 404 ? "Cashfree couldn't find that order or payment." : `Cashfree returned an error (${res.status}).`));
        throw new GatewayError(reason, res.status);
      }
      return json as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Creates an order for `amount` rupees. The browser then opens Cashfree Checkout with the returned session id. `notifyUrl` must be
   * https (Cashfree refuses anything else), so it is left out on a local server; the webhook can still be set in Cashfree's dashboard.
   */
  async createOrder(input: {
    orderId: string;
    amount: number;
    customer: { id: string; name: string; email: string | null; phone: string | null };
    returnUrl: string;
    notifyUrl?: string;
    expiresAt: Date;
    note?: string;
  }): Promise<{ paymentSessionId: string }> {
    if (!Number.isInteger(input.amount) || input.amount < 1) throw new GatewayError("The amount must be a whole number of rupees.");
    const digits = (input.customer.phone ?? "").replace(/\D/g, "");
    const order = await this.call<{ payment_session_id?: string }>("POST", "/orders", {
      order_id: input.orderId,
      order_amount: input.amount,
      order_currency: "INR",
      customer_details: {
        customer_id: input.customer.id,
        customer_name: input.customer.name,
        ...(input.customer.email ? { customer_email: input.customer.email } : {}),
        // Cashfree insists on a 10-digit number; a customer with none on file gets a placeholder so they can still pay.
        customer_phone: digits.length >= 10 ? digits.slice(-10) : "9999999999",
      },
      order_meta: { return_url: input.returnUrl, ...(input.notifyUrl?.startsWith("https://") ? { notify_url: input.notifyUrl } : {}) },
      order_expiry_time: input.expiresAt.toISOString(),
      ...(input.note ? { order_note: input.note.slice(0, 200) } : {}),
    });
    if (!order.payment_session_id) throw new GatewayError("Cashfree didn't return a payment session.");
    return { paymentSessionId: order.payment_session_id };
  }

  /** A session for an order that already exists (a second visit to the same link). Orders are reused, so fetch the session again. */
  async fetchOrderSession(orderId: string): Promise<{ paymentSessionId: string; status: string }> {
    this.assertOrderId(orderId);
    const order = await this.call<{ payment_session_id?: string; order_status?: string }>("GET", `/orders/${orderId}`);
    if (!order.payment_session_id) throw new GatewayError("Cashfree didn't return a payment session.");
    return { paymentSessionId: order.payment_session_id, status: order.order_status ?? "" };
  }

  async fetchOrderPayments(orderId: string): Promise<CashfreePayment[]> {
    this.assertOrderId(orderId);
    const payments = await this.call<CashfreePayment[] | { items?: CashfreePayment[] }>("GET", `/orders/${orderId}/payments`);
    return Array.isArray(payments) ? payments : (payments.items ?? []);
  }

  /**
   * Sends `amount` rupees of an order back to the customer at normal speed. `refundId` is ours (see `refundIdFor`): it comes back on
   * the refund and its webhooks, which is how a refund is matched to our own record even if the answer to this call is lost.
   */
  async createRefund(input: { orderId: string; refundId: string; amount: number; note: string }): Promise<CashfreeRefund> {
    this.assertOrderId(input.orderId);
    if (!Number.isInteger(input.amount) || input.amount < 1) throw new GatewayError("The amount must be a whole number of rupees.");
    return this.call<CashfreeRefund>("POST", `/orders/${input.orderId}/refunds`, {
      refund_amount: input.amount,
      refund_id: input.refundId,
      refund_note: input.note.slice(0, 100).padEnd(3, "."),
      refund_speed: "STANDARD",
    });
  }

  /** The refund with our id, or null if Cashfree has none (the request never arrived). */
  async fetchRefund(orderId: string, refundId: string): Promise<CashfreeRefund | null> {
    this.assertOrderId(orderId);
    try {
      return await this.call<CashfreeRefund>("GET", `/orders/${orderId}/refunds/${refundId}`);
    } catch (error) {
      if (error instanceof GatewayError && error.status === 404) return null;
      throw error;
    }
  }

  /** A cheap authenticated call for the "Test connection" button. Cashfree has no ping, so it asks for an order that can't exist: wrong keys give 401, right keys give 404. */
  async ping(): Promise<void> {
    try {
      await this.call("GET", "/orders/connection-check");
    } catch (error) {
      if (error instanceof GatewayError && (error.status === 404 || error.status === 400)) return;
      throw error;
    }
  }

  /** A webhook is genuine only if its signature is base64(HMAC-SHA256(timestamp + exact raw body)) under the secret key. */
  verifyWebhookSignature(rawBody: Buffer | string, timestamp: string | undefined, signature: string | undefined): boolean {
    if (!timestamp || !signature) return false;
    const body = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    return sameSignature(createHmac("sha256", this.credentials.secretKey).update(timestamp + body).digest("base64"), signature);
  }

  private assertOrderId(orderId: string) {
    if (!/^[A-Za-z0-9_-]{3,45}$/.test(orderId)) throw new GatewayError("Invalid order id.");
  }
}

/** Turns a successful payment fetched from the API into the event shape the rest of the app understands. */
export function capturedEventFromPayment(payment: CashfreePayment, orderId: string): GatewayEvent {
  const id = String(payment.cf_payment_id);
  return {
    eventId: `cf_${id}`,
    dedupeKey: `cashfree:${id}:captured`,
    type: "payment.captured",
    orderId,
    paymentId: id,
    amount: payment.payment_amount,
    method: payment.payment_group ?? "online",
  };
}

interface PaymentWebhookBody {
  type?: string;
  data?: { order?: { order_id?: string }; payment?: CashfreePayment };
}

/**
 * Maps a Cashfree webhook body to our event. Only PAYMENT_SUCCESS_WEBHOOK and PAYMENT_FAILED_WEBHOOK matter (a customer closing the
 * window is not a failure); anything else, or anything malformed, is null and gets acknowledged without effect.
 */
export function eventFromWebhook(body: unknown): GatewayEvent | null {
  const { type, data } = (body ?? {}) as PaymentWebhookBody;
  const payment = data?.payment;
  const orderId = data?.order?.order_id;
  if ((type !== "PAYMENT_SUCCESS_WEBHOOK" && type !== "PAYMENT_FAILED_WEBHOOK") || !payment?.cf_payment_id || !orderId || typeof payment.payment_amount !== "number") return null;
  const id = String(payment.cf_payment_id);
  const captured = type === "PAYMENT_SUCCESS_WEBHOOK";
  return {
    eventId: `cf_${id}_${captured ? "captured" : "failed"}`,
    // One payment is credited once however it reaches us: webhook, browser confirmation or the reconciliation job.
    dedupeKey: `cashfree:${id}:${captured ? "captured" : "failed"}`,
    type: captured ? "payment.captured" : "payment.failed",
    orderId,
    paymentId: id,
    amount: payment.payment_amount,
    method: payment.payment_group ?? "online",
  };
}

/** A refund finishing (or failing) at Cashfree, in the shape the refund code works with. */
export interface RefundEvent {
  eventId: string;
  /** One key per refund and outcome, so the webhook, the reconciliation job and a repeat delivery all collapse into one. */
  dedupeKey: string;
  type: "refund.processed" | "refund.failed";
  refundId: string;
  orderId: string;
  paymentId: string;
  /** Rupees. */
  amount: number;
  /** Our own payment row for this refund, when we started it (read from the refund id we chose). */
  rowId: string | null;
}

interface RefundWebhookBody {
  type?: string;
  data?: { refund?: CashfreeRefund };
}

/** Maps REFUND_STATUS_WEBHOOK. Only a finished refund (SUCCESS) or one given up on (CANCELLED) matters; Cashfree sends nothing for in-progress ones. */
export function refundEventFromWebhook(body: unknown): RefundEvent | null {
  const { type, data } = (body ?? {}) as RefundWebhookBody;
  if (type !== "REFUND_STATUS_WEBHOOK" || !data?.refund) return null;
  const outcome = data.refund.refund_status === "SUCCESS" ? "processed" : data.refund.refund_status === "CANCELLED" ? "failed" : null;
  return outcome ? refundEventFromRefund(data.refund, outcome) : null;
}

/** The same event built from a refund fetched from the API (used by reconciliation), so every route shares one dedupe key. */
export function refundEventFromRefund(refund: CashfreeRefund, outcome: "processed" | "failed"): RefundEvent {
  return {
    eventId: `cf_${refund.cf_refund_id}_${outcome}`,
    dedupeKey: `cashfree:${refund.cf_refund_id}:refund-${outcome}`,
    type: outcome === "processed" ? "refund.processed" : "refund.failed",
    refundId: String(refund.cf_refund_id),
    orderId: refund.order_id,
    paymentId: refund.cf_payment_id == null ? "" : String(refund.cf_payment_id),
    amount: refund.refund_amount,
    rowId: rowIdFromRefundId(refund.refund_id),
  };
}
