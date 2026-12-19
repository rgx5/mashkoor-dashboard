import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import { subject } from "@casl/ability";
import type { CheckoutOrder, ConfirmCheckoutInput, MockCheckoutInput, PaymentLinkData, PaymentLinkRow, PublicPaymentLink } from "@mashkoor/shared";
import { Prisma, type PaymentLink } from "@prisma/client";
import { toIso } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import { randomToken } from "../../../core/auth/crypto";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppConfig } from "../../../core/config/app-config.service";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { emails } from "../../../core/mail/templates";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { GatewayConfigService } from "../gateway/gateway-config.service";
import { MockPaymentGateway, type GatewayEvent } from "../gateway/mock-gateway";
import { capturedEventFromPayment, eventFromWebhook, GatewayError, isCashfreeOrderId, orderIdFor, refundEventFromWebhook } from "../gateway/cashfree.client";
import { PaymentsService } from "./payments.service";
import { RefundsService } from "./refunds.service";

const HOUR = 3600_000;
/** A payment that reaches us by webhook, by the browser's confirmation or by the reconciliation job is recorded once. */
type EventResult = { status: "processed" | "duplicate" | "ignored" };

/**
 * M11 · Payment links and the gateway flow.
 *
 * A link is a secret URL for an amount against a booking. The customer pays on the gateway, and the payment is recorded
 * only from something we can trust: the gateway's *signed* webhook, a server-side re-check of the payment with the gateway
 * (after the browser says it succeeded), or the reconciliation job that asks the gateway about open links. All three feed
 * `processEvent`, which ignores repeats, so a booking can never be credited twice for the same payment.
 */
