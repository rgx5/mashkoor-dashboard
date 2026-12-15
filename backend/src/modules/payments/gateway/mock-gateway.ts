import { Injectable } from "@nestjs/common";
import { createHmac, timingSafeEqual } from "node:crypto";
import { randomToken } from "../../../core/auth/crypto";
import { AppConfig } from "../../../core/config/app-config.service";

/** The message a gateway posts to our webhook when a payment succeeds or fails. */
export interface GatewayEvent {
  eventId: string;
  /** What makes this event "the same" as another. Defaults to `eventId`; Cashfree payments use one key per payment, whichever way they reach us. */
  dedupeKey?: string;
  type: "payment.captured" | "payment.failed";
  orderId: string;
  paymentId: string;
  /** Rupees. */
  amount: number;
  method: string;
}

/**
 * Stand-in gateway for development and demos — no money moves. It behaves like a real one: an order is created,
 * then a *signed* event is delivered to the webhook, and only that webhook credits the booking. The real one
 * (Cashfree, see cashfree.client.ts) feeds the same event into the same recording code.
 */
@Injectable()
export class MockPaymentGateway {
  readonly name = "mock" as const;

  constructor(private readonly config: AppConfig) {}

  /** The mock never runs in production: its webhook secret is a development value, so enabling it would let anyone forge "paid" events. */
  get enabled() {
    return !this.config.isProduction;
  }

  async createOrder(_input: { amount: number; reference: string }) {
    return { orderId: `mock_order_${randomToken(9)}` };
  }

  /** Only the mock "gateway" itself (and its tests) needs to produce signatures. */
  sign(event: GatewayEvent): string {
    return createHmac("sha256", this.config.get("MOCK_GATEWAY_SECRET")).update(this.canonical(event)).digest("hex");
  }

  verify(event: GatewayEvent, signature: string): boolean {
    if (!this.enabled) return false;
    const expected = Buffer.from(this.sign(event), "hex");
    const given = Buffer.from(signature ?? "", "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  newEvent(type: GatewayEvent["type"], orderId: string, amount: number, method: string): GatewayEvent {
    return { eventId: `evt_${randomToken(9)}`, type, orderId, paymentId: `mock_pay_${randomToken(9)}`, amount, method };
  }

  private canonical(e: GatewayEvent) {
    return [e.eventId, e.type, e.orderId, e.paymentId, e.amount, e.method].join("|");
  }
}
