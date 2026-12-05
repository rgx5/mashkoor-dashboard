import { Injectable } from "@nestjs/common";
import { subject } from "@casl/ability";
import { accessibleBy } from "@casl/prisma";
import { istYmd, type CreditNoteData, type CreditNoteDetail, type CreditNoteLine, type CreditNoteListQuery, type InvoiceGst, type Paginated, type CreditNoteRow } from "@mashkoor/shared";
import type { Prisma } from "@prisma/client";
import { fromDateOnly, toDateOnly } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { assertBooksOpen } from "../../../core/books/period-lock";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { emails } from "../../../core/mail/templates";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { ActivitiesService } from "../../activities/domain/activities.service";
import { buildCreditLines, creditGst, creditSummary, creditTotal, CreditError, toCreditNoteRow } from "./credit-note-math";
import { InvoiceLinkService } from "./invoice-links.service";
import { netOf, paidOf, refundDueOf } from "./invoice-math";
import { normalizeLines } from "./invoices.service";

const include = {
  invoice: { include: { payments: { select: { status: true, direction: true, amount: true } }, creditNotes: { select: { status: true, total: true } }, booking: { select: { id: true, refNo: true } } } },
  customer: { select: { id: true, refNo: true, fullName: true, email: true } },
} satisfies Prisma.CreditNoteInclude;
type NoteWithRefs = Prisma.CreditNoteGetPayload<{ include: typeof include }>;

const inr = (n: number) => `Rs. ${n.toLocaleString("en-IN")}`;
/** Noon in India on a date, so a financial year is picked by the date the credit note carries, not by the server's clock. */
const noonIst = (ymd: string) => new Date(`${ymd}T06:30:00.000Z`);

/**
 * Credit notes. An invoice with money against it can't be edited, so a price cut, a cancelled service or a correction is a credit note
 * that takes part or all of it back. It reduces what the invoice (and the booking behind it) is worth, with the GST reversed at the invoice's
 * own rates. It never moves money: if the customer has already paid more than they now owe, the credit note says so and the refund is
 * made through the usual refund flow.
 */
