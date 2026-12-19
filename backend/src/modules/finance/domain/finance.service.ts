import { HttpStatus, Injectable } from "@nestjs/common";
import {
  ERROR_CODES,
  FINANCE_BOOKING_CATEGORIES,
  FINANCE_CATEGORY_DIRECTION,
  FINANCE_CATEGORY_LABELS,
  MAX_RECEIPT_BYTES,
  PAYMENT_METHODS,
  type FinanceBookingRow,
  type FinanceBookingsPage,
  type FinanceBookingsQuery,
  type FinanceEntryData,
  type FinanceOverview,
  type FinanceRange,
  type LedgerKind,
  type LedgerPage,
  type LedgerQuery,
  type LedgerRow,
  type LedgerTotals,
  type MethodTotals,
  supplierNameKey,
  type PaymentMethod,
} from "@mashkoor/shared";
import { Prisma, type BookingStatus } from "@prisma/client";
import { fromDateOnly, toDateOnly } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { assertBooksOpen } from "../../../core/books/period-lock";
import { AppError } from "../../../core/http/app-error";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { likeContains, sqlAnd, toNumber } from "../../../core/prisma/raw-sql";
import { StorageService } from "../../../core/storage/storage.service";
import { safeFileName, sniff } from "../../trip-experience/domain/booking-documents.service";
import { bookingMoneySql, ledgerSql, sqlStatusIn, type BookingMoney } from "./money-sql";

const IST_MS = 5.5 * 3600 * 1000;
const istDate = (d: Date) => new Date(d.getTime() + IST_MS).toISOString().slice(0, 10);
const today = () => istDate(new Date());
const monthStart = () => `${today().slice(0, 8)}01`;

/** Bookings whose money is still moving: owed by the customer, and to suppliers. */
const LIVE_BOOKINGS: BookingStatus[] = ["PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED", "COMPLETED"];
const RECEIPTS = "receipts";

const invalid = (message: string) => new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_FAILED, message);

const totalsOf = (rows: { direction: "IN" | "OUT"; amount: number; count: number }[]): LedgerTotals => {
  let inn = 0;
  let out = 0;
  let count = 0;
  for (const r of rows) {
    if (r.direction === "IN") inn += r.amount;
    else out += r.amount;
    count += r.count;
  }
  return { in: inn, out, net: inn - out, count };
};

const manualInclude = {
  booking: { select: { id: true, refNo: true } },
  reversal: { select: { id: true } },
  reversalOf: { select: { entryNo: true } },
} satisfies Prisma.FinanceEntryInclude;
const paymentInclude = { booking: { select: { id: true, refNo: true, customer: { select: { fullName: true } } } }, invoice: { select: { id: true, refNo: true } } } satisfies Prisma.PaymentInclude;
const topupInclude = { walletAccount: { select: { partner: { select: { id: true, refNo: true, companyName: true } } } } } satisfies Prisma.WalletLedgerEntryInclude;

type ManualEntry = Prisma.FinanceEntryGetPayload<{ include: typeof manualInclude }>;
type PaymentRecord = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;
type TopupRecord = Prisma.WalletLedgerEntryGetPayload<{ include: typeof topupInclude }>;
type ForexSale = Prisma.ForexTransactionGetPayload<object>;
type ForexBuy = Prisma.ForexPurchaseGetPayload<object>;

/** Which record a row of the ledger query came from. */
type LedgerRef = { tag: "PAYMENT" | "WALLET" | "MANUAL" | "FOREX" | "FOREXBUY"; id: string };
type Movement = { date: string; direction: "IN" | "OUT"; method: PaymentMethod; kind: LedgerKind; amount: number; count: number };

/**
 * Accounts. One ledger of every rupee that moved, built from three places that already hold the facts — verified customer
 * payments and refunds, partner wallet top-ups, and the finance entries staff record for what we pay out — so nothing is
 * typed twice and the figures can never disagree with the booking and invoice screens. Totals and pages are worked out
 * by the database (see `money-sql.ts`), so they stay complete however many records there are.
 */
