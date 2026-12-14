import { Injectable } from "@nestjs/common";
import { subject } from "@casl/ability";
import { accessibleBy } from "@casl/prisma";
import { PAYMENT_METHOD_LABELS, type BookingPaymentSummary, type Paginated, type PaymentData, type PaymentListQuery, type PaymentRow, type UserRef } from "@mashkoor/shared";
import type { Prisma } from "@prisma/client";
import { paginate, toIso } from "../../../common/serialize";
import { loadUserRefs } from "../../../common/user-refs";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppError } from "../../../core/http/app-error";
import { emails } from "../../../core/mail/templates";
import { MailService } from "../../../core/mail/mail.service";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { lockRow } from "../../../core/prisma/lock-row";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";

const include = {
  booking: { select: { id: true, refNo: true, customer: { select: { id: true, fullName: true } } } },
} satisfies Prisma.PaymentInclude;
type PaymentWithRefs = Prisma.PaymentGetPayload<{ include: typeof include }>;

const toRow = (p: PaymentWithRefs, users: Map<string, UserRef>, refundableAmount: number | null = null): PaymentRow => ({
  id: p.id,
  receiptNo: p.receiptNo,
  bookingId: p.bookingId,
  booking: p.booking,
  direction: p.direction,
  method: p.method,
  amount: p.amount,
  reference: p.reference,
  gatewayRef: p.gatewayRef,
  refundOfId: p.refundOfId,
  refundableAmount,
  status: p.status,
  notes: p.notes,
  recordedBy: (p.recordedById && users.get(p.recordedById)) || null,
  verifiedBy: (p.verifiedById && users.get(p.verifiedById)) || null,
  verifiedAt: toIso(p.verifiedAt),
  createdAt: toIso(p.createdAt)!,
});

