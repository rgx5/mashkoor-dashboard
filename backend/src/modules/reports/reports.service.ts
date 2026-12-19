import { addDaysYmd, daysOverdue, istYmd } from "@mashkoor/shared";
import { HttpStatus, Injectable } from "@nestjs/common";
import { accessibleBy } from "@casl/prisma";
import {
  BOOKING_STATUS_LABELS,
  ERROR_CODES,
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  PRODUCT_TYPE_LABELS,
  REPORT_INFO,
  TRIP_TYPE_LABELS,
  type BookingStatus,
  type LeadSource,
  type LeadStage,
  type ProductType,
  type ReportName,
  type ReportQuery,
  type ReportResult,
  type TripType,
} from "@mashkoor/shared";
import { Prisma } from "@prisma/client";
import { toDateOnly } from "../../common/serialize";
import { loadUserRefs } from "../../common/user-refs";
import type { RequestUser } from "../../core/auth/request-user";
import { AppError } from "../../core/http/app-error";
import { PrismaService } from "../../core/prisma/prisma.service";
import { BOOKING_SCOPE, INVOICE_SCOPE, scopeSql, sqlAnd, sqlDate, sqlIstDay, sqlMoment, toNumber } from "../../core/prisma/raw-sql";
import { AbilityFactory } from "../../core/rbac/ability.factory";
import { bookingMoneySql, sqlStatusIn, type BookingMoney } from "../finance/domain/money-sql";
import { invoiceMoneySql, type InvoiceMoney } from "../invoices/domain/invoice-sql";

const IST = "+05:30";
const today = () => istYmd();
const monthStart = () => `${today().slice(0, 8)}01`;

interface Range {
  from: string;
  to: string;
  gte: Date;
  lte: Date;
}

