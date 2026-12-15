import { PAYMENT_STATUS_LABELS, type PaymentRow } from "@mashkoor/shared";

/** An online payment or refund is confirmed by the gateway itself, never by a person clicking verify. */
export const isGatewayManaged = (p: Pick<PaymentRow, "method">) => p.method === "GATEWAY";

const isOnlineRefund = (p: Pick<PaymentRow, "method" | "direction">) => p.direction === "REFUND" && p.method === "GATEWAY";

/** What to call a payment's state. An online refund moves through "with Cashfree" to "refunded" (or "failed"), not "pending verification". */
export function paymentStatusLabel(p: Pick<PaymentRow, "method" | "direction" | "status">): string {
  if (isOnlineRefund(p)) return p.status === "PENDING" ? "With Cashfree" : p.status === "VERIFIED" ? "Refunded" : "Refund failed";
  return PAYMENT_STATUS_LABELS[p.status];
}

export const paymentStatusTone = (p: Pick<PaymentRow, "method" | "direction" | "status">) => (p.status === "VERIFIED" ? ("green" as const) : p.status === "REJECTED" ? ("red" as const) : isOnlineRefund(p) ? ("plum" as const) : ("amber" as const));

/** The row's heading: "Online" for a payment taken through the gateway, "Refund · Online" for one sent back through it. */
export const paymentTitle = (p: Pick<PaymentRow, "method" | "direction">, methodLabel: string) => (p.direction === "REFUND" ? (p.method === "GATEWAY" ? "Refund · Cashfree" : "Refund") : methodLabel);