/**
 * M11 · Payments — the ledger of money in and out of each booking: what staff record by hand (cash, bank transfer, UPI, card),
 * and what the gateway records by itself. Charging cards and sending refunds back through Razorpay live in PaymentLinksService
 * and RefundsService; this service only keeps the books.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  async list(actor: RequestUser, query: PaymentListQuery): Promise<Paginated<PaymentRow>> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("collect", "Booking")) throw AppError.forbidden();
    // Scoped by whatever bookings this actor can see (mirrors BookingsService's own scoping).
    const where: Prisma.PaymentWhereInput = {
      AND: [{ booking: accessibleBy(ability).Booking }, query.bookingId ? { bookingId: query.bookingId } : {}, query.customerId ? { booking: { customerId: query.customerId } } : {}, query.status ? { status: query.status } : {}],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({ where, include, orderBy: { createdAt: "desc" }, ...paginate(query.page, query.pageSize) }),
      this.prisma.payment.count({ where }),
    ]);
    const users = await this.users(rows);
    return { data: rows.map((r) => toRow(r, users)), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  /** Balance due on one booking: sell price minus verified collections, plus verified refunds. */
  async summaryForBooking(actor: RequestUser, bookingId: string): Promise<BookingPaymentSummary> {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId } });
    if (!booking) throw AppError.notFound("Booking");
    if (!this.abilities.forUser(actor).can("read", subject("Booking", booking))) throw AppError.forbidden();

    const rows = await this.prisma.payment.findMany({ where: { bookingId }, include, orderBy: { createdAt: "desc" } });
    const users = await this.users(rows);
    const verified = rows.filter((p) => p.status === "VERIFIED");
    const totalCollected = verified.filter((p) => p.direction === "COLLECTION").reduce((s, p) => s + p.amount, 0);
    const totalRefunded = verified.filter((p) => p.direction === "REFUND").reduce((s, p) => s + p.amount, 0);
    // What can still go back through the gateway: an online payment, less every refund asked for against it (pending ones included).
    const refundable = (p: (typeof rows)[number]) => {
      if (p.direction !== "COLLECTION" || p.status !== "VERIFIED" || p.method !== "GATEWAY") return null;
      return p.amount - rows.filter((r) => r.refundOfId === p.id && r.status !== "REJECTED").reduce((s, r) => s + r.amount, 0);
    };
    return { totalSell: booking.totalSell, totalCollected, totalRefunded, balanceDue: booking.totalSell - totalCollected + totalRefunded, payments: rows.map((r) => toRow(r, users, refundable(r))) };
  }

  async record(actor: RequestUser, input: PaymentData): Promise<PaymentRow> {
    const booking = await this.prisma.booking.findUnique({ where: { id: input.bookingId } });
    if (!booking) throw AppError.notFound("Booking");
    if (!this.abilities.forUser(actor).can("collect", subject("Booking", booking))) throw AppError.forbidden();
    if (input.invoiceId) {
      const invoice = await this.prisma.invoice.findUnique({ where: { id: input.invoiceId }, select: { bookingId: true, status: true } });
      if (!invoice || invoice.bookingId !== input.bookingId) throw AppError.conflict("That invoice does not belong to this booking");
      if (invoice.status === "CANCELLED") throw AppError.conflict("That invoice has been cancelled");
    }

    if (input.refundOfId && input.direction !== "REFUND") throw AppError.conflict("Only a refund can be linked to the payment it returns.");

    const created = await this.prisma.$transaction(async (tx) => {
      if (input.direction === "REFUND") {
        // One refund at a time per booking, so the second one counts the first.
        await lockRow(tx, "Booking", input.bookingId);
        await this.assertRefundWithinCollected(tx, input);
      }
      const payment = await tx.payment.create({
        data: { ...input, receiptNo: await this.sequences.next("receipt", tx), recordedById: actor.id },
        include,
      });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment.recorded", entityType: "Payment", entityId: payment.id, after: payment }, tx);
      return payment;
    });
    return toRow(created, await this.users([created]));
  }

  /**
   * A refund recorded by hand can't be more than what the booking has actually collected and not yet paid back, and when it names the
   * payment it returns, not more than what is left of that one. Pending refunds count, so two can't both claim the same money.
   */
  private async assertRefundWithinCollected(tx: Prisma.TransactionClient, input: PaymentData) {
    const rows = await tx.payment.findMany({ where: { bookingId: input.bookingId, status: { in: ["PENDING", "VERIFIED"] } }, select: { id: true, amount: true, direction: true, status: true, refundOfId: true } });
    const collected = rows.filter((r) => r.direction === "COLLECTION" && r.status === "VERIFIED").reduce((s, r) => s + r.amount, 0);
    const refunded = rows.filter((r) => r.direction === "REFUND").reduce((s, r) => s + r.amount, 0);
    const available = collected - refunded;
    if (input.amount > available) throw AppError.conflict(`A refund can't be more than what has been collected and not yet refunded (₹${Math.max(0, available).toLocaleString("en-IN")}).`);
    if (input.refundOfId) {
      const original = rows.find((r) => r.id === input.refundOfId);
      if (!original || original.direction !== "COLLECTION" || original.status !== "VERIFIED") throw AppError.conflict("That payment can't be refunded: it isn't a verified payment on this booking.");
      const left = original.amount - rows.filter((r) => r.refundOfId === original.id).reduce((s, r) => s + r.amount, 0);
      if (input.amount > left) throw AppError.conflict(`Only ₹${Math.max(0, left).toLocaleString("en-IN")} is left to refund on that payment.`);
    }
  }

  /** Staff confirm the money actually landed (bank statement reconciled, cash counted, etc.). */
  async verify(actor: RequestUser, id: string): Promise<PaymentRow> {
    const payment = await this.findAccessible(actor, id, "collect");
    if (payment.status !== "PENDING") throw AppError.conflict("This payment has already been actioned");
    if (payment.method === "GATEWAY") throw AppError.conflict("This one is handled by the payment gateway: it is confirmed automatically when Razorpay completes it.");
    const updated = await this.action(id, { status: "VERIFIED", verifiedById: actor.id, verifiedAt: new Date() });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment.verified", entityType: "Payment", entityId: id });
    await this.sendReceipt(id);
    await this.closeLeadIfInvoicePaid(updated.invoiceId);
    return toRow(updated, await this.users([updated]));
  }

  /** Moves a payment out of "pending", once: of a verify and a reject arriving together, only the first takes effect. */
  private async action(id: string, data: Prisma.PaymentUncheckedUpdateManyInput) {
    const { count } = await this.prisma.payment.updateMany({ where: { id, status: "PENDING" }, data });
    if (count === 0) throw AppError.conflict("This payment has already been actioned");
    return this.prisma.payment.findUniqueOrThrow({ where: { id }, include });
  }

  /** When the last verified payment settles an invoice, the lead it came from is won. Also called for payments the gateway records by itself. */
  async closeLeadIfInvoicePaid(invoiceId: string | null) {
    if (!invoiceId) return;
    const invoice = await this.prisma.invoice.findUnique({ where: { id: invoiceId }, include: { payments: { where: { status: "VERIFIED" }, select: { amount: true, direction: true } } } });
    if (!invoice || invoice.status !== "ISSUED" || !invoice.leadId) return;
    const paid = invoice.payments.reduce((sum, p) => sum + (p.direction === "COLLECTION" ? p.amount : -p.amount), 0);
    if (paid < invoice.total) return;
    const lead = await this.prisma.lead.findUnique({ where: { id: invoice.leadId } });
    if (!lead || lead.stage !== "WAITING_PAYMENT" || !lead.customerId) return;
    await this.prisma.$transaction(async (tx) => {
      await tx.lead.update({ where: { id: lead.id }, data: { stage: "WON", stageChangedAt: new Date(), nextFollowUpAt: null, wonBookingId: invoice.bookingId } });
      await tx.activity.create({
        data: { entityType: "LEAD", entityId: lead.id, leadId: lead.id, customerId: lead.customerId, type: "STAGE_CHANGE", body: `Awaiting payment → Won (invoice ${invoice.refNo} paid in full)`, meta: { from: "WAITING_PAYMENT", to: "WON", invoiceId: invoice.id } },
      });
    });
  }

  async reject(actor: RequestUser, id: string, reason: string): Promise<PaymentRow> {
    const payment = await this.findAccessible(actor, id, "collect");
    if (payment.status !== "PENDING") throw AppError.conflict("This payment has already been actioned");
    if (payment.method === "GATEWAY") throw AppError.conflict("This one is handled by the payment gateway, so it can't be rejected by hand.");
    const updated = await this.action(id, { status: "REJECTED", notes: [payment.notes, `Rejected: ${reason}`].filter(Boolean).join("\n"), verifiedById: actor.id, verifiedAt: new Date() });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment.rejected", entityType: "Payment", entityId: id, after: { reason } });
    return toRow(updated, await this.users([updated]));
  }

  /** Balance still owed on a booking: sell price minus verified collections, plus verified refunds. No permission check. */
  async computeBalance(bookingId: string): Promise<number> {
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { totalSell: true } });
    const rows = await this.prisma.payment.findMany({ where: { bookingId, status: "VERIFIED" }, select: { amount: true, direction: true } });
    return booking.totalSell - rows.reduce((sum, p) => sum + (p.direction === "COLLECTION" ? p.amount : -p.amount), 0);
  }

  /** Emails the customer a receipt for a verified collection. Quiet when the customer has no email on file. */
  async sendReceipt(paymentId: string) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { booking: { include: { customer: true } } } });
    if (!payment || payment.status !== "VERIFIED" || payment.direction !== "COLLECTION" || !payment.booking.customer.email) return;
    const balanceDue = await this.computeBalance(payment.bookingId);
    await this.mail.send({
      ...emails.paymentReceipt({ customerName: payment.booking.customer.fullName, receiptNo: payment.receiptNo, amount: payment.amount, bookingRef: payment.booking.refNo, method: PAYMENT_METHOD_LABELS[payment.method], balanceDue: Math.max(0, balanceDue) }),
      to: payment.booking.customer.email,
      toName: payment.booking.customer.fullName,
      dedupeKey: `receipt:${payment.id}`,
      entityType: "Payment",
      entityId: payment.id,
    });
  }

  private users(rows: { recordedById: string | null; verifiedById: string | null }[]) {
    return loadUserRefs(this.prisma, rows.flatMap((r) => [r.recordedById, r.verifiedById]));
  }

  private async findAccessible(actor: RequestUser, id: string, action: "collect") {
    const payment = await this.prisma.payment.findUnique({ where: { id }, include: { booking: true } });
    if (!payment) throw AppError.notFound("Payment");
    if (!this.abilities.forUser(actor).can(action, subject("Booking", payment.booking))) throw AppError.forbidden();
    return payment;
  }
}