@Injectable()
export class PaymentLinksService {
  private readonly logger = new Logger("PaymentLinks");

  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly mail: MailService,
    private readonly payments: PaymentsService,
    private readonly gateway: MockPaymentGateway,
    private readonly gateways: GatewayConfigService,
    private readonly refunds: RefundsService,
  ) {}

  /** The pay-page address for a link's token. */
  payUrl(token: string) {
    return this.url(token);
  }

  private url(token: string) {
    return `${this.config.get("APP_URL")}/pay/${token}`;
  }

  private toRow(l: PaymentLink): PaymentLinkRow {
    return { id: l.id, bookingId: l.bookingId, amount: l.amount, status: l.status, url: this.url(l.token), note: l.note, expiresAt: toIso(l.expiresAt)!, paidAt: toIso(l.paidAt), createdAt: toIso(l.createdAt)! };
  }

  // ─── Staff / customer-portal side ─────────────────────────────────────────

  async listForBooking(actor: RequestUser, bookingId: string): Promise<PaymentLinkRow[]> {
    await this.assertBookingAccess(actor, bookingId, "read");
    await this.expireStale();
    const links = await this.prisma.paymentLink.findMany({ where: { bookingId }, orderBy: { createdAt: "desc" }, take: 20 });
    return links.map((l) => this.toRow(l));
  }

  /** Staff create a link for (part of) a booking's balance. */
  async create(actor: RequestUser, input: PaymentLinkData): Promise<PaymentLinkRow> {
    await this.assertBookingAccess(actor, input.bookingId, "collect");
    return this.toRow(await this.createLink(input.bookingId, input.amount, input.expiresInHours, input.note, actor.id, actor));
  }

  /**
   * The deposit link for an accepted proposal. Capped at the booking's balance, and an unexpired link for the same proposal and amount is
   * reused, so pressing the button twice never leaves two links asking for the same money.
   */
  async createForItinerary(actor: RequestUser, input: { bookingId: string; itineraryId: string; amount: number; note: string }): Promise<PaymentLinkRow> {
    await this.assertBookingAccess(actor, input.bookingId, "collect");
    await this.expireStale();
    const existing = await this.prisma.paymentLink.findFirst({ where: { itineraryId: input.itineraryId, status: "ACTIVE", amount: input.amount, expiresAt: { gt: new Date(Date.now() + 24 * HOUR) } } });
    if (existing) return this.toRow(existing);
    const link = await this.createLink(input.bookingId, input.amount, 72, input.note, actor.id, actor);
    return this.toRow(await this.prisma.paymentLink.update({ where: { id: link.id }, data: { itineraryId: input.itineraryId } }));
  }

  /** The proposal's newest deposit link that can still matter: waiting to be paid, or paid. */
  async depositFor(itineraryId: string): Promise<(PaymentLinkRow & { token: string }) | null> {
    await this.expireStale();
    const link = await this.prisma.paymentLink.findFirst({ where: { itineraryId, status: { in: ["ACTIVE", "PAID"] } }, orderBy: { createdAt: "desc" } });
    return link ? { ...this.toRow(link), token: link.token } : null;
  }

  /** A customer paying their own booking's balance from the portal. Reuses an unexpired link for the same amount. */
  async createForCustomer(actor: RequestUser, bookingId: string): Promise<PaymentLinkRow> {
    await this.assertBookingAccess(actor, bookingId, "read");
    const balance = await this.payments.computeBalance(bookingId);
    if (balance <= 0) throw AppError.conflict("Nothing is due on this booking");
    await this.expireStale();
    const existing = await this.prisma.paymentLink.findFirst({ where: { bookingId, status: "ACTIVE", amount: balance, expiresAt: { gt: new Date(Date.now() + HOUR) } } });
    return this.toRow(existing ?? (await this.createLink(bookingId, balance, 72, null, actor.id, actor)));
  }

  /** A hold link for a booking a visitor just created directly on the website — no staff actor, a short fixed expiry. */
  async createForWebsiteBooking(bookingId: string, amount: number, expiresInHours: number, note: string): Promise<PaymentLinkRow> {
    const link = await this.prisma.paymentLink.create({ data: { token: randomToken(24), bookingId, amount, expiresAt: new Date(Date.now() + expiresInHours * HOUR), note } });
    await this.audit.record({ action: "paymentLink.created", entityType: "PaymentLink", entityId: link.id, after: { bookingId, amount, by: "website" } });
    return this.toRow(link);
  }

  /**
   * A link made by a scheduled job (balance and invoice reminders). Reuses an unexpired one for the same amount; null if nothing is due.
   * `amount` asks for less than the whole booking balance (an invoice's share); it can never be more.
   */
  async createSystemLink(bookingId: string, options: { amount?: number; note?: string } = {}): Promise<PaymentLinkRow | null> {
    const owing = await this.payments.computeBalance(bookingId);
    if (owing <= 0) return null;
    const balance = options.amount ? Math.min(options.amount, owing) : owing;
    const existing = await this.prisma.paymentLink.findFirst({ where: { bookingId, status: "ACTIVE", amount: balance, expiresAt: { gt: new Date(Date.now() + 24 * HOUR) } } });
    if (existing) return this.toRow(existing);
    const link = await this.prisma.paymentLink.create({ data: { token: randomToken(24), bookingId, amount: balance, expiresAt: new Date(Date.now() + 7 * 24 * HOUR), note: options.note ?? "Balance reminder" } });
    await this.audit.record({ action: "paymentLink.created", entityType: "PaymentLink", entityId: link.id, after: { bookingId, amount: balance, by: "system" } });
    return this.toRow(link);
  }

  async cancel(actor: RequestUser, id: string): Promise<PaymentLinkRow> {
    const link = await this.prisma.paymentLink.findUnique({ where: { id } });
    if (!link) throw AppError.notFound("Payment link");
    await this.assertBookingAccess(actor, link.bookingId, "collect");
    if (link.status !== "ACTIVE") throw AppError.conflict("Only an active link can be cancelled");
    const updated = await this.prisma.paymentLink.update({ where: { id }, data: { status: "CANCELLED" } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "paymentLink.cancelled", entityType: "PaymentLink", entityId: id });
    return this.toRow(updated);
  }

  /** Emails the link to the customer. Returns whether an email could be sent (a customer may have none on file). */
  async sendToCustomer(actor: RequestUser, id: string): Promise<{ sent: boolean; reason?: string }> {
    const link = await this.prisma.paymentLink.findUnique({ where: { id }, include: { booking: { include: { customer: true } } } });
    if (!link) throw AppError.notFound("Payment link");
    await this.assertBookingAccess(actor, link.bookingId, "collect");
    if (link.status !== "ACTIVE") throw AppError.conflict("This link is no longer active");
    const customer = link.booking.customer;
    if (!customer.email) return { sent: false, reason: "This customer has no email address on file" };
    await this.mail.send({
      ...emails.paymentLink({ customerName: customer.fullName, amount: link.amount, bookingRef: link.booking.refNo, url: this.url(link.token), expiresAt: link.expiresAt }),
      to: customer.email,
      toName: customer.fullName,
      entityType: "PaymentLink",
      entityId: link.id,
    });
    return { sent: true };
  }

  /** Marks links past their expiry. Called on reads and by the hourly job. */
  async expireStale() {
    await this.prisma.paymentLink.updateMany({ where: { status: "ACTIVE", expiresAt: { lt: new Date() } }, data: { status: "EXPIRED" } });
  }

  private async createLink(bookingId: string, amount: number | undefined, expiresInHours: number, note: string | null | undefined, createdById: string, actor: RequestUser) {
    const balance = await this.payments.computeBalance(bookingId);
    if (balance <= 0) throw AppError.conflict("Nothing is due on this booking");
    const toCollect = amount ?? balance;
    if (toCollect > balance) throw AppError.conflict(`The amount can't exceed the balance due (₹${balance.toLocaleString("en-IN")})`);

    const link = await this.prisma.paymentLink.create({
      data: { token: randomToken(24), bookingId, amount: toCollect, expiresAt: new Date(Date.now() + expiresInHours * HOUR), note: note ?? null, createdById },
    });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "paymentLink.created", entityType: "PaymentLink", entityId: link.id, after: { bookingId, amount: toCollect } });
    return link;
  }

  private async assertBookingAccess(actor: RequestUser, bookingId: string, action: "read" | "collect") {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking) throw AppError.notFound("Booking");
    if (!this.abilities.forUser(actor).can(action, subject("Booking", booking))) throw AppError.forbidden();
    return booking;
  }

  // ─── Public side (the customer's browser) ─────────────────────────────────

  async view(token: string): Promise<PublicPaymentLink> {
    const link = await this.findByToken(token);
    const paid = link.status === "PAID" ? await this.prisma.payment.findFirst({ where: { paymentLinkId: link.id }, orderBy: { createdAt: "desc" } }) : null;
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: link.bookingId }, include: { customer: { select: { fullName: true } } } });
    return {
      status: link.status,
      amount: link.amount,
      currency: booking.currency,
      bookingRef: booking.refNo,
      customerName: booking.customer.fullName,
      description: [booking.productType.charAt(0) + booking.productType.slice(1).toLowerCase(), booking.destination].filter(Boolean).join(" · "),
      expiresAt: toIso(link.expiresAt)!,
      receiptNo: paid?.receiptNo ?? null,
      gateway: await this.gateways.activeName(),
      company: { name: await this.companyName(), phone: await this.companyPhone() },
    };
  }

  private async companyProfile() {
    return ((await this.prisma.setting.findUnique({ where: { key: "company.profile" } }))?.value ?? {}) as { name?: string; brandName?: string; phones?: string[] };
  }

  private async companyName() {
    const company = await this.companyProfile();
    return company.name ?? "Your Travel Agency";
  }

  private async companyPhone() {
    return (await this.companyProfile()).phones?.[0] ?? null;
  }

  /** Step 1 of paying: create (or reuse) the gateway order for this link. */
  async startCheckout(token: string): Promise<CheckoutOrder> {
    const link = await this.findByToken(token);
    if (link.status !== "ACTIVE") throw AppError.conflict("This payment link can no longer be used");
    const active = await this.gateways.active();
    if (!active) throw AppError.conflict("Online payments aren't available yet — please contact us to pay");

    if (active.name === "mock") {
      const { orderId } = await this.gateway.createOrder({ amount: link.amount, reference: link.id });
      await this.prisma.paymentLink.update({ where: { id: link.id }, data: { gatewayOrderId: orderId } });
      return { orderId, amount: link.amount, gateway: "mock" };
    }

    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: link.bookingId }, include: { customer: true } });
    if (booking.currency !== "INR") throw AppError.conflict("Online payment is only available for bookings in rupees — please contact us to pay");
    // One order per link. Reusing it means a payment started in an older browser tab still matches this link, and the customer can never pay the same link twice.
    const orderId = isCashfreeOrderId(link.gatewayOrderId) ? link.gatewayOrderId : orderIdFor(link.id);
    try {
      const paymentSessionId = isCashfreeOrderId(link.gatewayOrderId)
        ? (await active.client.fetchOrderSession(orderId)).paymentSessionId
        : (
            await active.client.createOrder({
              orderId,
              amount: link.amount,
              customer: { id: booking.customerId.replace(/-/g, ""), name: booking.customer.fullName, email: booking.customer.email, phone: booking.customer.phone },
              returnUrl: this.url(token),
              notifyUrl: `${this.config.get("APP_URL").replace(/\/$/, "")}/api/v1/webhooks/payments/cashfree`,
              expiresAt: link.expiresAt,
              note: `Booking ${booking.refNo}`,
            })
          ).paymentSessionId;
      if (!isCashfreeOrderId(link.gatewayOrderId)) await this.prisma.paymentLink.update({ where: { id: link.id }, data: { gatewayOrderId: orderId } });
      return { orderId, amount: link.amount, gateway: "cashfree", cashfree: { paymentSessionId, mode: active.client.mode } };
    } catch (error) {
      this.logger.error(`Couldn't start a Cashfree payment for link ${link.id}: ${error instanceof Error ? error.message : error}`);
      throw new AppError(HttpStatus.BAD_GATEWAY, "GATEWAY_ERROR", "We couldn't start the payment. Please try again in a moment.");
    }
  }

  /**
   * Test-mode only: plays the part of the gateway by delivering a signed event to our own webhook handler —
   * the same code path a real gateway's webhook would take. The browser never marks anything paid itself.
   */
  async mockComplete(token: string, input: MockCheckoutInput): Promise<PublicPaymentLink> {
    if (!this.gateway.enabled) throw AppError.forbidden("Test payments are switched off on this server");
    const link = await this.findByToken(token);
    if (link.gatewayOrderId !== input.orderId) throw AppError.conflict("Start the payment again");
    if (link.status !== "ACTIVE") throw AppError.conflict("This payment link can no longer be used");
    const event = this.gateway.newEvent(input.outcome === "SUCCESS" ? "payment.captured" : "payment.failed", input.orderId, link.amount, input.method);
    await this.handleGatewayEvent(event, this.gateway.sign(event));
    return this.view(token);
  }

  /**
   * Step 2 with Cashfree: Checkout told the browser it finished. That is only a hint — Cashfree itself is asked what happened to this
   * order before anything is recorded. If it can't be reached or no payment has succeeded yet, nothing happens here and the webhook or
   * the reconciliation job records it when it has.
   */
  async confirmCheckout(token: string, input: ConfirmCheckoutInput): Promise<PublicPaymentLink> {
    const link = await this.findByToken(token);
    const active = await this.gateways.active();
    if (active?.name !== "cashfree") throw AppError.conflict("Online payments aren't available");
    if (link.gatewayOrderId !== input.orderId) throw AppError.conflict("Start the payment again");
    try {
      const paid = (await active.client.fetchOrderPayments(input.orderId)).find((p) => p.payment_status === "SUCCESS");
      if (paid) await this.processEvent(capturedEventFromPayment(paid, input.orderId));
    } catch (error) {
      if (!(error instanceof GatewayError)) throw error;
      this.logger.warn(`Couldn't confirm order ${input.orderId} with Cashfree yet: ${error.message}`);
    }
    return this.view(token);
  }

  // ─── Webhooks ─────────────────────────────────────────────────────────────

  /** Entry point for the test gateway's events. Verifies the signature, then records. */
  async handleGatewayEvent(event: GatewayEvent, signature: string): Promise<EventResult> {
    if (!this.gateway.verify(event, signature)) throw new AppError(HttpStatus.UNAUTHORIZED, "INVALID_SIGNATURE", "Signature check failed");
    return this.processEvent(event);
  }

  /** Entry point for Cashfree. The signature covers the timestamp and the exact bytes Cashfree sent, so it is checked before the body is even parsed. */
  async handleCashfreeWebhook(rawBody: Buffer | undefined, signature: string | undefined, timestamp: string | undefined): Promise<EventResult> {
    const cashfree = await this.gateways.cashfree();
    if (!cashfree || !rawBody) throw AppError.notFound("Gateway");
    if (!cashfree.client.verifyWebhookSignature(rawBody, timestamp, signature)) throw new AppError(HttpStatus.UNAUTHORIZED, "INVALID_SIGNATURE", "Signature check failed");
    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch {
      throw new AppError(HttpStatus.BAD_REQUEST, "BAD_REQUEST", "The webhook body isn't valid JSON");
    }
    const refund = refundEventFromWebhook(body);
    if (refund) return this.refunds.handleEvent(refund);
    const event = eventFromWebhook(body);
    return event ? this.processEvent(event) : { status: "ignored" }; // other Cashfree events (dropped checkouts, charges …) are acknowledged and left alone
  }

  /**
   * Safety net for a webhook that never arrived (the server was down, the URL was wrong): asks Cashfree about links that have an
   * order and are still open, and records any successful payment it finds. Safe to run as often as you like.
   */
  async reconcileGatewayPayments(): Promise<{ checked: number; recorded: number }> {
    const cashfree = await this.gateways.cashfree();
    if (!cashfree?.enabled) return { checked: 0, recorded: 0 };
    const links = await this.prisma.paymentLink.findMany({
      where: { gatewayOrderId: { startsWith: "mk_" }, status: { in: ["ACTIVE", "EXPIRED"] }, createdAt: { gt: new Date(Date.now() - 7 * 24 * HOUR) } },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    let recorded = 0;
    for (const link of links) {
      try {
        const payments = await cashfree.client.fetchOrderPayments(link.gatewayOrderId!);
        const captured = payments.find((p) => p.payment_status === "SUCCESS");
        if (captured && (await this.processEvent(capturedEventFromPayment(captured, link.gatewayOrderId!))).status === "processed") recorded++;
      } catch (error) {
        this.logger.warn(`Reconciliation skipped link ${link.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (recorded > 0) this.logger.log(`Reconciliation recorded ${recorded} payment(s) the webhook missed`);
    return { checked: links.length, recorded };
  }

  /** Records a gateway event once, however many times and by whatever route it arrives. */
  private async processEvent(event: GatewayEvent): Promise<EventResult> {
    // The unique (channel, externalId) row is the idempotency guard: a second delivery of this event stops here.
    let inboundId: string;
    try {
      inboundId = (await this.prisma.inboundEvent.create({ data: { channel: "PAYMENT_GATEWAY", externalId: event.dedupeKey ?? event.eventId, payload: event as unknown as Prisma.InputJsonValue } })).id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "duplicate" };
      throw error;
    }
    try {
      return await this.applyEvent(event, inboundId);
    } catch (error) {
      // Nothing was recorded. Forget the event so the gateway's retry (or the next reconciliation) can try again instead of being turned away as a repeat.
      await this.prisma.inboundEvent.delete({ where: { id: inboundId } }).catch(() => undefined);
      throw error;
    }
  }

  private async applyEvent(event: GatewayEvent, inboundId: string): Promise<EventResult> {
    const finish = (status: "PROCESSED" | "IGNORED" | "FAILED", error?: string) =>
      this.prisma.inboundEvent.update({ where: { id: inboundId }, data: { status, error: error ?? null, processedAt: new Date() } });

    const link = await this.prisma.paymentLink.findUnique({ where: { gatewayOrderId: event.orderId }, include: { booking: { include: { customer: true } } } });
    if (!link) {
      await finish("IGNORED", "Unknown order");
      return { status: "ignored" };
    }
    if (event.type === "payment.failed") {
      await finish("PROCESSED");
      // The link stays active so the customer can try again, but someone should know. A failure that arrives after the money did is old news.
      if (link.status !== "PAID") await this.alertFailedPayment(link);
      return { status: "processed" };
    }
    if (event.amount !== link.amount) {
      await finish("FAILED", `Amount mismatch: gateway ${event.amount}, link ${link.amount}`);
      return { status: "ignored" };
    }
    if (link.status === "PAID") {
      await finish("IGNORED", "Link already paid");
      return { status: "ignored" };
    }

    // Money has arrived, so it is recorded even if the link had expired while the customer was paying.
    const payment = await this.prisma.$transaction(async (tx) => {
      // The money counts towards the customer's invoice, so its balance drops, reminders stop and the lead is won. With exactly one open
      // invoice on the booking there is no doubt which it is for; with none or several, staff assign it by hand.
      const open = await tx.invoice.findMany({ where: { bookingId: link.bookingId, status: "ISSUED" }, select: { id: true }, take: 2 });
      const invoiceId = open.length === 1 ? open[0]!.id : null;
      const created = await tx.payment.create({
        data: {
          receiptNo: await this.sequences.next("receipt", tx),
          bookingId: link.bookingId,
          invoiceId,
          direction: "COLLECTION",
          method: "GATEWAY",
          amount: link.amount,
          status: "VERIFIED",
          verifiedAt: new Date(),
          gatewayRef: event.paymentId,
          reference: `${event.method} · ${event.paymentId}`,
          paymentLinkId: link.id,
          notes: "Paid online through a payment link",
        },
      });
      await tx.paymentLink.update({ where: { id: link.id }, data: { status: "PAID", paidAt: new Date() } });
      await tx.activity.create({
        data: { entityType: "CUSTOMER", entityId: link.booking.customerId, customerId: link.booking.customerId, type: "SYSTEM", body: `Online payment of ₹${link.amount.toLocaleString("en-IN")} received for ${link.booking.refNo} (${created.receiptNo})` },
      });
      await this.audit.record({ action: "payment.gateway_captured", entityType: "Payment", entityId: created.id, after: { amount: link.amount, gatewayRef: event.paymentId } }, tx);
      return created;
    });
    await finish("PROCESSED");

    // The money is already recorded; a failed email must not make the gateway think the webhook failed.
    try {
      await this.payments.closeLeadIfInvoicePaid(payment.invoiceId);
      await this.payments.sendReceipt(payment.id);
      await this.mail.sendToStaff(["OPS_MANAGER", "SUPER_ADMIN", "ACCOUNTS"], () =>
        emails.onlinePaymentToStaff({ customerName: link.booking.customer.fullName, bookingRef: link.booking.refNo, amount: link.amount, receiptNo: payment.receiptNo, url: `${this.config.get("APP_URL")}/admin/bookings/${link.bookingId}` }),
      );
    } catch (error) {
      this.logger.error(`Payment ${payment.receiptNo} was recorded but its emails failed: ${error instanceof Error ? error.message : error}`);
    }
    return { status: "processed" };
  }
  private async alertFailedPayment(link: { amount: number; bookingId: string; booking: { refNo: string; customerId: string; customer: { fullName: string; phone: string } } }) {
    try {
      const { booking } = link;
      await this.prisma.activity.create({
        data: { entityType: "CUSTOMER", entityId: booking.customerId, customerId: booking.customerId, type: "SYSTEM", body: `Online payment of ₹${link.amount.toLocaleString("en-IN")} for ${booking.refNo} failed` },
      });
      await this.mail.sendToStaff(["OPS_MANAGER", "SUPER_ADMIN", "ACCOUNTS"], () =>
        emails.paymentFailedToStaff({ customerName: booking.customer.fullName, customerPhone: booking.customer.phone, bookingRef: booking.refNo, amount: link.amount, url: `${this.config.get("APP_URL")}/admin/bookings/${link.bookingId}` }),
      );
    } catch (error) {
      this.logger.error(`A payment failed and so did the alert for it: ${error instanceof Error ? error.message : error}`);
    }
  }

  private async findByToken(token: string): Promise<PaymentLink> {
    const link = await this.prisma.paymentLink.findUnique({ where: { token } });
    if (!link) throw AppError.notFound("Payment link");
    if (link.status === "ACTIVE" && link.expiresAt < new Date()) return this.prisma.paymentLink.update({ where: { id: link.id }, data: { status: "EXPIRED" } });
    return link;
  }
}
