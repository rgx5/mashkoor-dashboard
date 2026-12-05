import { z } from "zod";
import { listQuerySchema } from "./pagination";

export const PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "UPI", "CARD", "GATEWAY", "OTHER"] as const;
/** Methods staff can record by hand — online payments are only ever created by the gateway webhook. */
export const MANUAL_PAYMENT_METHODS = ["CASH", "BANK_TRANSFER", "UPI", "CARD", "OTHER"] as const satisfies readonly PaymentMethod[];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: "Cash",
  BANK_TRANSFER: "Bank transfer",
  UPI: "UPI",
  CARD: "Card",
  GATEWAY: "Online",
  OTHER: "Other",
};

export const PAYMENT_DIRECTIONS = ["COLLECTION", "REFUND"] as const;
export type PaymentDirection = (typeof PAYMENT_DIRECTIONS)[number];

export const PAYMENT_STATUSES = ["PENDING", "VERIFIED", "REJECTED"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = { PENDING: "Pending verification", VERIFIED: "Verified", REJECTED: "Rejected" };

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => v || null);

export const paymentInputSchema = z.object({
  bookingId: z.uuid(),
  /** The invoice this payment is recorded against, when the accountant is working from one. */
  invoiceId: z.uuid().nullable().optional(),
  direction: z.enum(PAYMENT_DIRECTIONS).default("COLLECTION"),
  /** Hand-recorded payments only: online money (`GATEWAY`) can come only from the gateway itself. */
  method: z.enum(MANUAL_PAYMENT_METHODS),
  amount: z.coerce.number().int().min(1, "Enter an amount"),
  /** For a refund: the payment it returns money from. Optional; when given, the refund can't exceed what is left of that payment. */
  refundOfId: z.uuid().nullable().optional(),
  reference: optionalText(120),
  notes: optionalText(1000),
});
export type PaymentInput = z.input<typeof paymentInputSchema>;
export type PaymentData = z.output<typeof paymentInputSchema>;

/** Sending money back to the customer through the gateway. Leave `amount` out to refund everything still refundable on that payment. */
export const gatewayRefundInputSchema = z.object({
  amount: z.coerce.number().int().min(1, "Enter an amount").optional(),
  reason: z.string().trim().min(2, "Say why this is being refunded").max(300),
});
export type GatewayRefundInput = z.input<typeof gatewayRefundInputSchema>;
export type GatewayRefundData = z.output<typeof gatewayRefundInputSchema>;

/** What staff see after asking for a refund. A refund counts on the booking only once Razorpay has completed it, so `status` is usually PENDING at first. */
export interface GatewayRefundResult {
  id: string;
  receiptNo: string;
  amount: number;
  status: PaymentStatus;
  message: string;
}

export const paymentRejectSchema = z.object({ reason: z.string().trim().min(2, "Say why this payment is being rejected").max(1000) });

export const paymentListQuerySchema = listQuerySchema.extend({ bookingId: z.uuid().optional(), customerId: z.uuid().optional(), status: z.enum(PAYMENT_STATUSES).optional() });
export type PaymentListQuery = z.output<typeof paymentListQuerySchema>;

export interface PaymentRow {
  id: string;
  receiptNo: string;
  bookingId: string;
  booking: { id: string; refNo: string; customer: { id: string; fullName: string } } | null;
  direction: PaymentDirection;
  method: PaymentMethod;
  amount: number;
  reference: string | null;
  gatewayRef: string | null;
  /** For a refund: the payment it returns money from. */
  refundOfId: string | null;
  /** For a verified online payment: how much can still be sent back through the gateway. Null for anything else. */
  refundableAmount: number | null;
  status: PaymentStatus;
  notes: string | null;
  recordedBy: { id: string; name: string } | null;
  verifiedBy: { id: string; name: string } | null;
  verifiedAt: string | null;
  createdAt: string;
}

/** A booking's balance, computed from its sell price and its verified payments. */
export interface BookingPaymentSummary {
  totalSell: number;
  totalCollected: number;
  totalRefunded: number;
  balanceDue: number;
  payments: PaymentRow[];
}

// ─── Payment links & the gateway ────────────────────────────────────────────

export const PAYMENT_LINK_STATUSES = ["ACTIVE", "PAID", "EXPIRED", "CANCELLED"] as const;
export type PaymentLinkStatus = (typeof PAYMENT_LINK_STATUSES)[number];

export const paymentLinkInputSchema = z.object({
  bookingId: z.uuid(),
  /** Defaults to the booking's full balance due. */
  amount: z.coerce.number().int().min(1).optional(),
  expiresInHours: z.coerce.number().int().min(1).max(24 * 30).default(72),
  note: optionalText(300),
});
export type PaymentLinkInput = z.input<typeof paymentLinkInputSchema>;
export type PaymentLinkData = z.output<typeof paymentLinkInputSchema>;

