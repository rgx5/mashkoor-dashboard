import { Injectable, Logger } from "@nestjs/common";
import { subject } from "@casl/ability";
import { Prisma } from "@prisma/client";
import type { GatewayRefundData, GatewayRefundResult } from "@mashkoor/shared";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppConfig } from "../../../core/config/app-config.service";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { emails } from "../../../core/mail/templates";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { GatewayConfigService } from "../gateway/gateway-config.service";
import { GatewayError, refundNote, type RazorpayRefund, type RefundEvent } from "../gateway/razorpay.client";

type EventResult = { status: "processed" | "duplicate" | "ignored" };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A refund request with no answer from Razorpay for this long, and no refund found there, never reached it. */
const NEVER_ARRIVED_AFTER = 15 * MINUTE;
const money = (amount: number) => `₹${amount.toLocaleString("en-IN")}`;

/**
 * Sending money back to a customer through Razorpay.
 *
 * A refund is a `Payment` row (direction REFUND) linked to the payment it returns money from. It starts PENDING — which already
 * counts against what can still be refunded, so the same payment can't be refunded twice over — and becomes VERIFIED, and only then
 * changes the booking's balance, when Razorpay says the refund was processed. That news can arrive three ways (the answer to our own
 * request, Razorpay's webhook, or the reconciliation job) and all of them end in `settle`, which does nothing the second time.
 */
