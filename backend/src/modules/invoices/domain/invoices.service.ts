import { Injectable } from "@nestjs/common";
import { subject } from "@casl/ability";
import { accessibleBy } from "@casl/prisma";
import {
  buildInvoiceGst,
  daysOverdue,
  isValidGstin,
  normalizeGstin,
  istYmd,
  itineraryLineSchema,
  itineraryTotal,
  lineTotal,
  type CompanyProfile,
  type InvoiceData,
  type InvoiceGst,
  type InvoiceGstContext,
  type InvoiceDetail,
  type InvoiceLine,
  type InvoiceListQuery,
  type InvoicePaymentState,
  type InvoicePrefill,
  type InvoiceRow,
  type InvoiceUpdateData,
  type ItineraryLine,
  type QuoteLine,
  type ItineraryLineKind,
  type Paginated,
  stateCodeFromGstin,
} from "@mashkoor/shared";
import { Prisma, type BookingItemType } from "@prisma/client";
import { fromDateOnly, toDateOnly, toIso } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { assertBooksOpen, booksClosedError, closedThroughFor } from "../../../core/books/period-lock";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { lockRow } from "../../../core/prisma/lock-row";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { INVOICE_SCOPE, likeContains, scopeSql, sqlAnd, toNumber } from "../../../core/prisma/raw-sql";
import { invoiceMoneySql } from "./invoice-sql";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { ActivitiesService } from "../../activities/domain/activities.service";
import { ITEM_ORDER } from "../../bookings/domain/item-order";
import { CompanyService } from "../../company/company.service";
import { creditedOf, creditSummary, toCreditNoteRow } from "./credit-note-math";
import { balanceOf, netOf, paidOf, refundDueOf } from "./invoice-math";
import { InvoiceRemindersService } from "./invoice-reminders.service";