interface Page {
  page: number;
  pageSize: number;
}

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const limit = ({ page, pageSize }: Page) => Prisma.sql`LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
const meta = ({ page, pageSize }: Page, total: number) => ({ page, pageSize, total });
/** For reports that are a short summary table: everything is returned at once. */
const whole = <T>(rows: T[]) => ({ rows, meta: { page: 1, pageSize: Math.max(1, rows.length), total: rows.length } });

const NOT_SOLD = Prisma.sql`b."status"::text NOT IN ('CANCELLED', 'FAILED', 'INQUIRY')`;

/**
 * M14 · Reports. Every report returns the same table shape, so one screen renders (and exports) all of them. Totals,
 * charts and pages are worked out by the database over every matching record.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
  ) {}

  run(actor: RequestUser, name: ReportName, query: ReportQuery): Promise<ReportResult> {
    const from = query.from ?? monthStart();
    const to = query.to ?? today();
    if (to < from) throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, ERROR_CODES.VALIDATION_FAILED, "The end date must be on or after the start date");
    const range: Range = { from, to, gte: new Date(`${from}T00:00:00.000${IST}`), lte: new Date(`${to}T23:59:59.999${IST}`) };
    const page: Page = { page: query.page, pageSize: query.pageSize };

    switch (name) {
      case "sales":
        return this.sales(actor, range, page);
      case "ageing":
        return this.ageing(actor, page);
      case "overdue-invoices":
        return this.overdueInvoices(actor, page);
      case "daybook":
        return this.daybook(actor, range, page);
      case "lead-sources":
        return this.leadSources(actor, range);
      case "staff-performance":
        return this.staffPerformance(actor, range);
      case "leads-funnel":
        return this.leadsFunnel(actor, range);
      case "partner-activity":
        return this.partnerActivity(actor, range);
      case "upcoming-travel":
        return this.upcomingTravel(actor, page);
    }
  }

  /** Totals and the page of rows are read from one snapshot, so they describe the same records. */
  private snapshot<T extends Prisma.PrismaPromise<unknown>[]>(...queries: [...T]) {
    return this.prisma.$transaction(queries, { isolationLevel: "RepeatableRead" });
  }

  // ─── Sales register ───────────────────────────────────────────────────────

  private async sales(actor: RequestUser, range: Range, page: Page): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("collect", "Booking")) throw AppError.forbidden();
    // Cost and margin are manager-only, exactly as on the booking screens.
    const showCost = ability.can("manage", "Booking");

    const where = sqlAnd([scopeSql(accessibleBy(ability).Booking, "b", BOOKING_SCOPE), Prisma.sql`b."createdAt" >= ${sqlMoment(range.gte)}`, Prisma.sql`b."createdAt" <= ${sqlMoment(range.lte)}`, NOT_SOLD]);
    const sold = Prisma.sql`FROM (${bookingMoneySql(where, { customer: false })}) v`;
    const [sums, days, found] = await this.snapshot(
      this.prisma.$queryRaw<Record<"count" | "sell" | "cost" | "commission" | "collected" | "due", bigint | null>[]>(
        Prisma.sql`SELECT COUNT(*) AS count, SUM(v.sell) AS sell, SUM(v.cost) AS cost, SUM(v.commission) AS commission, SUM(v.collected) AS collected, SUM(GREATEST(0, v.sell - v.collected)) AS due ${sold}`,
      ),
      this.prisma.$queryRaw<{ day: Date; value: bigint }[]>(Prisma.sql`SELECT ${sqlIstDay(Prisma.sql`v."createdAt"`)} AS day, SUM(v.sell) AS value ${sold} GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<BookingMoney[]>(Prisma.sql`SELECT v.* FROM (${bookingMoneySql(where, { lookup: "each" })}) v ORDER BY v."createdAt" DESC, v.id ${limit(page)}`),
    );
    const owners = await loadUserRefs(this.prisma, found.map((b) => b.ownerId));
    const sum = sums[0];
    const count = toNumber(sum?.count);

    const rows = found.map((b) => {
      const collected = toNumber(b.collected);
      const row: Record<string, string | number | null> = {
        bookingId: b.id,
        customerId: b.customer_id,
        date: istYmd(b.createdAt),
        refNo: b.refNo,
        customer: b.customer_name,
        type: PRODUCT_TYPE_LABELS[b.product_type as ProductType],
        status: BOOKING_STATUS_LABELS[b.status as BookingStatus],
        owner: (b.ownerId && owners.get(b.ownerId)?.name) || "Unassigned",
        sell: b.sell,
      };
      if (showCost) {
        row.cost = b.cost;
        row.margin = b.sell - b.cost - b.commission;
      }
      row.collected = collected;
      row.due = Math.max(0, b.sell - collected);
      return row;
    });

    return {
      name: "sales",
      title: REPORT_INFO.sales.title,
      period: { from: range.from, to: range.to },
      summary: [
        { label: "Bookings", value: count, kind: "number" },
        { label: "Sales value", value: toNumber(sum?.sell), kind: "money" },
        ...(showCost ? [{ label: "Margin", value: toNumber(sum?.sell) - toNumber(sum?.cost) - toNumber(sum?.commission), kind: "money" as const }] : []),
        { label: "Collected", value: toNumber(sum?.collected), kind: "money" },
        { label: "Outstanding", value: toNumber(sum?.due), kind: "money" },
      ],
      columns: [
        { key: "date", label: "Date", kind: "date" },
        { key: "refNo", label: "Booking", kind: "text" },
        { key: "customer", label: "Customer", kind: "text" },
        { key: "type", label: "Trip", kind: "text" },
        { key: "status", label: "Status", kind: "text" },
        { key: "owner", label: "Owner", kind: "text" },
        { key: "sell", label: "Sell price", kind: "money" },
        ...(showCost ? [{ key: "cost", label: "Cost", kind: "money" as const }, { key: "margin", label: "Margin", kind: "money" as const }] : []),
        { key: "collected", label: "Collected", kind: "money" },
        { key: "due", label: "Due", kind: "money" },
      ],
      rows,
      meta: meta(page, count),
      chart: days.map((d) => ({ key: toDateOnly(d.day)!, value: toNumber(d.value) })),
    };
  }

  // ─── Receivables ageing ───────────────────────────────────────────────────

  private async ageing(actor: RequestUser, page: Page): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("collect", "Booking")) throw AppError.forbidden();

    const buckets = ["0–30 days", "31–60 days", "61–90 days", "90+ days"] as const;
    const bucketFor = (days: number) => buckets[days <= 30 ? 0 : days <= 60 ? 1 : days <= 90 ? 2 : 3];

    const where = sqlAnd([scopeSql(accessibleBy(ability).Booking, "b", BOOKING_SCOPE), sqlStatusIn(["PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED", "COMPLETED"])]);
    const age = Prisma.sql`FLOOR(EXTRACT(EPOCH FROM (${sqlMoment(new Date())} - v."createdAt")) / 86400)::int`;
    const owing = Prisma.sql`FROM (SELECT v.*, ${age} AS age FROM (${bookingMoneySql(where)}) v WHERE v.sell > v.collected) o`;
    const [grouped, found] = await this.snapshot(
      this.prisma.$queryRaw<{ bucket: number; count: bigint; due: bigint }[]>(
        Prisma.sql`SELECT CASE WHEN o.age <= 30 THEN 0 WHEN o.age <= 60 THEN 1 WHEN o.age <= 90 THEN 2 ELSE 3 END AS bucket, COUNT(*) AS count, SUM(o.sell - o.collected) AS due ${owing} GROUP BY 1`,
      ),
      this.prisma.$queryRaw<(BookingMoney & { age: number })[]>(
        Prisma.sql`SELECT v.*, ${age} AS age FROM (${bookingMoneySql(where, { lookup: "each" })}) v WHERE v.sell > v.collected ORDER BY v."createdAt" ASC, v.id ${limit(page)}`,
      ),
    );
    const totals = buckets.map((label, i) => ({ label, value: toNumber(grouped.find((g) => g.bucket === i)?.due) }));

    return {
      name: "ageing",
      title: REPORT_INFO.ageing.title,
      period: { from: today(), to: today() },
      summary: [{ label: "Total outstanding", value: totals.reduce((sum, b) => sum + b.value, 0), kind: "money" }, ...totals.map((b) => ({ label: b.label, value: b.value, kind: "money" as const }))],
      columns: [
        { key: "refNo", label: "Booking", kind: "text" },
        { key: "customer", label: "Customer", kind: "text" },
        { key: "phone", label: "Mobile", kind: "text" },
        { key: "travelFrom", label: "Departure", kind: "date" },
        { key: "sell", label: "Sell price", kind: "money" },
        { key: "collected", label: "Collected", kind: "money" },
        { key: "due", label: "Due", kind: "money" },
        { key: "ageDays", label: "Age (days)", kind: "number" },
        { key: "bucket", label: "Bucket", kind: "text" },
      ],
      rows: found.map((b) => ({
        bookingId: b.id,
        customerId: b.customer_id,
        refNo: b.refNo,
        customer: b.customer_name,
        phone: b.customer_phone,
        travelFrom: toDateOnly(b.travelFrom),
        sell: b.sell,
        collected: toNumber(b.collected),
        due: b.sell - toNumber(b.collected),
        ageDays: b.age,
        bucket: bucketFor(b.age) as string,
      })),
      meta: meta(page, grouped.reduce((sum, g) => sum + toNumber(g.count), 0)),
      chart: totals.map((b) => ({ key: b.label, value: b.value })),
    };
  }

  // ─── Overdue invoices ─────────────────────────────────────────────────────

  /** Point in time: invoices past their due date with money owing, by how many days late (not by how old the booking is, like "ageing"). */
  private async overdueInvoices(actor: RequestUser, page: Page): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("read", "Invoice")) throw AppError.forbidden();

    const todayYmd = istYmd();
    const buckets = ["1–7 days", "8–30 days", "31–60 days", "60+ days"] as const;
    const bucketFor = (days: number) => buckets[days <= 7 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : 3];

    const where = sqlAnd([scopeSql(accessibleBy(ability).Invoice, "i", INVOICE_SCOPE), Prisma.sql`i."status" = 'ISSUED'`, Prisma.sql`i."dueDate" < ${sqlDate(todayYmd)}`]);
    const late = Prisma.sql`(${sqlDate(todayYmd)} - v."dueDate")`;
    const owing = Prisma.sql`FROM (${invoiceMoneySql(where, todayYmd)}) v WHERE v.overdue`;
    const [grouped, found] = await this.snapshot(
      this.prisma.$queryRaw<{ bucket: number; count: bigint; due: bigint }[]>(
        Prisma.sql`SELECT CASE WHEN ${late} <= 7 THEN 0 WHEN ${late} <= 30 THEN 1 WHEN ${late} <= 60 THEN 2 ELSE 3 END AS bucket, COUNT(*) AS count, SUM(v.balance) AS due ${owing} GROUP BY 1`,
      ),
      this.prisma.$queryRaw<InvoiceMoney[]>(Prisma.sql`SELECT v.* FROM (${invoiceMoneySql(where, todayYmd, "each")}) v WHERE v.overdue ORDER BY v."dueDate" ASC, v."createdAt" ASC, v.id ${limit(page)}`),
    );
    const totals = buckets.map((label, i) => ({ label, value: toNumber(grouped.find((g) => g.bucket === i)?.due) }));
    const count = grouped.reduce((sum, g) => sum + toNumber(g.count), 0);

    return {
      name: "overdue-invoices",
      title: REPORT_INFO["overdue-invoices"].title,
      period: { from: todayYmd, to: todayYmd },
      summary: [{ label: "Total overdue", value: totals.reduce((sum, b) => sum + b.value, 0), kind: "money" }, { label: "Invoices", value: count, kind: "number" }, ...totals.map((b) => ({ label: b.label, value: b.value, kind: "money" as const }))],
      columns: [
        { key: "refNo", label: "Invoice", kind: "text" },
        { key: "customer", label: "Customer", kind: "text" },
        { key: "phone", label: "Mobile", kind: "text" },
        { key: "bookingRef", label: "Booking", kind: "text" },
        { key: "dueDate", label: "Was due", kind: "date" },
        { key: "total", label: "Invoice total", kind: "money" },
        { key: "due", label: "Still owing", kind: "money" },
        { key: "daysOverdue", label: "Days late", kind: "number" },
        { key: "bucket", label: "Bucket", kind: "text" },
      ],
      rows: found.map((i) => {
        const days = daysOverdue(toDateOnly(i.dueDate), todayYmd);
        return { invoiceId: i.id, refNo: i.refNo, customerId: i.customer_id, customer: i.customer_name, phone: i.customer_phone, bookingRef: i.booking_ref, dueDate: toDateOnly(i.dueDate), total: toNumber(i.net), paid: toNumber(i.paid), due: toNumber(i.balance), daysOverdue: days, bucket: bucketFor(days) as string };
      }),
      meta: meta(page, count),
      chart: totals.map((b) => ({ key: b.label, value: b.value })),
    };
  }

  // ─── Daybook ──────────────────────────────────────────────────────────────

  private async daybook(actor: RequestUser, range: Range, page: Page): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("collect", "Booking")) throw AppError.forbidden();

    const where = sqlAnd([scopeSql(accessibleBy(ability).Booking, "b", BOOKING_SCOPE), Prisma.sql`p."createdAt" >= ${sqlMoment(range.gte)}`, Prisma.sql`p."createdAt" <= ${sqlMoment(range.lte)}`]);
    const recorded = Prisma.sql`FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId" JOIN "Customer" c ON c."id" = b."customerId" WHERE ${where}`;
    const signed = Prisma.sql`CASE WHEN p."direction" = 'REFUND' THEN -p."amount" ELSE p."amount" END`;
    const [grouped, days, found] = await this.snapshot(
      this.prisma.$queryRaw<{ status: string; direction: string; method: string; amount: bigint; count: bigint; latest: Date }[]>(
        Prisma.sql`SELECT p."status"::text AS status, p."direction"::text AS direction, p."method"::text AS method, SUM(p."amount") AS amount, COUNT(*) AS count, MAX(p."createdAt") AS latest ${recorded} GROUP BY 1, 2, 3`,
      ),
      // Net cash is money that actually moved: only verified payments and refunds.
      this.prisma.$queryRaw<{ day: Date; value: bigint }[]>(Prisma.sql`SELECT ${sqlIstDay(Prisma.sql`p."createdAt"`)} AS day, SUM(${signed}) AS value ${recorded} AND p."status" = 'VERIFIED' GROUP BY 1 ORDER BY 1`),
      this.prisma.$queryRaw<
        { id: string; receiptNo: string; createdAt: Date; amount: number; direction: string; method: string; status: string; recordedById: string | null; booking_id: string; booking_ref: string; customer_name: string }[]
      >(Prisma.sql`SELECT p."id", p."receiptNo", p."createdAt", p."amount", p."direction"::text AS direction, p."method"::text AS method, p."status"::text AS status, p."recordedById", b."id" AS booking_id, b."refNo" AS booking_ref, c."fullName" AS customer_name ${recorded} ORDER BY p."createdAt" DESC, p."id" ${limit(page)}`),
    );
    const users = await loadUserRefs(this.prisma, found.map((p) => p.recordedById));

    const total = (status: string, direction?: string) => grouped.filter((g) => g.status === status && (!direction || g.direction === direction)).reduce((sum, g) => sum + (direction ? 1 : g.direction === "REFUND" ? -1 : 1) * toNumber(g.amount), 0);
    const received = total("VERIFIED", "COLLECTION");
    const refunded = total("VERIFIED", "REFUND");

    // Methods in the order the newest verified payment used them.
    const byMethod = new Map<string, number>();
    for (const g of grouped.filter((g) => g.status === "VERIFIED").sort((a, b) => b.latest.getTime() - a.latest.getTime())) byMethod.set(g.method, (byMethod.get(g.method) ?? 0) + (g.direction === "REFUND" ? -1 : 1) * toNumber(g.amount));
    const methodLabel = (m: string) => m.replace("_", " ").toLowerCase();

    return {
      name: "daybook",
      title: REPORT_INFO.daybook.title,
      period: { from: range.from, to: range.to },
      summary: [
        { label: "Received", value: received, kind: "money" },
        { label: "Refunded", value: refunded, kind: "money" },
        { label: "Net (verified)", value: received - refunded, kind: "money" },
        { label: "Awaiting verification", value: total("PENDING"), kind: "money" },
        ...[...byMethod.entries()].map(([method, amount]) => ({ label: `via ${methodLabel(method)}`, value: amount, kind: "money" as const })),
      ],
      columns: [
        { key: "date", label: "Date", kind: "date" },
        { key: "receiptNo", label: "Receipt", kind: "text" },
        { key: "booking", label: "Booking", kind: "text" },
        { key: "customer", label: "Customer", kind: "text" },
        { key: "method", label: "Method", kind: "text" },
        { key: "type", label: "Type", kind: "text" },
        { key: "amount", label: "Amount", kind: "money" },
        { key: "status", label: "Status", kind: "text" },
        { key: "recordedBy", label: "Recorded by", kind: "text" },
      ],
      rows: found.map((p) => ({
        bookingId: p.booking_id,
        date: istYmd(p.createdAt),
        receiptNo: p.receiptNo,
        booking: p.booking_ref,
        customer: p.customer_name,
        method: methodLabel(p.method),
        type: p.direction === "REFUND" ? "Refund" : "Payment",
        amount: p.direction === "REFUND" ? -p.amount : p.amount,
        status: p.status.toLowerCase(),
        recordedBy: (p.recordedById && users.get(p.recordedById)?.name) || "—",
      })),
      meta: meta(page, grouped.reduce((sum, g) => sum + toNumber(g.count), 0)),
      chart: days.map((d) => ({ key: toDateOnly(d.day)!, value: toNumber(d.value) })),
    };
  }

  // ─── Lead sources ─────────────────────────────────────────────────────────

  private async leadSources(actor: RequestUser, range: Range): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("read", "Lead")) throw AppError.forbidden();

    const grouped = await this.prisma.lead.groupBy({ by: ["source", "stage"], where: { AND: [accessibleBy(ability).Lead, { createdAt: { gte: range.gte, lte: range.lte } }] }, _count: true });

    const bySource = new Map<LeadSource, { total: number; won: number; lost: number }>();
    for (const g of grouped) {
      const row = bySource.get(g.source) ?? { total: 0, won: 0, lost: 0 };
      row.total += g._count;
      if (g.stage === "WON") row.won += g._count;
      if (g.stage === "LOST") row.lost += g._count;
      bySource.set(g.source, row);
    }
    const rows = [...bySource.entries()]
      .map(([source, v]) => ({ sourceKey: source, source: LEAD_SOURCE_LABELS[source], total: v.total, open: v.total - v.won - v.lost, won: v.won, lost: v.lost, conversion: percent(v.won, v.total) }))
      .sort((a, b) => b.total - a.total || a.source.localeCompare(b.source));
    const won = rows.reduce((sum, row) => sum + row.won, 0);
    const total = rows.reduce((sum, row) => sum + row.total, 0);

    return {
      name: "lead-sources",
      title: REPORT_INFO["lead-sources"].title,
      period: { from: range.from, to: range.to },
      summary: [
        { label: "Leads", value: total, kind: "number" },
        { label: "Won", value: won, kind: "number" },
        { label: "Conversion", value: percent(won, total), kind: "percent" },
      ],
      columns: [
        { key: "source", label: "Source", kind: "text" },
        { key: "total", label: "Leads", kind: "number" },
        { key: "open", label: "Open", kind: "number" },
        { key: "won", label: "Won", kind: "number" },
        { key: "lost", label: "Lost", kind: "number" },
        { key: "conversion", label: "Conversion", kind: "percent" },
      ],
      ...whole(rows),
    };
  }

  // ─── Staff performance (managers only) ────────────────────────────────────

  private async staffPerformance(actor: RequestUser, range: Range): Promise<ReportResult> {
    if (!this.abilities.forUser(actor).can("manage", "Booking")) throw AppError.forbidden();

    const period = { gte: range.gte, lte: range.lte };
    const sold: Prisma.BookingWhereInput = { status: { notIn: ["CANCELLED", "FAILED", "INQUIRY"] } };
    const [staff, created, won, bookings, tasks] = await Promise.all([
      this.prisma.user.findMany({ where: { type: "STAFF", status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      this.prisma.lead.groupBy({ by: ["ownerId"], where: { createdAt: period, ownerId: { not: null } }, _count: true }),
      this.prisma.lead.groupBy({ by: ["ownerId"], where: { stage: "WON", stageChangedAt: period, ownerId: { not: null } }, _count: true }),
      this.prisma.booking.groupBy({ by: ["ownerId"], where: { ...sold, createdAt: period, ownerId: { not: null } }, _count: true, _sum: { totalSell: true } }),
      this.prisma.task.groupBy({ by: ["assigneeId"], where: { status: "DONE", completedAt: period }, _count: true }),
    ]);

    const rows = staff
      .map((user) => {
        const booking = bookings.find((b) => b.ownerId === user.id);
        return {
          name: user.name,
          leads: created.find((l) => l.ownerId === user.id)?._count ?? 0,
          won: won.find((l) => l.ownerId === user.id)?._count ?? 0,
          bookings: booking?._count ?? 0,
          sales: booking?._sum.totalSell ?? 0,
          tasksDone: tasks.find((t) => t.assigneeId === user.id)?._count ?? 0,
        };
      })
      .sort((a, b) => b.sales - a.sales);

    return {
      name: "staff-performance",
      title: REPORT_INFO["staff-performance"].title,
      period: { from: range.from, to: range.to },
      summary: [
        { label: "Leads created", value: rows.reduce((sum, r) => sum + r.leads, 0), kind: "number" },
        { label: "Leads won", value: rows.reduce((sum, r) => sum + r.won, 0), kind: "number" },
        { label: "Sales value", value: rows.reduce((sum, r) => sum + r.sales, 0), kind: "money" },
      ],
      columns: [
        { key: "name", label: "Team member", kind: "text" },
        { key: "leads", label: "Leads", kind: "number" },
        { key: "won", label: "Won", kind: "number" },
        { key: "bookings", label: "Bookings", kind: "number" },
        { key: "sales", label: "Sales value", kind: "money" },
        { key: "tasksDone", label: "Tasks done", kind: "number" },
      ],
      ...whole(rows),
    };
  }

  // ─── Leads funnel ─────────────────────────────────────────────────────────

  /** Stages a lead created in the period has reached, using its CURRENT stage — the same simplification "lead
   * sources" uses. A lead that was lost isn't counted at any stage past NEW: we don't keep stage-history events,
   * so how far it got before being marked lost isn't knowable without guessing. */
  private async leadsFunnel(actor: RequestUser, range: Range): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("read", "Lead")) throw AppError.forbidden();

    const grouped = await this.prisma.lead.groupBy({ by: ["stage"], where: { AND: [accessibleBy(ability).Lead, { createdAt: { gte: range.gte, lte: range.lte } }] }, _count: true });
    const countOf = (stage: LeadStage) => grouped.find((g) => g.stage === stage)?._count ?? 0;

    const order: LeadStage[] = ["NEW", "CONTACTED", "QUOTATION", "WAITING_PAYMENT", "WON"];
    const total = grouped.reduce((sum, g) => sum + g._count, 0);
    const rows = order.map((stage, i) => {
      const reached = order.slice(i).reduce((sum, later) => sum + countOf(later), 0);
      return { stageKey: stage as string, stage: LEAD_STAGE_LABELS[stage], reached, percent: percent(reached, total) };
    });
    const lost = countOf("LOST");
    rows.push({ stageKey: "LOST", stage: LEAD_STAGE_LABELS.LOST, reached: lost, percent: percent(lost, total) });
    const won = countOf("WON");

    return {
      name: "leads-funnel",
      title: REPORT_INFO["leads-funnel"].title,
      period: { from: range.from, to: range.to },
      summary: [
        { label: "Leads", value: total, kind: "number" },
        { label: "Won", value: won, kind: "number" },
        { label: "Lost", value: lost, kind: "number" },
        { label: "Conversion", value: percent(won, total), kind: "percent" },
      ],
      columns: [
        { key: "stage", label: "Stage", kind: "text" },
        { key: "reached", label: "Reached", kind: "number" },
        { key: "percent", label: "% of leads", kind: "percent" },
      ],
      ...whole(rows),
    };
  }

  // ─── Partner activity ─────────────────────────────────────────────────────

  private async partnerActivity(actor: RequestUser, range: Range): Promise<ReportResult> {
    if (!this.abilities.forUser(actor).can("read", "Partner")) throw AppError.forbidden();

    const period = { gte: range.gte, lte: range.lte };
    const sold: Prisma.BookingWhereInput = { status: { notIn: ["CANCELLED", "FAILED", "INQUIRY"] } };
    const [partners, leadCounts, bookingAgg] = await Promise.all([
      this.prisma.partner.findMany({ where: { status: "APPROVED" }, include: { wallet: true }, orderBy: { companyName: "asc" } }),
      this.prisma.lead.groupBy({ by: ["partnerId"], where: { createdAt: period, partnerId: { not: null } }, _count: true }),
      this.prisma.booking.groupBy({ by: ["partnerId"], where: { ...sold, createdAt: period, partnerId: { not: null } }, _count: true, _sum: { totalSell: true } }),
    ]);

    const rows = partners
      .map((p) => {
        const booking = bookingAgg.find((b) => b.partnerId === p.id);
        const balance = p.wallet?.balance ?? 0;
        const creditLimit = p.wallet?.creditLimit ?? 0;
        return {
          partnerId: p.id,
          partner: p.companyName,
          leads: leadCounts.find((l) => l.partnerId === p.id)?._count ?? 0,
          bookings: booking?._count ?? 0,
          sales: booking?._sum.totalSell ?? 0,
          balance,
          creditLimit,
          available: balance + creditLimit,
        };
      })
      .sort((a, b) => b.sales - a.sales);

    return {
      name: "partner-activity",
      title: REPORT_INFO["partner-activity"].title,
      period: { from: range.from, to: range.to },
      summary: [
        { label: "Partners", value: rows.length, kind: "number" },
        { label: "Leads", value: rows.reduce((sum, r) => sum + r.leads, 0), kind: "number" },
        { label: "Bookings", value: rows.reduce((sum, r) => sum + r.bookings, 0), kind: "number" },
        { label: "Sales value", value: rows.reduce((sum, r) => sum + r.sales, 0), kind: "money" },
      ],
      columns: [
        { key: "partner", label: "Partner", kind: "text" },
        { key: "leads", label: "Leads", kind: "number" },
        { key: "bookings", label: "Bookings", kind: "number" },
        { key: "sales", label: "Sales value", kind: "money" },
        { key: "balance", label: "Wallet balance", kind: "money" },
        { key: "creditLimit", label: "Credit limit", kind: "money" },
        { key: "available", label: "Available", kind: "money" },
      ],
      ...whole(rows),
    };
  }

  // ─── Upcoming travel ──────────────────────────────────────────────────────

  /** Point in time, like "ageing" — always today and the next 30 days (India dates), whatever date range was asked for. */
  private async upcomingTravel(actor: RequestUser, page: Page): Promise<ReportResult> {
    const ability = this.abilities.forUser(actor);
    if (!ability.can("read", "Booking")) throw AppError.forbidden();

    const from = today();
    const to = addDaysYmd(from, 30);
    const where = sqlAnd([
      scopeSql(accessibleBy(ability).Booking, "b", BOOKING_SCOPE),
      Prisma.sql`b."travelFrom" >= ${sqlDate(from)}`,
      Prisma.sql`b."travelFrom" <= ${sqlDate(to)}`,
      sqlStatusIn(["PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED"]),
    ]);
    // A month of departures is a small slice, so its sums are looked up booking by booking.
    const leaving = Prisma.sql`FROM (${bookingMoneySql(where, { lookup: "each" })}) v`;
    const [sums, found] = await this.snapshot(
      this.prisma.$queryRaw<{ count: bigint; due: bigint | null }[]>(Prisma.sql`SELECT COUNT(*) AS count, SUM(GREATEST(0, v.sell - v.collected)) AS due ${leaving}`),
      this.prisma.$queryRaw<BookingMoney[]>(Prisma.sql`SELECT v.* ${leaving} ORDER BY v."travelFrom" ASC, v."createdAt" ASC, v.id ${limit(page)}`),
    );
    const owners = await loadUserRefs(this.prisma, found.map((b) => b.ownerId));
    const count = toNumber(sums[0]?.count);

    return {
      name: "upcoming-travel",
      title: REPORT_INFO["upcoming-travel"].title,
      period: { from, to },
      summary: [
        { label: "Departures", value: count, kind: "number" },
        { label: "Balance due", value: toNumber(sums[0]?.due), kind: "money" },
      ],
      columns: [
        { key: "travelFrom", label: "Departure", kind: "date" },
        { key: "refNo", label: "Booking", kind: "text" },
        { key: "customer", label: "Customer", kind: "text" },
        { key: "phone", label: "Mobile", kind: "text" },
        { key: "destination", label: "Destination", kind: "text" },
        { key: "tripType", label: "Trip type", kind: "text" },
        { key: "owner", label: "Owner", kind: "text" },
        { key: "due", label: "Balance due", kind: "money" },
      ],
      rows: found.map((b) => ({
        travelFrom: toDateOnly(b.travelFrom),
        refNo: b.refNo,
        customer: b.customer_name,
        phone: b.customer_phone,
        destination: b.destination,
        tripType: TRIP_TYPE_LABELS[b.trip_type as TripType],
        owner: (b.ownerId && owners.get(b.ownerId)?.name) || "Unassigned",
        due: Math.max(0, b.sell - toNumber(b.collected)),
      })),
      meta: meta(page, count),
    };
  }
}