export interface PaymentLinkRow {
  id: string;
  bookingId: string;
  amount: number;
  status: PaymentLinkStatus;
  /** Full shareable URL, e.g. https://app.example.com/pay/abc123. */
  url: string;
  note: string | null;
  expiresAt: string;
  paidAt: string | null;
  createdAt: string;
}

/** What the customer sees at `/pay/:token`. */
export interface PublicPaymentLink {
  status: PaymentLinkStatus;
  amount: number;
  currency: string;
  bookingRef: string;
  customerName: string;
  description: string;
  expiresAt: string;
  receiptNo: string | null;
  /** Which checkout to show: "mock" is the test one, "razorpay" opens Razorpay. Null = online payment isn't set up, so the page asks them to contact the agency. */
  gateway: PaymentGatewayName | null;
  company: { name: string; phone: string | null };
}

export const MOCK_CHECKOUT_METHODS = ["UPI", "CARD", "NETBANKING"] as const;
export const mockCheckoutSchema = z.object({
  orderId: z.string().trim().min(1).max(80),
  method: z.enum(MOCK_CHECKOUT_METHODS).default("UPI"),
  outcome: z.enum(["SUCCESS", "FAILURE"]).default("SUCCESS"),
});
export type MockCheckoutInput = z.output<typeof mockCheckoutSchema>;

export const PAYMENT_GATEWAY_NAMES = ["mock", "razorpay"] as const;
export type PaymentGatewayName = (typeof PAYMENT_GATEWAY_NAMES)[number];

/** What the browser needs to open Razorpay Checkout. The key id is public by design; the secret never leaves the server. */
export interface RazorpayCheckout {
  keyId: string;
  /** Shown at the top of the Razorpay window. */
  name: string;
  description: string;
  testMode: boolean;
  prefill: { name: string; email: string | null; contact: string | null };
}

export interface CheckoutOrder {
  orderId: string;
  amount: number;
  gateway: PaymentGatewayName;
  razorpay?: RazorpayCheckout;
}

/** Sent by the browser when Razorpay Checkout reports success. The server re-checks it with Razorpay before recording anything. */
export const confirmCheckoutSchema = z.object({
  orderId: z.string().trim().regex(/^order_[A-Za-z0-9]{6,40}$/, "Invalid order"),
  paymentId: z.string().trim().regex(/^pay_[A-Za-z0-9]{6,40}$/, "Invalid payment"),
  signature: z.string().trim().regex(/^[a-f0-9]{64}$/, "Invalid signature"),
});
export type ConfirmCheckoutInput = z.output<typeof confirmCheckoutSchema>;

// ─── Gateway settings (Administration → Payment gateway) ────────────────────

export const RAZORPAY_KEY_ID_PATTERN = /^rzp_(test|live)_[A-Za-z0-9]{6,40}$/;

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** Secrets are optional on update: leaving one blank keeps the saved value, so the key id can be changed without re-typing them. */
export const gatewaySettingsInputSchema = z.object({
  enabled: z.boolean().default(true),
  keyId: z.string().trim().regex(RAZORPAY_KEY_ID_PATTERN, "That doesn't look like a Razorpay key id (it starts with rzp_test_ or rzp_live_)"),
  keySecret: z.preprocess(blankToUndefined, z.string().trim().min(10, "That key secret looks too short").max(100).optional()),
  webhookSecret: z.preprocess(blankToUndefined, z.string().trim().min(8, "The webhook secret must be at least 8 characters").max(200).optional()),
});
export type GatewaySettingsInput = z.input<typeof gatewaySettingsInputSchema>;
export type GatewaySettingsData = z.output<typeof gatewaySettingsInputSchema>;

/** What the settings page shows. Secrets are never sent back — only whether they are set. */
export interface GatewaySettings {
  /** Which checkout customers get right now. */
  active: PaymentGatewayName | null;
  razorpay: {
    enabled: boolean;
    keyId: string | null;
    mode: "test" | "live" | null;
    hasKeySecret: boolean;
    hasWebhookSecret: boolean;
    verifiedAt: string | null;
    /** "settings" = saved here, "env" = from the server's environment file, "none" = not set up. */
    source: "settings" | "env" | "none";
  };
  /** Paste this into Razorpay → Settings → Webhooks. It has to be reachable from the internet. */
  webhookUrl: string;
  /** The test gateway is only offered outside production. */
  mockAvailable: boolean;
}

export interface GatewayTestResult {
  ok: boolean;
  mode: "test" | "live" | null;
  message: string;
}