@Injectable()
export class RefundsService {
  private readonly logger = new Logger("Refunds");

  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly mail: MailService,
    private readonly gateways: GatewayConfigService,
  ) {}

  // ─── Staff: ask for a refund ──────────────────────────────────────────────

  async request(actor: RequestUser, paymentId: string, input: GatewayRefundData): Promise<GatewayRefundResult> {
    const original = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { booking: true } });
    if (!original) throw AppError.notFound("Payment");
    if (!this.abilities.forUser(actor).can("refund", subject("Booking", original.booking))) throw AppError.forbidden("Only a Super Admin or Accounts can refund an online payment.");
    if (original.direction !== "COLLECTION" || original.status !== "VERIFIED" || original.method !== "GATEWAY" || !original.gatewayRef?.startsWith("pay_")) {
      throw AppError.conflict("Only a verified online payment can be refunded through Razorpay. For any other payment, record the refund by hand.");
    }
    const razorpay = await this.gateways.razorpay();
    if (!razorpay) throw AppError.conflict("Razorpay isn't connected. Add your keys under Payment gateway first.");

    // Reserve the amount first, under a lock on the payment, so two people refunding at once can't both succeed.
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${original.id}::uuid FOR UPDATE`;
      const refundable = await this.refundable(tx, original.id, original.amount);
      if (refundable <= 0) throw AppError.conflict("Nothing is left to refund on this payment.");
      const amount = input.amount ?? refundable;
      if (amount > refundable) throw AppError.conflict(`Only ${money(refundable)} can still be refunded on this payment.`);
      const created = await tx.payment.create({
        data: {
          receiptNo: await this.sequences.next("receipt", tx),
          bookingId: original.bookingId,
          direction: "REFUND",
          method: "GATEWAY",
          amount,
          status: "PENDING",
          refundOfId: original.id,
          recordedById: actor.id,
          notes: `Refund: ${input.reason}`,
          reference: `Refund of ${original.receiptNo} through Razorpay`,
        },
      });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment.refund_requested", entityType: "Payment", entityId: created.id, after: { amount, of: original.receiptNo, reason: input.reason } }, tx);
      return created;
    });

    try {
      const refund = await razorpay.client.createRefund({
        paymentId: original.gatewayRef,
        amount: row.amount,
        receipt: row.receiptNo,
        notes: { paymentRowId: row.id, bookingRef: original.booking.refNo, refundOf: original.receiptNo, reason: input.reason.slice(0, 200) },
      });
      await this.apply(row.id, refund);
    } catch (error) {
      if (error instanceof GatewayError && error.definitive) {
        // Razorpay said no, so nothing was sent: free the reserved amount and tell the person why.
        await this.settle(row.id, "REJECTED", `Razorpay refused: ${error.message}`);
        throw AppError.conflict(error.message);
      }
      // No clear answer. The refund may or may not exist, so the row stays pending and reconciliation finds out.
      this.logger.warn(`No clear answer from Razorpay for refund ${row.receiptNo}: ${error instanceof Error ? error.message : error}`);
      return { id: row.id, receiptNo: row.receiptNo, amount: row.amount, status: "PENDING", message: "We couldn't get an answer from Razorpay yet. The refund is marked pending and will be checked again automatically — please don't send it again." };
    }

    const current = await this.prisma.payment.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } });
    return {
      id: row.id,
      receiptNo: row.receiptNo,
      amount: row.amount,
      status: current.status,
      message: current.status === "VERIFIED" ? `${money(row.amount)} refunded.` : `Refund of ${money(row.amount)} started. Razorpay usually completes it in 5–7 working days, and it counts here once it does.`,
    };
  }

  /** What is still refundable on a payment: its amount minus every refund asked for against it, finished or still pending. */
  private async refundable(db: Pick<Prisma.TransactionClient, "payment">, paymentId: string, amount: number): Promise<number> {
    const taken = await db.payment.aggregate({ where: { refundOfId: paymentId, status: { in: ["PENDING", "VERIFIED"] } }, _sum: { amount: true } });
    return amount - (taken._sum.amount ?? 0);
  }

  // ─── Razorpay tells us ────────────────────────────────────────────────────

  /** A refund finished (or failed) at Razorpay. Repeats are ignored. */
  async handleEvent(event: RefundEvent): Promise<EventResult> {
    let inboundId: string;
    try {
      inboundId = (await this.prisma.inboundEvent.create({ data: { channel: "PAYMENT_GATEWAY", externalId: event.dedupeKey, payload: event as unknown as Prisma.InputJsonValue } })).id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "duplicate" };
      throw error;
    }
    try {
      const outcome = await this.applyEvent(event);
      await this.prisma.inboundEvent.update({ where: { id: inboundId }, data: { status: outcome.status === "processed" ? "PROCESSED" : outcome.reason ? "FAILED" : "IGNORED", error: outcome.reason ?? null, processedAt: new Date() } });
      return { status: outcome.status };
    } catch (error) {
      await this.prisma.inboundEvent.delete({ where: { id: inboundId } }).catch(() => undefined); // let the retry try again
      throw error;
    }
  }

  private async applyEvent(event: RefundEvent): Promise<{ status: "processed" | "ignored"; reason?: string }> {
    const ours = await this.prisma.payment.findFirst({
      where: { direction: "REFUND", OR: [{ gatewayRef: event.refundId }, ...(event.rowId ? [{ id: event.rowId }] : [])] },
    });

    if (ours) {
      if (ours.amount !== event.amount) {
        this.logger.error(`Refund ${event.refundId}: Razorpay says ${money(event.amount)} but ${ours.receiptNo} is ${money(ours.amount)}. Left as it is.`);
        return { status: "ignored", reason: `Amount mismatch: Razorpay ${event.amount}, ours ${ours.amount}` };
      }
      await this.prisma.payment.updateMany({ where: { id: ours.id, gatewayRef: null }, data: { gatewayRef: event.refundId } });
      const changed = await this.settle(ours.id, event.type === "refund.processed" ? "VERIFIED" : "REJECTED", event.type === "refund.failed" ? "Razorpay could not complete this refund." : undefined, event.refundId);
      return { status: changed ? "processed" : "ignored" };
    }

    // Not one we started. A refund made straight from the Razorpay dashboard still changed the customer's money, so the books must show it.
    if (event.type === "refund.failed") return { status: "ignored" };
    const original = await this.prisma.payment.findFirst({ where: { gatewayRef: event.paymentId, direction: "COLLECTION", method: "GATEWAY", status: "VERIFIED" }, include: { booking: { include: { customer: true } } } });
    if (!original) return { status: "ignored", reason: "Refund for a payment we have no record of" };
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.payment.create({
        data: {
          receiptNo: await this.sequences.next("receipt", tx),
          bookingId: original.bookingId,
          direction: "REFUND",
          method: "GATEWAY",
          amount: event.amount,
          status: "VERIFIED",
          verifiedAt: new Date(),
          gatewayRef: event.refundId,
          refundOfId: original.id,
          reference: `Refund ${event.refundId} (made in the Razorpay dashboard)`,
          notes: "Refunded directly from the Razorpay dashboard",
        },
      });
      await this.audit.record({ action: "payment.refund_recorded_from_gateway", entityType: "Payment", entityId: row.id, after: { amount: event.amount, refundId: event.refundId } }, tx);
      return row;
    });
    await this.notifyCustomer(created.id);
    return { status: "processed" };
  }

  // ─── Safety net ───────────────────────────────────────────────────────────

  /** Checks refunds that are still pending: asks Razorpay what became of them. Safe to run as often as you like. */
  async reconcilePending(): Promise<{ checked: number; resolved: number }> {
    const razorpay = await this.gateways.razorpay();
    if (!razorpay) return { checked: 0, resolved: 0 };
    const rows = await this.prisma.payment.findMany({
      where: { direction: "REFUND", method: "GATEWAY", status: "PENDING", refundOfId: { not: null }, createdAt: { lt: new Date(Date.now() - 2 * MINUTE), gt: new Date(Date.now() - 14 * DAY) } },
      include: { refundOf: true },
      orderBy: { createdAt: "asc" },
      take: 50,
    });
    let resolved = 0;
    for (const row of rows) {
      try {
        let refund: RazorpayRefund | null = null;
        if (row.gatewayRef?.startsWith("rfnd_")) refund = await razorpay.client.fetchRefund(row.gatewayRef);
        else if (row.refundOf?.gatewayRef) refund = (await razorpay.client.fetchPaymentRefunds(row.refundOf.gatewayRef)).find((r) => refundNote(r, "paymentRowId") === row.id) ?? null;

        if (refund) {
          if (await this.apply(row.id, refund)) resolved++;
        } else if (Date.now() - row.createdAt.getTime() > NEVER_ARRIVED_AFTER) {
          // Asked, waited, and Razorpay has no such refund: the request never arrived. Free the amount so it can be tried again.
          if (await this.settle(row.id, "REJECTED", "Razorpay has no record of this refund — the request didn't go through.")) resolved++;
        }
      } catch (error) {
        this.logger.warn(`Refund reconciliation skipped ${row.receiptNo}: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (resolved > 0) this.logger.log(`Refund reconciliation settled ${resolved} refund(s)`);
    return { checked: rows.length, resolved };
  }

  // ─── Shared by every route ────────────────────────────────────────────────

  /** Records Razorpay's id for our refund and, if it already finished, settles it. Returns whether the row changed state. */
  private async apply(rowId: string, refund: RazorpayRefund): Promise<boolean> {
    await this.prisma.payment.updateMany({ where: { id: rowId, gatewayRef: null }, data: { gatewayRef: refund.id } });
    if (refund.status === "processed") return this.settle(rowId, "VERIFIED", undefined, refund.id);
    if (refund.status === "failed") return this.settle(rowId, "REJECTED", "Razorpay could not complete this refund.", refund.id);
    return false; // still pending at Razorpay
  }

  /** Moves a pending refund to its final state. Does nothing (and returns false) if it already has one, so every route can call it. */
  private async settle(rowId: string, outcome: "VERIFIED" | "REJECTED", reason?: string, refundId?: string): Promise<boolean> {
    const row = await this.prisma.payment.findUnique({ where: { id: rowId }, include: { booking: { include: { customer: true } } } });
    if (!row || row.status !== "PENDING") return false;
    const moved = await this.prisma.payment.updateMany({
      where: { id: rowId, status: "PENDING" },
      data:
        outcome === "VERIFIED"
          ? { status: "VERIFIED", verifiedAt: new Date(), reference: refundId ? `Refund ${refundId} processed by Razorpay` : row.reference }
          : { status: "REJECTED", verifiedAt: new Date(), notes: [row.notes, reason].filter(Boolean).join("\n") },
    });
    if (moved.count === 0) return false; // another route got there first
    await this.audit.record({ action: outcome === "VERIFIED" ? "payment.refund_processed" : "payment.refund_failed", entityType: "Payment", entityId: rowId, after: { amount: row.amount, refundId: refundId ?? null, reason: reason ?? null } });
    if (outcome === "VERIFIED") await this.notifyCustomer(rowId);
    else if (refundId) await this.notifyStaffOfFailure(row, reason ?? "");
    return true;
  }

  private async notifyCustomer(rowId: string) {
    try {
      const row = await this.prisma.payment.findUnique({ where: { id: rowId }, include: { booking: { include: { customer: true } } } });
      if (!row?.booking.customer.email) return;
      await this.mail.send({
        ...emails.refundProcessed({ customerName: row.booking.customer.fullName, receiptNo: row.receiptNo, amount: row.amount, bookingRef: row.booking.refNo }),
        to: row.booking.customer.email,
        toName: row.booking.customer.fullName,
        dedupeKey: `refund:${row.id}`,
        entityType: "Payment",
        entityId: row.id,
      });
    } catch (error) {
      this.logger.error(`Refund recorded but its email failed: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** The customer is still owed money, so a failure must reach a person. */
  private async notifyStaffOfFailure(row: { id: string; amount: number; receiptNo: string; bookingId: string; booking: { refNo: string; customer: { fullName: string } } }, reason: string) {
    try {
      await this.mail.sendToStaff(["SUPER_ADMIN", "ACCOUNTS"], () =>
        emails.refundFailedToStaff({ customerName: row.booking.customer.fullName, bookingRef: row.booking.refNo, amount: row.amount, receiptNo: row.receiptNo, reason, url: `${this.config.get("APP_URL")}/admin/bookings/${row.bookingId}` }),
      );
    } catch (error) {
      this.logger.error(`Refund failed and so did the alert email: ${error instanceof Error ? error.message : error}`);
    }
  }
}
