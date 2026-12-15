import { CreditCard, Plug } from "lucide-react";
import type { AppModule } from "@/core/modules/types";

export { BookingPaymentsPanel, RecordPaymentDialog } from "./BookingPaymentsPanel";
export { useRejectPayment, useVerifyPayment } from "./api";

/** M11 · Payments — the collections register, and online payment through Cashfree (connected by the provider under System → Payment gateway). */
export const paymentsModule: AppModule = {
  id: "payments",
  admin: {
    nav: [
      { label: "Payments", to: "payments", icon: CreditCard, can: ["collect", "Booking"], feature: "payments", group: "Operations" },
      { label: "Payment gateway", to: "payment-gateway", icon: Plug, can: ["manage", "System"], group: "Administration" },
    ],
    routes: [
      { path: "payments", lazy: async () => ({ Component: (await import("./admin/PaymentsPage")).PaymentsPage }) },
      { path: "payment-gateway", lazy: async () => ({ Component: (await import("./admin/GatewayPage")).GatewayPage }) },
    ],
  },
};