@Injectable()
export class CreditNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly activities: ActivitiesService,
    private readonly mail: MailService,
    private readonly links: InvoiceLinkService,
  ) {}

  async list(actor: RequestUser, query: CreditNoteListQuery): Promise<Paginated<CreditNoteRow>> {
    const ability = this.abilities.forUser(actor);
    const q = query.q;
    const where: Prisma.CreditNoteWhereInput = {
      AND: [
        { invoice: accessibleBy(ability).Invoice },
        query.invoiceId ? { invoiceId: query.invoiceId } : {},
        query.customerId ? { customerId: query.customerId } : {},
        query.status ? { status: query.status } : {},
        q ? { OR: [{ refNo: { contains: q, mode: "insensitive" } }, { invoice: { refNo: { contains: q, mode: "insensitive" } } }, { customer: { fullName: { contains: q, mode: "insensitive" } } }] } : {},
      ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.creditNote.count({ where }),
      this.prisma.creditNote.findMany({ where, include, orderBy: { createdAt: "desc" }, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ]);
    return { data: rows.map((n) => toCreditNoteRow(n, n.invoice, n.customer)), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  async get(actor: RequestUser, id: string): Promise<CreditNoteDetail> {
    await this.findAccessible(actor, id, "read");
    return this.detail(id);
  }

  /** Issues a credit note against an invoice. The invoice row is locked first, so two people crediting it at once can't together credit more than it is worth. */
  async create(actor: RequestUser, input: CreditNoteData): Promise<CreditNoteDetail> {
    const probe = await this.prisma.invoice.findUnique({ where: { id: input.invoiceId } });
    if (!probe) throw AppError.notFound("Invoice");
    if (!this.abilities.forUser(actor).can("credit", subject("Invoice", probe))) throw AppError.forbidden();

    const today = istYmd();
    const issueDate = input.issueDate ?? today;
    if (issueDate > today) throw AppError.conflict("A credit note can't be dated in the future");
    if (issueDate < (toDateOnly(probe.issueDate) ?? issueDate)) throw AppError.conflict("A credit note can't be dated before the invoice it credits");

    const id = await this.prisma.$transaction(async (tx) => {
      await assertBooksOpen(tx, [issueDate], "a credit note can't be dated then. Use a later date");
      await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${input.invoiceId}::uuid FOR UPDATE`;
      const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: input.invoiceId }, include: { creditNotes: true, booking: { select: { id: true, totalSell: true } } } });
      if (invoice.status !== "ISSUED") throw AppError.conflict("This invoice has been cancelled, so it can't be credited");

      const invoiceLines = normalizeLines(invoice.lines);
      const summary = creditSummary(invoice, invoiceLines, invoice.creditNotes);
      let lines: CreditNoteLine[];
      try {
        lines = buildCreditLines(input.lines, invoiceLines, summary);
      } catch (error) {
        if (error instanceof CreditError) throw AppError.conflict(error.message);
        throw error;
      }
      const total = creditTotal(lines, input.adjustment);
      if (total <= 0) throw AppError.conflict("The credit note comes to nothing");
      if (total > summary.net) throw AppError.conflict(`Only ${inr(summary.net)} is left to credit on this invoice`);

      // The booking is worth less by what was credited, so receivables, reports and the customer's balance follow. What was taken off is kept so cancelling puts back exactly that.
      const reduced = Math.min(total, invoice.booking.totalSell);
      await tx.booking.update({ where: { id: invoice.bookingId }, data: { totalSell: { decrement: reduced } } });

      const note = await tx.creditNote.create({
        data: {
          refNo: await this.sequences.next("creditNote", tx, noonIst(issueDate)),
          invoiceId: invoice.id,
          customerId: invoice.customerId,
          issueDate: fromDateOnly(issueDate) ?? undefined,
          reason: input.reason,
          lines: lines as unknown as Prisma.InputJsonValue,
          adjustment: input.adjustment,
          total,
          gst: (creditGst(invoice.gst as InvoiceGst | null, lines) as unknown as Prisma.InputJsonValue) ?? undefined,
          bookingReduced: reduced,
          createdById: actor.id,
        },
      });
      const text = `Credit note ${note.refNo} for ${inr(total)} issued against invoice ${invoice.refNo}`;
      const entity = invoice.leadId ? ({ entityType: "LEAD", entityId: invoice.leadId } as const) : ({ entityType: "CUSTOMER", entityId: invoice.customerId } as const);
      await this.activities.record({ ...entity, customerId: invoice.customerId, type: "SYSTEM", body: text, actorId: actor.id }, tx);
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "credit_note.created", entityType: "CreditNote", entityId: note.id, after: { refNo: note.refNo, invoiceId: invoice.id, total, reason: input.reason } }, tx);
      return note.id;
    });
    return this.detail(id);
  }

  /** Cancels a credit note, which puts its amount back on the invoice. Refused once a refund has gone out since, as the customer would then be billed again for money already returned. */
  async cancel(actor: RequestUser, id: string): Promise<CreditNoteDetail> {
    const existing = await this.findAccessible(actor, id, "credit");
    if (existing.status === "CANCELLED") return this.detail(id);
    await this.prisma.$transaction(async (tx) => {
      await assertBooksOpen(tx, [toDateOnly(existing.issueDate)], "this credit note can't be cancelled");
      await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${existing.invoiceId}::uuid FOR UPDATE`;
      const note = await tx.creditNote.findUniqueOrThrow({ where: { id }, include: { invoice: { select: { bookingId: true, refNo: true, leadId: true, customerId: true } } } });
      if (note.status === "CANCELLED") return;
      const refunded = await tx.payment.count({ where: { invoiceId: note.invoiceId, direction: "REFUND", status: { not: "REJECTED" }, createdAt: { gte: note.createdAt } } });
      if (refunded > 0) throw AppError.conflict("A refund has been made against this invoice since the credit note was issued, so it can't be cancelled.");
      await tx.creditNote.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
      await tx.booking.update({ where: { id: note.invoice.bookingId }, data: { totalSell: { increment: note.bookingReduced } } });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "credit_note.cancelled", entityType: "CreditNote", entityId: id, after: { refNo: note.refNo, total: note.total } }, tx);
      const entity = note.invoice.leadId ? ({ entityType: "LEAD", entityId: note.invoice.leadId } as const) : ({ entityType: "CUSTOMER", entityId: note.invoice.customerId } as const);
      await this.activities.record({ ...entity, customerId: note.invoice.customerId, type: "SYSTEM", body: `Credit note ${note.refNo} against invoice ${note.invoice.refNo} was cancelled`, actorId: actor.id }, tx);
    });
    return this.detail(id);
  }

  /** Emails the customer the credit note, with a link to its PDF. */
  async send(actor: RequestUser, id: string): Promise<{ sent: boolean; reason?: string }> {
    await this.findAccessible(actor, id, "credit");
    const note: NoteWithRefs = await this.prisma.creditNote.findUniqueOrThrow({ where: { id }, include });
    if (note.status === "CANCELLED") throw AppError.conflict("This credit note has been cancelled");
    if (!note.customer.email) return { sent: false, reason: "This customer has no email address on file" };
    const paid = paidOf(note.invoice.payments);
    await this.mail.send({
      ...emails.creditNote({
        customerName: note.customer.fullName,
        creditRef: note.refNo,
        invoiceRef: note.invoice.refNo,
        total: note.total,
        reason: note.reason,
        newBalance: Math.max(0, netOf(note.invoice) - paid),
        refundDue: refundDueOf(note.invoice, paid),
        pdfUrl: this.links.creditNotePdfUrl(id),
      }),
      to: note.customer.email,
      toName: note.customer.fullName,
      entityType: "CreditNote",
      entityId: id,
    });
    await this.prisma.creditNote.update({ where: { id }, data: { sentAt: new Date() } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "credit_note.sent", entityType: "CreditNote", entityId: id });
    return { sent: true };
  }

  async findAccessible(actor: RequestUser, id: string, action: "read" | "credit") {
    const note = await this.prisma.creditNote.findUnique({ where: { id }, include: { invoice: true } });
    if (!note) throw AppError.notFound("Credit note");
    if (!this.abilities.forUser(actor).can(action, subject("Invoice", note.invoice))) throw AppError.forbidden();
    return note;
  }

  async detail(id: string): Promise<CreditNoteDetail> {
    const n: NoteWithRefs = await this.prisma.creditNote.findUniqueOrThrow({ where: { id }, include });
    const paid = paidOf(n.invoice.payments);
    return {
      ...toCreditNoteRow(n, n.invoice, n.customer),
      lines: (n.lines as unknown as CreditNoteLine[]) ?? [],
      adjustment: n.adjustment,
      gst: (n.gst as InvoiceGst | null) ?? null,
      customerEmail: n.customer.email,
      refundDue: refundDueOf(n.invoice, paid),
      booking: n.invoice.booking,
    };
  }
}