const include = {
  booking: { select: { id: true, refNo: true, productType: true } },
  customer: { select: { id: true, refNo: true, fullName: true, email: true } },
  lead: { select: { id: true, refNo: true } },
  payments: { orderBy: { createdAt: "asc" } },
  creditNotes: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.InvoiceInclude;
type InvoiceWithRefs = Prisma.InvoiceGetPayload<{ include: typeof include }>;

/** Reads the lines of any invoice. Ones raised before the builder existed only have a description, quantity and price. */
export const normalizeLines = (raw: unknown): InvoiceLine[] =>
  (Array.isArray(raw) ? raw : []).map((item) => {
    const parsed = itineraryLineSchema.safeParse(item);
    if (parsed.success) return parsed.data;
    const o = (item ?? {}) as { description?: unknown; quantity?: unknown; unitPrice?: unknown };
    return { kind: "OTHER", description: String(o.description ?? "Item"), detail: null, quantity: Math.max(1, Number(o.quantity) || 1), unitPrice: Math.max(0, Math.round(Number(o.unitPrice) || 0)), currency: "INR", foreignAmount: null, fxRate: null, discount: 0, taxPercent: 0 } satisfies ItineraryLine;
  });

/** The same value written the same way, whatever order the database returns its keys in. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/** Whether an edit changes anything that appears in the books: the date, the lines, the total or the tax details. */
function changesFigures(invoice: { issueDate: Date; lines: unknown; adjustment: number; placeOfSupply: string | null; gst: unknown }, input: InvoiceUpdateData): boolean {
  const gst = (invoice.gst as InvoiceGst | null) ?? null;
  const differs = (given: string | null | undefined, stored: string | null | undefined) => given !== undefined && (given ?? null) !== (stored ?? null);
  return (
    (Boolean(input.issueDate) && input.issueDate !== toDateOnly(invoice.issueDate)) ||
    (input.lines !== undefined && canonical(normalizeLines(input.lines)) !== canonical(normalizeLines(invoice.lines))) ||
    (input.adjustment !== undefined && input.adjustment !== invoice.adjustment) ||
    differs(input.placeOfSupply, gst?.placeOfSupply?.code ?? invoice.placeOfSupply) ||
    differs(input.buyerGstin, gst?.buyer.gstin) ||
    differs(input.buyerAddress, gst?.buyer.address)
  );
}

/** The kind of booking item a quotation line becomes when a booking is created behind a stand-alone invoice. */
const ITEM_TYPE: Record<ItineraryLineKind, BookingItemType> = { FLIGHT: "FLIGHT", HOTEL: "HOTEL", VISA: "VISA", MEALS: "OTHER", TRANSPORT: "OTHER", OTHER: "OTHER" };

const stateOf = (i: InvoiceWithRefs, paid: number): InvoicePaymentState => {
  if (i.status === "CANCELLED") return "CANCELLED";
  const net = netOf(i);
  if (net === 0 && creditedOf(i.creditNotes) > 0) return "CREDITED";
  return net > 0 && paid >= net ? "PAID" : paid > 0 ? "PARTIAL" : "UNPAID";
};

const toRow = (i: InvoiceWithRefs, today = istYmd()): InvoiceRow => {
  const paid = paidOf(i.payments);
  const balance = balanceOf(i, paid);
  const late = i.status === "ISSUED" && balance > 0 ? daysOverdue(toDateOnly(i.dueDate), today) : 0;
  return {
    id: i.id,
    refNo: i.refNo,
    state: stateOf(i, paid),
    booking: i.booking,
    customer: { id: i.customer.id, refNo: i.customer.refNo, fullName: i.customer.fullName },
    issueDate: toDateOnly(i.issueDate)!,
    dueDate: toDateOnly(i.dueDate),
    total: i.total,
    credited: creditedOf(i.creditNotes),
    paid,
    balance,
    refundDue: refundDueOf(i, paid),
    overdue: late > 0,
    daysOverdue: late,
    sentAt: toIso(i.sentAt),
    createdAt: toIso(i.createdAt)!,
  };
};

const toDetail = (i: InvoiceWithRefs): InvoiceDetail => ({
  ...toRow(i),
  lines: normalizeLines(i.lines),
  adjustment: i.adjustment,
  subject: i.subject,
  notes: i.notes,
  terms: i.terms,
  itineraryId: i.itineraryId,
  ownsBooking: i.ownsBooking,
  productType: i.booking.productType,
  linesLocked: i.payments.some((p) => p.status !== "REJECTED") || i.creditNotes.some((n) => n.status === "ISSUED"),
  creditNotes: i.creditNotes.map((n) => toCreditNoteRow(n, i, i.customer)),
  creditSummary: creditSummary(i, normalizeLines(i.lines), i.creditNotes),
  lead: i.lead,
  customerEmail: i.customer.email,
  payments: i.payments.map((p) => ({ id: p.id, receiptNo: p.receiptNo, direction: p.direction, method: p.method, amount: p.amount, status: p.status, reference: p.reference, createdAt: toIso(p.createdAt)! })),
  gst: (i.gst as InvoiceGst | null) ?? null,
  placeOfSupply: i.placeOfSupply,
});

/** An unusable seller GSTIN would print a wrong tax invoice, so stop and say where to fix it. */
function assertSellerGstin(profile: CompanyProfile) {
  if (profile.gstin && !isValidGstin(profile.gstin)) throw AppError.conflict("The GSTIN in the company profile is not valid. Fix it under Administration → Company profile before raising an invoice.");
}

const inr = (n: number) => `Rs. ${n.toLocaleString("en-IN")}`;

/**
 * Invoices. The accountant raises one from a booking — the accepted quotation's lines, copied — sends it to the
 * customer and records each payment against it. Paid and balance are never stored: they are worked out from the
 * verified payments, so the invoice can't drift out of step with the ledger.
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly activities: ActivitiesService,
    private readonly mail: MailService,
    private readonly reminders: InvoiceRemindersService,
    private readonly company: CompanyService,
  ) {}

  async list(actor: RequestUser, query: InvoiceListQuery): Promise<Paginated<InvoiceRow>> {
    const ability = this.abilities.forUser(actor);
    const today = istYmd();
    const needle = query.q ? likeContains(query.q) : null;
    const where = sqlAnd([
      scopeSql(accessibleBy(ability).Invoice, "i", INVOICE_SCOPE),
      query.customerId && Prisma.sql`i."customerId" = ${query.customerId}::uuid`,
      query.bookingId && Prisma.sql`i."bookingId" = ${query.bookingId}::uuid`,
      needle && Prisma.sql`(i."refNo" ILIKE ${needle} OR c."fullName" ILIKE ${needle} OR b."refNo" ILIKE ${needle})`,
    ]);
    // Paid, unpaid and overdue follow from payments and credit notes, so the database works them out before paging.
    const filtered = sqlAnd([query.state && Prisma.sql`v.state = ${query.state}`, query.overdue !== undefined && Prisma.sql`v.overdue = ${query.overdue}`]);
    const matching = (lookup: "all" | "each") => Prisma.sql`FROM (${invoiceMoneySql(where, today, lookup)}) v WHERE ${filtered}`;
    const [counted, picked] = await this.prisma.$transaction(
      [
        this.prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`SELECT COUNT(*) AS count ${matching("all")}`),
        this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT v.id ${matching("each")} ORDER BY v."createdAt" DESC, v.id LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    const found = picked.length ? await this.prisma.invoice.findMany({ where: { id: { in: picked.map((p) => p.id) } }, include }) : [];
    const byId = new Map(found.map((i) => [i.id, i]));
    const data = picked.flatMap((p) => {
      const invoice = byId.get(p.id);
      return invoice ? [toRow(invoice, today)] : [];
    });
    return { data, meta: { page: query.page, pageSize: query.pageSize, total: toNumber(counted[0]?.count) } };
  }

  async get(actor: RequestUser, id: string): Promise<InvoiceDetail> {
    await this.findAccessible(actor, id, "read");
    return this.detail(id);
  }

  /**
   * Raises an invoice. Against an existing booking it takes the booking's customer (and, unless lines are given, its items).
   * With just a customer it is written from scratch: a booking is created behind it so payments, receivables and the
   * accounts screens work exactly as they do for any other sale.
   */
  async create(actor: RequestUser, input: InvoiceData): Promise<InvoiceDetail> {
    const ability = this.abilities.forUser(actor);
    const booking = input.bookingId ? await this.prisma.booking.findUnique({ where: { id: input.bookingId }, include: { items: { orderBy: ITEM_ORDER } } }) : null;
    if (input.bookingId && !booking) throw AppError.notFound("Booking");
    if (booking) {
      if (!ability.can("read", subject("Booking", booking))) throw AppError.forbidden();
      if (booking.status === "CANCELLED" || booking.status === "FAILED") throw AppError.conflict("This booking is cancelled, so it can't be invoiced");
      const existing = await this.prisma.invoice.findFirst({ where: { bookingId: booking.id, status: "ISSUED" }, select: { refNo: true } });
      if (existing) throw AppError.conflict(`This booking already has invoice ${existing.refNo}. Cancel it first to raise a new one.`);
    }
    const customerId = booking?.customerId ?? input.customerId!;
    const customer = await this.prisma.customer.findFirst({ where: { id: customerId, deletedAt: null }, select: { id: true, fullName: true, gstin: true, billingAddress: true, state: true } });
    if (!customer) throw AppError.notFound("Customer");
    const profile = await this.company.get();
    assertSellerGstin(profile);

    const fromBooking: ItineraryLine[] = booking
      ? booking.items.map((item) => ({ kind: "OTHER" as const, description: item.description, detail: null, quantity: item.quantity, unitPrice: item.sellPrice, currency: "INR", foreignAmount: null, fxRate: null, discount: 0, taxPercent: 0 }))
      : [];
    const given = input.lines && input.lines.length > 0;
    const lines = given ? input.lines! : fromBooking;
    if (lines.length === 0) throw AppError.conflict("This booking has no priced items to invoice");
    const adjustment = given ? input.adjustment : -(booking?.discount ?? 0);
    const total = itineraryTotal(lines, adjustment);
    const gst = buildInvoiceGst({
      seller: { name: profile.legalName || profile.name, gstin: profile.gstin },
      buyer: { name: customer.fullName, gstin: input.buyerGstin ?? customer.gstin, address: input.buyerAddress ?? customer.billingAddress, state: customer.state },
      placeOfSupply: input.placeOfSupply,
      lines,
    });
    const itineraryId = input.itineraryId ?? (booking ? ((await this.prisma.itinerary.findFirst({ where: { convertedBookingId: booking.id }, select: { id: true } }))?.id ?? null) : null);

    const issueDate = input.issueDate ?? istYmd();
    const created = await this.prisma.$transaction(async (tx) => {
      await assertBooksOpen(tx, [issueDate], "an invoice can't be dated then. Use a later date");
      if (booking) {
        // The check above can pass for two requests at once; this one, behind the lock, cannot.
        await lockRow(tx, "Booking", booking.id);
        const raced = await tx.invoice.findFirst({ where: { bookingId: booking.id, status: "ISSUED" }, select: { refNo: true } });
        if (raced) throw AppError.conflict(`This booking already has invoice ${raced.refNo}. Cancel it first to raise a new one.`);
      }
      let bookingId = booking?.id;
      let leadId = booking?.leadId ?? null;
      let ownsBooking = false;
      if (!bookingId) {
        const costs = await this.quotedCosts(tx, input.itineraryId, customerId);
        const items = this.bookingItems(lines, costs);
        const made = await tx.booking.create({
          data: {
            refNo: await this.sequences.next("booking", tx),
            customerId,
            productType: input.productType,
            status: "PENDING_PAYMENT",
            totalSell: total,
            discount: Math.max(0, -adjustment),
            ownerId: actor.id,
            createdById: actor.id,
            notes: input.subject ?? undefined,
            totalCost: items.reduce((sum, i) => sum + (i.costPrice ?? 0) * (i.quantity ?? 1), 0),
            items: { create: items },
          },
        });
        bookingId = made.id;
        ownsBooking = true;
      }
      if (input.itineraryId && !leadId) leadId = (await tx.itinerary.findUnique({ where: { id: input.itineraryId }, select: { leadId: true } }))?.leadId ?? null;
      const invoice = await tx.invoice.create({
        data: {
          refNo: await this.sequences.next("invoice", tx),
          bookingId,
          customerId,
          leadId,
          itineraryId,
          issueDate: fromDateOnly(issueDate)!,
          dueDate: fromDateOnly(input.dueDate) ?? null,
          lines: lines as unknown as Prisma.InputJsonValue,
          adjustment,
          total,
          subject: input.subject,
          notes: input.notes,
          terms: input.terms,
          placeOfSupply: gst.placeOfSupply?.code ?? null,
          gst: gst as unknown as Prisma.InputJsonValue,
          ownsBooking,
          createdById: actor.id,
        },
      });
      const note = `Invoice ${invoice.refNo} raised for ${inr(total)}`;
      if (leadId) await this.activities.record({ entityType: "LEAD", entityId: leadId, customerId, type: "SYSTEM", body: note, actorId: actor.id }, tx);
      else await this.activities.record({ entityType: "CUSTOMER", entityId: customerId, customerId, type: "SYSTEM", body: note, actorId: actor.id }, tx);
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.created", entityType: "Invoice", entityId: invoice.id, after: { refNo: invoice.refNo, total, bookingId, ownsBooking } }, tx);
      return invoice;
    });
    return this.detail(created.id);
  }

  /**
   * Edits an invoice that is still open. Once any payment is recorded against it the priced lines are fixed — what the customer
   * paid towards must not change underneath them — and only the wording, dates and terms can still be edited.
   */
  async update(actor: RequestUser, id: string, input: InvoiceUpdateData): Promise<InvoiceDetail> {
    const invoice = await this.findAccessible(actor, id, "update");
    if (invoice.status === "CANCELLED") throw AppError.conflict("This invoice has been cancelled");
    const paymentsRecorded = (await this.prisma.payment.count({ where: { invoiceId: id, status: { not: "REJECTED" } } })) > 0;
    const changesMoney = input.lines !== undefined || input.adjustment !== undefined;
    if (paymentsRecorded && changesMoney) throw AppError.conflict("Payments are recorded against this invoice, so its lines and total can't change. Issue a credit note for what changed, or cancel the payments first.");
    if (changesMoney && (await this.prisma.creditNote.count({ where: { invoiceId: id, status: "ISSUED" } })) > 0) throw AppError.conflict("Credit notes refer to this invoice's lines, so its lines and total can't change. Cancel the credit notes first.");
    if (input.lines !== undefined && input.lines.length === 0) throw AppError.conflict("An invoice needs at least one line");

    const lines = input.lines ?? normalizeLines(invoice.lines);
    const adjustment = input.adjustment ?? invoice.adjustment;
    const total = itineraryTotal(lines, adjustment);

    // The tax split follows the lines and the GST details. Money can't change once payments exist, but who is billed and where can.
    const gstChanged = input.lines !== undefined || input.placeOfSupply !== undefined || input.buyerGstin !== undefined || input.buyerAddress !== undefined;
    let gst: InvoiceGst | undefined;
    if (gstChanged) {
      const previous = (invoice.gst as InvoiceGst | null) ?? null;
      const customer = await this.prisma.customer.findUniqueOrThrow({ where: { id: invoice.customerId }, select: { fullName: true, gstin: true, billingAddress: true, state: true } });
      const profile = previous ? null : await this.company.get();
      if (profile) assertSellerGstin(profile);
      gst = buildInvoiceGst({
        // Whoever issued the invoice stays on it, even if the company profile has changed since.
        seller: previous ? { name: previous.seller.name, gstin: previous.seller.gstin } : { name: profile!.legalName || profile!.name, gstin: profile!.gstin },
        buyer: {
          name: customer.fullName,
          gstin: input.buyerGstin !== undefined ? input.buyerGstin : (previous?.buyer.gstin ?? customer.gstin),
          address: input.buyerAddress !== undefined ? input.buyerAddress : (previous ? previous.buyer.address : customer.billingAddress),
          state: customer.state,
        },
        placeOfSupply: input.placeOfSupply !== undefined ? input.placeOfSupply : (previous?.placeOfSupply?.code ?? invoice.placeOfSupply),
        lines,
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // The editor sends every field back, so what matters is whether any figure actually differs.
      const closed = await closedThroughFor(tx, [toDateOnly(invoice.issueDate), input.issueDate]);
      if (closed && changesFigures(invoice, input)) throw booksClosedError(closed, "this invoice's date, lines, total and tax details can't change. Issue a credit note for what changed");
      await tx.invoice.update({
        where: { id },
        data: {
          // On a closed invoice only the wording and the due date are written, so nothing in the books is rebuilt.
          ...(closed
            ? {}
            : {
                ...(gst ? { gst: gst as unknown as Prisma.InputJsonValue, placeOfSupply: gst.placeOfSupply?.code ?? null } : {}),
                ...(input.lines !== undefined ? { lines: lines as unknown as Prisma.InputJsonValue } : {}),
                adjustment,
                total,
                ...(input.issueDate ? { issueDate: fromDateOnly(input.issueDate) ?? undefined } : {}),
              }),
          ...(input.subject !== undefined ? { subject: input.subject } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.terms !== undefined ? { terms: input.terms } : {}),
          ...(input.dueDate !== undefined ? { dueDate: fromDateOnly(input.dueDate) ?? null } : {}),
        },
      });
      // A booking created only to carry this invoice follows it.
      if (!closed && invoice.ownsBooking && changesMoney) {
        const previous = await tx.bookingItem.findMany({ where: { bookingId: invoice.bookingId }, select: { description: true, costPrice: true, meta: true, supplierId: true, confirmationNo: true } });
        const items = this.bookingItems(lines, await this.quotedCosts(tx, invoice.itineraryId, invoice.customerId), previous);
        await tx.bookingItem.deleteMany({ where: { bookingId: invoice.bookingId } });
        const totalCost = items.reduce((sum, i) => sum + (i.costPrice ?? 0) * (i.quantity ?? 1), 0);
        await tx.booking.update({ where: { id: invoice.bookingId }, data: { totalSell: total, totalCost, discount: Math.max(0, -adjustment), items: { create: items } } });
      }
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.updated", entityType: "Invoice", entityId: id, before: { total: invoice.total }, after: { total: closed ? invoice.total : total } }, tx);
    });
    return this.detail(id);
  }

  /** What the invoice editor starts from: the lines of a quotation, or the items of a booking, with the customer they belong to. */
  async prefill(actor: RequestUser, source: { bookingId?: string; quotationId?: string }): Promise<InvoicePrefill> {
    const ability = this.abilities.forUser(actor);
    if (source.quotationId) {
      const it = await this.prisma.itinerary.findUnique({ where: { id: source.quotationId }, include: { customer: { select: { id: true, refNo: true, fullName: true } } } });
      if (!it) throw AppError.notFound("Quotation");
      if (!ability.can("read", subject("Itinerary", it))) throw AppError.forbidden();
      if (!it.customer) throw AppError.conflict("This quotation has no customer yet. Choose one on the quotation first.");
      return {
        bookingId: it.convertedBookingId,
        itineraryId: it.id,
        customer: it.customer,
        productType: it.productType,
        subject: it.title,
        lines: normalizeLines(it.lines),
        adjustment: it.adjustment,
        notes: it.quoteNotes,
        terms: it.terms,
      };
    }
    if (source.bookingId) {
      const booking = await this.prisma.booking.findUnique({ where: { id: source.bookingId }, include: { items: { orderBy: ITEM_ORDER }, customer: { select: { id: true, refNo: true, fullName: true } } } });
      if (!booking) throw AppError.notFound("Booking");
      if (!ability.can("read", subject("Booking", booking))) throw AppError.forbidden();
      const itinerary = await this.prisma.itinerary.findFirst({ where: { convertedBookingId: booking.id } });
      return {
        bookingId: booking.id,
        itineraryId: itinerary?.id ?? null,
        customer: booking.customer,
        productType: booking.productType,
        subject: itinerary?.title ?? booking.destination,
        // The quotation's own lines when the booking came from one — they carry the details; otherwise the booking's items.
        lines: itinerary
          ? normalizeLines(itinerary.lines)
          : booking.items.map((item) => ({ kind: "OTHER" as const, description: item.description, detail: null, quantity: item.quantity, unitPrice: item.sellPrice, currency: "INR", foreignAmount: null, fxRate: null, discount: 0, taxPercent: 0 })),
        adjustment: itinerary ? itinerary.adjustment : -booking.discount,
        notes: null,
        terms: itinerary?.terms ?? null,
      };
    }
    throw AppError.conflict("Say which booking or quotation to start from");
  }

  /** What the editor needs to default and preview the GST of an invoice for this customer: who the seller is, and what we hold on the buyer. */
  async gstContext(actor: RequestUser, customerId: string): Promise<InvoiceGstContext> {
    const customer = await this.prisma.customer.findFirst({ where: { id: customerId, deletedAt: null } });
    if (!customer) throw AppError.notFound("Customer");
    if (!this.abilities.forUser(actor).can("read", subject("Customer", customer))) throw AppError.forbidden();
    const profile = await this.company.get();
    const sellerGstin = isValidGstin(profile.gstin) ? normalizeGstin(profile.gstin) : null;
    return { sellerName: profile.legalName || profile.name, sellerGstin, sellerStateCode: stateCodeFromGstin(sellerGstin), buyerGstin: customer.gstin, buyerAddress: customer.billingAddress, buyerState: customer.state };
  }

  /** Supplier cost by line id from the quotation an invoice is raised from. Invoice lines themselves never carry cost. */
  private async quotedCosts(tx: Prisma.TransactionClient, itineraryId: string | null | undefined, customerId: string) {
    const quotation = itineraryId ? await tx.itinerary.findUnique({ where: { id: itineraryId }, select: { customerId: true, lines: true } }) : null;
    if (!quotation || quotation.customerId !== customerId) return new Map<string, number>();
    return new Map(((quotation.lines as unknown as QuoteLine[]) ?? []).flatMap((l) => (l.id && l.unitCost != null ? [[l.id, l.unitCost] as const] : [])));
  }

  /**
   * Booking items for a set of invoice lines: the line's total spread over its quantity, with no inventory held. A cost
   * already entered on an item of the same name (`previous`) wins over the quotation's, as it is the later figure.
   */
  private bookingItems(
    lines: ItineraryLine[],
    costs: Map<string, number>,
    previous: { description: string; costPrice: number; meta?: unknown; supplierId?: string | null; confirmationNo?: string | null }[] = [],
  ): Prisma.BookingItemUncheckedCreateWithoutBookingInput[] {
    // What staff entered on an item (its cost, supplier and confirmation) follows the line with the same wording.
    const hasCost = (p: (typeof previous)[number]) => p.costPrice > 0 || Boolean((p.meta as { noSupplierCost?: boolean } | null)?.noSupplierCost);
    const left = previous.filter((p) => hasCost(p) || p.supplierId || p.confirmationNo);
    const entered = (description: string) => {
      const at = left.findIndex((p) => p.description === description);
      return at < 0 ? undefined : left.splice(at, 1)[0]!;
    };
    return lines.map((l) => {
      const before = entered(l.description);
      const known = (before && hasCost(before) ? before.costPrice : undefined) ?? (l.id ? costs.get(l.id) : undefined);
      return {
        type: ITEM_TYPE[l.kind ?? "OTHER"],
        description: l.description,
        quantity: l.quantity,
        sellPrice: Math.round(lineTotal(l) / Math.max(1, l.quantity)),
        costPrice: known ?? 0,
        ...(known === 0 ? { meta: { noSupplierCost: true } } : {}),
        ...(before?.supplierId ? { supplierId: before.supplierId } : {}),
        ...(before?.confirmationNo ? { confirmationNo: before.confirmationNo } : {}),
        held: false,
      };
    });
  }

  /** Cancels an invoice that has no money against it, so a corrected one can be raised. */
  async cancel(actor: RequestUser, id: string): Promise<InvoiceDetail> {
    const invoice = await this.findAccessible(actor, id, "update");
    if (invoice.status === "CANCELLED") return this.detail(id);
    if ((await this.prisma.creditNote.count({ where: { invoiceId: id, status: "ISSUED" } })) > 0) throw AppError.conflict("This invoice has credit notes against it, so it can't be cancelled. Cancel the credit notes first, or credit the rest of it.");
    const verified = await this.prisma.payment.count({ where: { invoiceId: id, status: "VERIFIED" } });
    if (verified > 0) throw AppError.conflict("Payments have been recorded against this invoice, so it can't be cancelled");
    await this.prisma.$transaction(async (tx) => {
      await assertBooksOpen(tx, [toDateOnly(invoice.issueDate)], "this invoice can't be cancelled. Issue a credit note instead");
      await tx.invoice.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.cancelled", entityType: "Invoice", entityId: id }, tx);
    });
    return this.detail(id);
  }

  /**
   * Emails the customer the invoice: a summary, a pay-online button when online payment is available, bank / UPI details, and a link to
   * the PDF. Sending marks the invoice as sent, which is what starts its automatic payment reminders.
   */
  async send(actor: RequestUser, id: string): Promise<{ sent: boolean; reason?: string; payLink?: boolean }> {
    await this.findAccessible(actor, id, "update");
    const invoice = await this.detail(id);
    if (invoice.state === "CANCELLED") throw AppError.conflict("This invoice has been cancelled");

    const result = await this.reminders.sendInvoiceEmail({
      id: invoice.id,
      refNo: invoice.refNo,
      bookingId: invoice.booking.id,
      bookingRef: invoice.booking.refNo,
      customerName: invoice.customer.fullName,
      customerEmail: invoice.customerEmail,
      total: invoice.total,
      paid: invoice.paid,
      balance: invoice.balance,
      dueDate: invoice.dueDate,
      notes: invoice.notes,
      lines: invoice.lines,
    });
    if (!result.sent) return result;
    await this.prisma.invoice.update({ where: { id }, data: { sentAt: new Date() } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.sent", entityType: "Invoice", entityId: id });
    return result;
  }
  async findAccessible(actor: RequestUser, id: string, action: "read" | "update") {
    const invoice = await this.prisma.invoice.findUnique({ where: { id } });
    if (!invoice) throw AppError.notFound("Invoice");
    if (!this.abilities.forUser(actor).can(action, subject("Invoice", invoice))) throw AppError.forbidden();
    return invoice;
  }

  async detail(id: string): Promise<InvoiceDetail> {
    return toDetail(await this.prisma.invoice.findUniqueOrThrow({ where: { id }, include }));
  }
}