@Injectable()
export class FinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
  ) {}

  // ─── The ledger ───────────────────────────────────────────────────────────

  /** One page, newest first, with totals over everything that matches. */
  async ledger(query: LedgerQuery): Promise<LedgerPage> {
    const needle = query.q ? likeContains(query.q) : null;
    const searched = ["party", "entry_no", "reference", "booking_ref", "invoice_ref", "description", "notes"];
    const where = sqlAnd([
      query.direction && Prisma.sql`l.direction = ${query.direction}`,
      query.method && Prisma.sql`l.method = ${query.method}`,
      query.kind && Prisma.sql`l.kind = ${query.kind}`,
      query.bookingId && Prisma.sql`l.booking_id = ${query.bookingId}::uuid`,
      needle &&
        Prisma.sql`(${Prisma.join(
          searched.map((column) => Prisma.sql`l.${Prisma.raw(column)} ILIKE ${needle}`),
          " OR ",
        )})`,
    ]);
    const matching = Prisma.sql`FROM (${ledgerSql(query, { text: Boolean(needle) })}) l WHERE ${where}`;

    // One snapshot, so the totals describe the same records as the page.
    const [sums, refs] = await this.prisma.$transaction(
      [
        this.prisma.$queryRaw<{ direction: "IN" | "OUT"; amount: bigint; count: bigint }[]>(Prisma.sql`SELECT l.direction, SUM(l.amount) AS amount, COUNT(*) AS count ${matching} GROUP BY l.direction`),
        this.prisma.$queryRaw<LedgerRef[]>(Prisma.sql`SELECT l.tag, l.id ${matching} ORDER BY l.day DESC, l.at DESC, l.tag, l.id LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    const totals = totalsOf(sums.map((s) => ({ direction: s.direction, amount: toNumber(s.amount), count: toNumber(s.count) })));
    return { rows: await this.rowsFor(refs), totals, meta: { page: query.page, pageSize: query.pageSize, total: totals.count } };
  }

  /** Loads the full details of the rows a ledger query picked, in the order it picked them. */
  private async rowsFor(refs: LedgerRef[]): Promise<LedgerRow[]> {
    const pick = <T>(tag: LedgerRef["tag"], load: (ids: string[]) => Promise<T[]>) => {
      const ids = refs.filter((r) => r.tag === tag).map((r) => r.id);
      return ids.length ? load(ids) : Promise.resolve([] as T[]);
    };
    const [payments, topups, manual, forexTxns, forexBuys] = await Promise.all([
      pick("PAYMENT", (ids) => this.prisma.payment.findMany({ where: { id: { in: ids } }, include: paymentInclude })),
      pick("WALLET", (ids) => this.prisma.walletLedgerEntry.findMany({ where: { id: { in: ids } }, include: topupInclude })),
      pick("MANUAL", (ids) => this.prisma.financeEntry.findMany({ where: { id: { in: ids } }, include: manualInclude })),
      pick("FOREX", (ids) => this.prisma.forexTransaction.findMany({ where: { id: { in: ids } } })),
      pick("FOREXBUY", (ids) => this.prisma.forexPurchase.findMany({ where: { id: { in: ids } } })),
    ]);

    const people = await this.userNames([
      ...payments.map((p) => p.verifiedById ?? p.recordedById),
      ...topups.map((t) => t.createdById),
      ...manual.map((m) => m.recordedById),
      ...forexTxns.map((t) => t.createdById),
      ...forexBuys.map((b) => b.createdById),
    ]);

    const found = new Map<string, LedgerRow>([
      ...payments.map((p) => [`PAYMENT:${p.id}`, this.paymentRow(p, people)] as const),
      ...topups.map((t) => [`WALLET:${t.id}`, this.topupRow(t, people)] as const),
      ...manual.map((m) => [`MANUAL:${m.id}`, this.manualRow(m, people)] as const),
      ...forexTxns.map((t) => [`FOREX:${t.id}`, this.forexSaleRow(t, people)] as const),
      ...forexBuys.map((b) => [`FOREXBUY:${b.id}`, this.forexBuyRow(b, people)] as const),
    ]);
    return refs.map((r) => found.get(`${r.tag}:${r.id}`)).filter((row): row is LedgerRow => Boolean(row));
  }

  private paymentRow(p: PaymentRecord, people: Map<string, string>): LedgerRow {
    const refund = p.direction === "REFUND";
    const at = p.verifiedAt ?? p.createdAt;
    return {
      key: `PAYMENT:${p.id}`,
      source: "PAYMENT",
      sourceId: p.id,
      entryNo: p.receiptNo,
      date: istDate(at),
      at: at.toISOString(),
      direction: refund ? "OUT" : "IN",
      amount: p.amount,
      method: p.method,
      kind: refund ? "CUSTOMER_REFUND" : "CUSTOMER_PAYMENT",
      party: p.booking.customer.fullName,
      description: `${refund ? "Refund" : "Payment"} for ${p.booking.refNo}${p.invoice ? ` (${p.invoice.refNo})` : ""}`,
      reference: p.reference ?? p.gatewayRef,
      booking: { id: p.booking.id, refNo: p.booking.refNo },
      invoice: p.invoice,
      partner: null,
      recordedBy: people.get(p.verifiedById ?? p.recordedById ?? "") ?? (p.method === "GATEWAY" ? "Payment gateway" : null),
      hasReceipt: false,
      reversed: false,
      reversalOf: null,
      notes: p.notes,
    };
  }

  private topupRow(t: TopupRecord, people: Map<string, string>): LedgerRow {
    const partner = t.walletAccount.partner;
    return {
      key: `WALLET:${t.id}`,
      source: "WALLET",
      sourceId: t.id,
      entryNo: null,
      date: istDate(t.createdAt),
      at: t.createdAt.toISOString(),
      direction: "IN",
      amount: t.amount,
      method: null,
      kind: "WALLET_TOPUP",
      party: partner.companyName,
      description: `Wallet top-up for ${partner.companyName}`,
      reference: null,
      booking: null,
      invoice: null,
      partner: { id: partner.id, refNo: partner.refNo },
      recordedBy: people.get(t.createdById ?? "") ?? null,
      hasReceipt: false,
      reversed: false,
      reversalOf: null,
      notes: t.note,
    };
  }

  private manualRow(m: ManualEntry, people: Map<string, string>): LedgerRow {
    return {
      key: `MANUAL:${m.id}`,
      source: "MANUAL",
      sourceId: m.id,
      entryNo: m.entryNo,
      date: toDateOnly(m.entryDate)!,
      at: m.createdAt.toISOString(),
      direction: m.direction,
      amount: m.amount,
      method: m.method,
      kind: m.category,
      party: m.party,
      description: m.reversalOf ? `${FINANCE_CATEGORY_LABELS[m.category]} — cancels ${m.reversalOf.entryNo}` : FINANCE_CATEGORY_LABELS[m.category],
      reference: m.reference,
      booking: m.booking,
      invoice: null,
      partner: null,
      recordedBy: people.get(m.recordedById ?? "") ?? null,
      hasReceipt: Boolean(m.receiptKey),
      reversed: Boolean(m.reversal),
      reversalOf: m.reversalOf?.entryNo ?? null,
      notes: m.notes,
    };
  }

  private forexSaleRow(t: ForexSale, people: Map<string, string>): LedgerRow {
    const selling = t.type === "SELL";
    return {
      key: `FOREX:${t.id}`,
      source: "FOREX",
      sourceId: t.id,
      entryNo: t.refNo,
      date: istDate(t.createdAt),
      at: t.createdAt.toISOString(),
      direction: selling ? "IN" : "OUT",
      amount: t.inrAmount,
      method: t.paymentMethod,
      kind: selling ? "FOREX_SALE" : "FOREX_BUYBACK",
      party: t.customerName,
      description: `${selling ? "Sold" : "Bought"} ${t.foreignAmount.toLocaleString("en-IN")} ${t.currency} at ₹${t.rate}`,
      reference: t.reference,
      booking: null,
      invoice: null,
      partner: null,
      recordedBy: people.get(t.createdById ?? "") ?? null,
      hasReceipt: false,
      reversed: false,
      reversalOf: null,
      notes: t.notes,
    };
  }

  private forexBuyRow(b: ForexBuy, people: Map<string, string>): LedgerRow {
    return {
      key: `FOREX:P${b.id}`,
      source: "FOREX",
      sourceId: b.id,
      entryNo: null,
      date: toDateOnly(b.purchaseDate)!,
      at: b.createdAt.toISOString(),
      direction: "OUT",
      amount: b.inrAmount,
      method: b.paymentMethod,
      kind: "FOREX_PURCHASE",
      party: b.supplier,
      description: `Bought ${b.foreignAmount.toLocaleString("en-IN")} ${b.currency} at ₹${b.rate}`,
      reference: b.reference,
      booking: null,
      invoice: null,
      partner: null,
      recordedBy: people.get(b.createdById ?? "") ?? null,
      hasReceipt: false,
      reversed: false,
      reversalOf: null,
      notes: b.notes,
    };
  }

  private async userNames(ids: (string | null | undefined)[]) {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (unique.length === 0) return new Map<string, string>();
    const users = await this.prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
    return new Map(users.map((u) => [u.id, u.name]));
  }

  // ─── Overview ─────────────────────────────────────────────────────────────

  /** Movements of a period summed by day, direction, method and kind: small enough to shape here, however much money moved. */
  private async movements(range: FinanceRange): Promise<Movement[]> {
    const groups = await this.prisma.$queryRaw<{ day: Date; direction: "IN" | "OUT"; method: PaymentMethod | null; kind: LedgerKind; amount: bigint; count: bigint }[]>(
      Prisma.sql`SELECT l.day, l.direction, l.method, l.kind, SUM(l.amount) AS amount, COUNT(*) AS count FROM (${ledgerSql(range)}) l GROUP BY l.day, l.direction, l.method, l.kind`,
    );
    return groups.map((g) => ({ date: toDateOnly(g.day)!, direction: g.direction, method: g.method ?? "OTHER", kind: g.kind, amount: toNumber(g.amount), count: toNumber(g.count) }));
  }

  async overview(range: FinanceRange): Promise<FinanceOverview> {
    const from = range.from ?? monthStart();
    const to = range.to ?? today();
    if (to < from) throw invalid("The end date must be on or after the start date");

    // Balances run from the first entry up to the end of the period.
    const [period, sinceStart, pending, owed] = await Promise.all([this.movements({ from, to }), this.movements({ to }), this.pendingPayments(), this.outstanding()]);

    const byKind = (direction: "IN" | "OUT") => {
      const map = new Map<LedgerKind, number>();
      for (const r of period) if (r.direction === direction) map.set(r.kind, (map.get(r.kind) ?? 0) + r.amount);
      return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([kind, amount]) => ({ kind, amount }));
    };
    const daily = new Map<string, { in: number; out: number }>();
    for (const r of period) {
      const d = daily.get(r.date) ?? { in: 0, out: 0 };
      d[r.direction === "IN" ? "in" : "out"] += r.amount;
      daily.set(r.date, d);
    }

    return {
      period: { from, to },
      totals: totalsOf(period),
      byMethod: this.methodTotals(period),
      balances: this.methodTotals(sinceStart),
      inByKind: byKind("IN"),
      outByKind: byKind("OUT"),
      daily: [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v })),
      awaitingVerification: pending,
      ...owed,
    };
  }

  /** What each method took in and paid out. Wallet top-ups, whose method isn't recorded, count under "other". */
  private methodTotals(items: Movement[]): MethodTotals[] {
    return PAYMENT_METHODS.map((method) => {
      const t = totalsOf(items.filter((i) => i.method === method));
      return { method, in: t.in, out: t.out, net: t.net };
    }).filter((m) => m.in !== 0 || m.out !== 0);
  }

  private async pendingPayments() {
    const pending = await this.prisma.payment.aggregate({ where: { status: "PENDING", direction: "COLLECTION" }, _sum: { amount: true }, _count: true });
    return { count: pending._count, amount: pending._sum.amount ?? 0 };
  }

  /** What customers owe us and what we still owe suppliers, across every live booking. */
  private async outstanding(): Promise<Pick<FinanceOverview, "receivables" | "payables">> {
    const [row] = await this.prisma.$queryRaw<{ receivable: bigint; owing: bigint; due: bigint; unpaid: bigint }[]>(Prisma.sql`
      SELECT COALESCE(SUM(GREATEST(0, m.sell - m.collected)), 0) AS receivable, COUNT(*) FILTER (WHERE m.sell > m.collected) AS owing,
        COALESCE(SUM(GREATEST(0, m.cost - m.supplier_paid)), 0) AS due, COUNT(*) FILTER (WHERE m.cost > m.supplier_paid) AS unpaid
      FROM (${bookingMoneySql(sqlStatusIn(LIVE_BOOKINGS), { supplier: true, customer: false })}) m`);
    return {
      receivables: { amount: toNumber(row?.receivable), bookings: toNumber(row?.owing) },
      payables: { amount: toNumber(row?.due), bookings: toNumber(row?.unpaid) },
    };
  }

  // ─── Bookings: collected vs paid out ──────────────────────────────────────

  async bookings(query: FinanceBookingsQuery): Promise<FinanceBookingsPage> {
    const needle = query.q ? likeContains(query.q) : null;
    const where = sqlAnd([sqlStatusIn(LIVE_BOOKINGS), needle && Prisma.sql`(b."refNo" ILIKE ${needle} OR c."fullName" ILIKE ${needle} OR c."phone" LIKE ${needle})`]);
    const show = {
      all: Prisma.sql`TRUE`,
      owing: Prisma.sql`m.sell > m.collected`,
      "supplier-due": Prisma.sql`m.cost > m.supplier_paid`,
      "missing-cost": Prisma.sql`m.missing_cost`,
    }[query.show];
    const matching = Prisma.sql`FROM (${bookingMoneySql(where, { supplier: true })}) m WHERE ${show}`;

    // The totals add up every match; the page looks up the sums for its own rows only.
    const pageOf = Prisma.sql`FROM (${bookingMoneySql(where, { supplier: true, lookup: "each" })}) m WHERE ${show}`;
    const [sums, page] = await this.prisma.$transaction(
      [
        this.prisma.$queryRaw<Record<"count" | "sell" | "collected" | "receivable" | "cost" | "commission" | "supplierPaid" | "supplierDue", bigint | null>[]>(Prisma.sql`
          SELECT COUNT(*) AS count, SUM(m.sell) AS sell, SUM(m.collected) AS collected, SUM(GREATEST(0, m.sell - m.collected)) AS receivable,
            SUM(m.cost) AS cost, SUM(m.commission) AS commission, SUM(m.supplier_paid) AS "supplierPaid", SUM(GREATEST(0, m.cost - m.supplier_paid)) AS "supplierDue" ${matching}`),
        this.prisma.$queryRaw<(BookingMoney & { supplier_paid: bigint; missing_cost: boolean })[]>(
          Prisma.sql`SELECT m.* ${pageOf} ORDER BY m."createdAt" DESC, m.id LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
        ),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    const sum = sums[0];
    const totals = {
      sell: toNumber(sum?.sell),
      collected: toNumber(sum?.collected),
      receivable: toNumber(sum?.receivable),
      cost: toNumber(sum?.cost),
      supplierPaid: toNumber(sum?.supplierPaid),
      supplierDue: toNumber(sum?.supplierDue),
    };
    return {
      rows: page.map((b): FinanceBookingRow => {
        const collected = toNumber(b.collected);
        const supplierPaid = toNumber(b.supplier_paid);
        return {
          id: b.id,
          refNo: b.refNo,
          customer: { id: b.customer_id, fullName: b.customer_name },
          status: b.status,
          travelFrom: toDateOnly(b.travelFrom),
          sell: b.sell,
          collected,
          receivable: Math.max(0, b.sell - collected),
          cost: b.cost,
          supplierPaid,
          supplierDue: Math.max(0, b.cost - supplierPaid),
          cashMargin: collected - supplierPaid,
          expectedMargin: b.sell - b.cost - b.commission,
          missingCost: b.missing_cost,
        };
      }),
      totals: { ...totals, cashMargin: totals.collected - totals.supplierPaid, expectedMargin: totals.sell - totals.cost - toNumber(sum?.commission) },
      meta: { page: query.page, pageSize: query.pageSize, total: toNumber(sum?.count) },
    };
  }

  // ─── Recording ────────────────────────────────────────────────────────────

  async create(actor: RequestUser, input: FinanceEntryData): Promise<LedgerRow> {
    if (input.bookingId && !(await this.prisma.booking.findUnique({ where: { id: input.bookingId }, select: { id: true } }))) throw AppError.notFound("Booking");

    const supplier = await this.supplierFor(input);

    const created = await this.prisma.$transaction(async (tx) => {
      await assertBooksOpen(tx, [input.entryDate], "nothing can be dated then. Use a later date");
      const entryNo = await this.sequences.next("finance", tx);
      const entry = await tx.financeEntry.create({
        data: {
          entryNo,
          direction: FINANCE_CATEGORY_DIRECTION[input.category],
          category: input.category,
          amount: input.amount,
          entryDate: fromDateOnly(input.entryDate)!,
          method: input.method,
          party: input.party ?? supplier?.name ?? null,
          supplierId: supplier?.id ?? null,
          bookingId: input.bookingId,
          reference: input.reference,
          notes: input.notes,
          recordedById: actor.id,
        },
        include: manualInclude,
      });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "finance.entry_recorded", entityType: "FinanceEntry", entityId: entry.id, after: { entryNo, category: input.category, amount: input.amount, method: input.method, party: entry.party, supplierId: entry.supplierId } }, tx);
      return entry;
    });
    return this.manualRow(created, await this.userNames([actor.id]));
  }

  /** The supplier record an entry belongs to: the one chosen, or the one whose name was typed exactly. */
  private async supplierFor(input: FinanceEntryData) {
    if (input.supplierId) {
      const chosen = await this.prisma.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true, name: true, archivedAt: true } });
      if (!chosen) throw AppError.notFound("Supplier");
      if (chosen.archivedAt) throw invalid("This supplier is archived");
      return chosen;
    }
    if (!input.party || !FINANCE_BOOKING_CATEGORIES.includes(input.category)) return null;
    return this.prisma.supplier.findFirst({ where: { nameKey: supplierNameKey(input.party), archivedAt: null }, select: { id: true, name: true } });
  }

  /** Cancels an entry by adding the opposite one. The original is never edited or removed, so the trail stays complete. */
  async reverse(actor: RequestUser, id: string, reason: string): Promise<LedgerRow> {
    const original = await this.prisma.financeEntry.findUnique({ where: { id }, include: manualInclude });
    if (!original) throw AppError.notFound("Entry");
    if (original.reversalOf) throw AppError.conflict("This entry is itself a cancellation and can't be cancelled again");
    if (original.reversal) throw AppError.conflict("This entry has already been cancelled");

    const entryNo = await this.sequences.next("finance");
    try {
      const created = await this.prisma.financeEntry.create({
        data: {
          entryNo,
          direction: original.direction === "IN" ? "OUT" : "IN",
          category: original.category,
          amount: original.amount,
          entryDate: fromDateOnly(today())!,
          method: original.method,
          party: original.party,
          supplierId: original.supplierId,
          bookingId: original.bookingId,
          reference: original.reference,
          notes: reason,
          reversalOfId: original.id,
          recordedById: actor.id,
        },
        include: manualInclude,
      });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "finance.entry_reversed", entityType: "FinanceEntry", entityId: original.id, after: { entryNo, reverses: original.entryNo, reason } });
      return this.manualRow(created, await this.userNames([actor.id]));
    } catch (error) {
      // The unique link from the cancellation back to the original: two people cancelling at once can't both succeed.
      if ((error as { code?: string }).code === "P2002") throw AppError.conflict("This entry has already been cancelled");
      throw error;
    }
  }

  /** Suppliers and payees used before, newest first — feeds the name suggestions on the form. */
  async parties(): Promise<string[]> {
    const rows = await this.prisma.financeEntry.findMany({ where: { party: { not: null } }, distinct: ["party"], orderBy: { createdAt: "desc" }, select: { party: true }, take: 200 });
    return rows.map((r) => r.party!).filter(Boolean);
  }

  // ─── Receipts ─────────────────────────────────────────────────────────────

  async attachReceipt(actor: RequestUser, id: string, fileName: string, body: Buffer) {
    const entry = await this.prisma.financeEntry.findUnique({ where: { id }, select: { id: true, receiptKey: true, reversalOfId: true } });
    if (!entry) throw AppError.notFound("Entry");
    if (body.length === 0) throw invalid("The file is empty");
    if (body.length > MAX_RECEIPT_BYTES) throw invalid(`Files can be up to ${MAX_RECEIPT_BYTES / 1024 / 1024} MB`);
    const type = sniff(body);
    if (!type) throw invalid("Upload a PDF, JPEG, PNG or WebP file");

    const stored = await this.storage.save(RECEIPTS, body);
    try {
      await this.prisma.financeEntry.update({ where: { id }, data: { receiptKey: stored.key, receiptSha: stored.sha256, receiptName: safeFileName(fileName), receiptMime: type } });
    } catch (error) {
      await this.storage.remove(stored.key).catch(() => undefined);
      throw error;
    }
    if (entry.receiptKey) await this.storage.remove(entry.receiptKey).catch(() => undefined);
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "finance.receipt_attached", entityType: "FinanceEntry", entityId: id });
    return { ok: true };
  }

  async downloadReceipt(id: string) {
    const entry = await this.prisma.financeEntry.findUnique({ where: { id }, select: { receiptKey: true, receiptSha: true, receiptName: true, receiptMime: true } });
    if (!entry?.receiptKey) throw AppError.notFound("Receipt");
    const data = await this.storage.read(entry.receiptKey, entry.receiptSha ?? undefined);
    return { fileName: entry.receiptName ?? "receipt", mimeType: entry.receiptMime ?? "application/octet-stream", data };
  }
}
