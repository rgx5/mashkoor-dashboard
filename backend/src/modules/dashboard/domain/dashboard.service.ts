import { LOW_WALLET_THRESHOLD, istYmd, addDaysYmd, calendarDate, istEndOfDay, istStartOfDay, monthStartYmd, previousMonthStartYmd, sameTimeLastMonth } from "@mashkoor/shared";
import { Injectable } from "@nestjs/common";
import { accessibleBy } from "@casl/prisma";
import { Prisma } from "@prisma/client";
import { OPEN_LEAD_STAGES, type AdminDashboardSummary, type B2BDashboardSummary, type B2CDashboardSummary, type BookingStatus, type CrmSummary, type LeadStage } from "@mashkoor/shared";
import { toDateOnly } from "../../../common/serialize";
import { loadUserRefs } from "../../../common/user-refs";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppError } from "../../../core/http/app-error";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { BOOKING_SCOPE, LEAD_SCOPE, scopeSql, sqlAnd, sqlDate, sqlMoment, toNumber } from "../../../core/prisma/raw-sql";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { bookingMoneySql, sqlStatusIn, type BookingMoney } from "../../finance/domain/money-sql";
import { overdueSummary } from "../../invoices/domain/invoice-sql";

/** Bookings that carry customer money, and those where a balance is still expected. */
const MONEY_STATUSES = ["QUOTE", "PENDING_PAYMENT", "PENDING_APPROVAL", "IN_PROGRESS", "CONFIRMED", "COMPLETED"];
const OWING_STATUSES = ["PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED", "COMPLETED"];

/** M14 · Dashboards — read-only aggregates per portal. Every query is scoped with the caller's own abilities or token IDs. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
  ) {}

  async admin(actor: RequestUser): Promise<AdminDashboardSummary> {
    const ability = this.abilities.forUser(actor);
    const now = new Date();
    const today = istYmd(now);
    const startOfDay = istStartOfDay(today);
    const endOfDay = istEndOfDay(today);
    const startOfMonth = istStartOfDay(monthStartYmd(today));
    const soon = new Date(now.getTime() + 14 * 24 * 3600 * 1000);
    // Travel and departure dates are calendar dates, not moments.
    const todayDate = calendarDate(today);
    const soonDate = calendarDate(addDaysYmd(today, 14));

    // Every query is skipped (and its numbers zeroed) when the role can't read that kind of record — a Content editor
    // has no leads or bookings, and asking CASL for a scope it doesn't have would refuse the whole page.
    const canReadLeads = ability.can("read", "Lead");
    const canReadBookings = ability.can("read", "Booking");
    const leadScope = canReadLeads ? accessibleBy(ability).Lead : null;
    const bookingScope = canReadBookings ? accessibleBy(ability).Booking : null;
    const canManageBookings = ability.can("manage", "Booking");
    const canCollect = ability.can("collect", "Booking");
    const canManagePartners = ability.can("manage", "Partner");

    const [leadStages, newToday, overdue, unassigned, bookingStatuses, revenue, tasksToday, tasksOverdue, pendingPayments, pendingPartners, flights] = await Promise.all([
      leadScope ? this.prisma.lead.groupBy({ by: ["stage"], where: leadScope, _count: true }) : Promise.resolve([]),
      leadScope ? this.prisma.lead.count({ where: { AND: [leadScope, { createdAt: { gte: startOfDay } }] } }) : Promise.resolve(0),
      leadScope ? this.prisma.lead.count({ where: { AND: [leadScope, { nextFollowUpAt: { lt: now }, stage: { in: [...OPEN_LEAD_STAGES] } }] } }) : Promise.resolve(0),
      leadScope ? this.prisma.lead.count({ where: { AND: [leadScope, { ownerId: null, stage: { in: [...OPEN_LEAD_STAGES] } }] } }) : Promise.resolve(0),
      bookingScope ? this.prisma.booking.groupBy({ by: ["status"], where: bookingScope, _count: true }) : Promise.resolve([]),
      bookingScope
        ? this.prisma.booking.aggregate({
            where: { AND: [bookingScope, { status: { in: ["CONFIRMED", "COMPLETED"] }, createdAt: { gte: startOfMonth } }] },
            _sum: { totalSell: true, totalCost: true, commission: true },
          })
        : Promise.resolve({ _sum: { totalSell: 0, totalCost: 0, commission: 0 } }),
      this.prisma.task.count({ where: { assigneeId: actor.id, status: "OPEN", dueAt: { gte: startOfDay, lte: endOfDay } } }),
      this.prisma.task.count({ where: { assigneeId: actor.id, status: "OPEN", dueAt: { lt: startOfDay } } }),
      canCollect ? this.prisma.payment.count({ where: { status: "PENDING" } }) : Promise.resolve(0),
      canManagePartners ? this.prisma.partner.count({ where: { status: "PENDING" } }) : Promise.resolve(0),
      ability.can("read", "FlightSeatBlock") ? this.flightsNearlyFull(now, soon) : Promise.resolve([]),
    ]);

    // Customer money position, from verified payments only (pending ones aren't money yet). Totalled by the database.
    const moneyScope = bookingScope ? scopeSql(bookingScope, "b", BOOKING_SCOPE) : null;
    const customerScope = ability.can("read", "Customer") ? accessibleBy(ability).Customer : null;

    // The heavier parts don't depend on one another, so they are fetched side by side.
    const [receivables, departuresSoon, overdueInvoices, upcoming, documents, content, crm] = await Promise.all([
      canCollect ? this.receivables(moneyScope, startOfMonth) : Promise.resolve(null),
      moneyScope ? this.departuresOwing(moneyScope, today, addDaysYmd(today, 14)) : Promise.resolve([]),
      ability.can("read", "Invoice") ? overdueSummary(this.prisma, istYmd()) : Promise.resolve(null),
      bookingScope
        ? this.prisma.booking.findMany({
            where: { AND: [bookingScope, { travelFrom: { gte: todayDate, lte: soonDate }, status: { in: ["PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED"] } }] },
            orderBy: [{ travelFrom: "asc" }, { createdAt: "asc" }],
            take: 15,
            select: { id: true, refNo: true, status: true, travelFrom: true, customer: { select: { fullName: true } }, _count: { select: { documents: true } } },
          })
        : Promise.resolve([]),
      ability.can("attach", "Booking") && bookingScope && moneyScope ? this.documentsWork(bookingScope, moneyScope, todayDate) : Promise.resolve(null),
      ability.can("manage", "Package") ? this.contentStatus(todayDate) : Promise.resolve(null),
      leadScope ? this.crmSummary(leadScope, customerScope, ability.can("assign", "Lead"), now, endOfDay) : Promise.resolve(null),
    ]);

    const byStatus: Partial<Record<BookingStatus, number>> = {};
    for (const row of bookingStatuses) byStatus[row.status] = row._count;
    const byStage: Partial<Record<LeadStage, number>> = {};
    for (const row of leadStages) byStage[row.stage] = row._count;
    const upcomingTrips = upcoming.map((b) => ({ id: b.id, refNo: b.refNo, customerName: b.customer.fullName, travelFrom: toDateOnly(b.travelFrom)!, status: b.status, documents: b._count.documents }));

    return {
      role: actor.role,
      leads: { newToday, overdueFollowUps: overdue, byStage, unassigned },
      bookings: {
        byStatus,
        awaitingApproval: byStatus.PENDING_APPROVAL ?? 0,
        revenueThisMonth: canManageBookings ? (revenue._sum.totalSell ?? 0) : null,
        marginThisMonth: canManageBookings ? (revenue._sum.totalSell ?? 0) - (revenue._sum.totalCost ?? 0) - (revenue._sum.commission ?? 0) : null,
      },
      tasks: { dueToday: tasksToday, overdue: tasksOverdue },
      payments: canCollect ? { pendingVerification: pendingPayments } : null,
      partners: canManagePartners ? { pendingApplications: pendingPartners, lowWallets: await this.lowWalletCount() } : null,
      receivables,
      overdueInvoices: overdueInvoices ? { count: overdueInvoices.count, amount: overdueInvoices.amount } : null,
      departuresSoon,
      upcomingTrips,
      documents,
      crm,
      content,
      lowInventory: {
        flightsDepartingSoon: flights.map((f) => ({ id: f.id, label: `${f.airline} ${f.flightNumber} · ${f.origin} → ${f.destination}`, available: f.totalSeats - f.bookedSeats, departureAt: f.departureAt.toISOString() })),
      },
    };
  }

  /** What customers owe, what they have paid ahead, and what came in this month, within the caller's own bookings. */
  private async lowWalletCount() {
    const wallets = await this.prisma.walletAccount.findMany({ where: { partner: { status: "APPROVED" } }, select: { balance: true, creditLimit: true } });
    return wallets.filter((w) => w.balance + w.creditLimit < LOW_WALLET_THRESHOLD).length;
  }

  private async receivables(scope: Prisma.Sql | null, startOfMonth: Date): Promise<NonNullable<AdminDashboardSummary["receivables"]>> {
    if (!scope) return { pendingFromCustomers: { amount: 0, bookings: 0 }, advanceFromCustomers: 0, collectedThisMonth: 0 };
    const where = sqlAnd([scope, sqlStatusIn(MONEY_STATUSES)]);
    const [[position], [month]] = await Promise.all([
      this.prisma.$queryRaw<{ pending: bigint | null; owing: bigint; advance: bigint | null }[]>(Prisma.sql`
        SELECT SUM(v.sell - v.collected) FILTER (WHERE v.status IN (${Prisma.join(OWING_STATUSES)}) AND v.sell > v.collected) AS pending,
          COUNT(*) FILTER (WHERE v.status IN (${Prisma.join(OWING_STATUSES)}) AND v.sell > v.collected) AS owing,
          SUM(GREATEST(0, v.collected)) FILTER (WHERE v.status IN ('QUOTE', 'PENDING_PAYMENT', 'PENDING_APPROVAL')) AS advance
        FROM (${bookingMoneySql(where, { customer: false })}) v`),
      this.prisma.$queryRaw<{ amount: bigint | null }[]>(Prisma.sql`
        SELECT SUM(CASE WHEN p."direction" = 'COLLECTION' THEN p."amount" ELSE -p."amount" END) AS amount
        FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId"
        WHERE ${sqlAnd([where, Prisma.sql`p."status" = 'VERIFIED'`, Prisma.sql`p."verifiedAt" >= ${sqlMoment(startOfMonth)}`])}`),
    ]);
    return {
      pendingFromCustomers: { amount: toNumber(position?.pending), bookings: toNumber(position?.owing) },
      advanceFromCustomers: toNumber(position?.advance),
      collectedThisMonth: toNumber(month?.amount),
    };
  }

  /** The next departures that still have a balance to collect. */
  private async departuresOwing(scope: Prisma.Sql, from: string, to: string): Promise<AdminDashboardSummary["departuresSoon"]> {
    const where = sqlAnd([scope, sqlStatusIn(["IN_PROGRESS", "CONFIRMED", "PENDING_PAYMENT"]), Prisma.sql`b."travelFrom" >= ${sqlDate(from)}`, Prisma.sql`b."travelFrom" <= ${sqlDate(to)}`]);
    const rows = await this.prisma.$queryRaw<BookingMoney[]>(Prisma.sql`SELECT v.* FROM (${bookingMoneySql(where, { lookup: "each" })}) v WHERE v.sell > v.collected ORDER BY v."travelFrom" ASC, v."createdAt" ASC, v.id LIMIT 10`);
    return rows.map((b) => ({ id: b.id, refNo: b.refNo, customerName: b.customer_name, travelFrom: toDateOnly(b.travelFrom)!, balanceDue: b.sell - toNumber(b.collected) }));
  }

  /** Blocks leaving soon with three seats or fewer. The two seat columns are compared by the database. */
  private flightsNearlyFull(from: Date, to: Date) {
    return this.prisma.$queryRaw<{ id: string; airline: string; flightNumber: string; origin: string; destination: string; totalSeats: number; bookedSeats: number; departureAt: Date }[]>(Prisma.sql`
      SELECT "id", "airline", "flightNumber", "origin", "destination", "totalSeats", "bookedSeats", "departureAt" FROM "FlightSeatBlock"
      WHERE "departureAt" >= ${sqlMoment(from)} AND "departureAt" <= ${sqlMoment(to)} AND "totalSeats" - "bookedSeats" <= 3
      ORDER BY "departureAt" ASC LIMIT 50`);
  }

  /** Visa / documentation work: confirmed trips with nothing attached yet, and passports that won't do for the trip. */
  private async documentsWork(bookingScope: NonNullable<ReturnType<typeof accessibleBy>["Booking"]>, scope: Prisma.Sql, startOfDay: Date) {
    const in30 = new Date(startOfDay.getTime() + 30 * 24 * 3600_000);
    const in60 = new Date(startOfDay.getTime() + 60 * 24 * 3600_000);
    const travelling = sqlAnd([scope, sqlStatusIn(["IN_PROGRESS", "CONFIRMED", "PENDING_PAYMENT"]), Prisma.sql`b."travelFrom" >= ${sqlDate(toDateOnly(startOfDay)!)}`, Prisma.sql`b."travelFrom" <= ${sqlDate(toDateOnly(in60)!)}`]);
    const [noDocs, passports] = await Promise.all([
      this.prisma.booking.findMany({
        where: { AND: [bookingScope, { travelFrom: { gte: startOfDay, lte: in30 }, status: { in: ["IN_PROGRESS", "CONFIRMED"] }, documents: { none: {} } }] },
        orderBy: { travelFrom: "asc" },
        take: 10,
        select: { id: true, refNo: true, travelFrom: true, customer: { select: { fullName: true } } },
      }),
      // A passport is a problem if it is missing, or runs out within six months of departure. `_BookingTravelers`: A is the booking.
      this.prisma.$queryRaw<{ bookingId: string; refNo: string; firstName: string; lastName: string | null; passportExpiry: Date | null; travelFrom: Date }[]>(Prisma.sql`
        SELECT b."id" AS "bookingId", b."refNo", t."firstName", t."lastName", t."passportExpiry", b."travelFrom"
        FROM "Booking" b
        JOIN "_BookingTravelers" bt ON bt."A" = b."id"
        JOIN "Traveler" t ON t."id" = bt."B"
        WHERE ${travelling} AND (t."passportExpiry" IS NULL OR t."passportExpiry" < b."travelFrom" + interval '6 months')
        ORDER BY b."travelFrom" ASC, b."createdAt" ASC, t."createdAt" ASC LIMIT 12`),
    ]);
    return {
      tripsWithoutDocuments: noDocs.map((b) => ({ id: b.id, refNo: b.refNo, customerName: b.customer.fullName, travelFrom: toDateOnly(b.travelFrom)! })),
      passportIssues: passports.map((t) => ({ bookingId: t.bookingId, refNo: t.refNo, travelerName: [t.firstName, t.lastName].filter(Boolean).join(" "), passportExpiry: toDateOnly(t.passportExpiry), travelFrom: toDateOnly(t.travelFrom)! })),
    };
  }

  /** Month-to-date sales numbers, all within the caller's own lead and customer scope. */
  private async crmSummary(
    leadScope: Prisma.LeadWhereInput,
    customerScope: Prisma.CustomerWhereInput | null,
    withTeam: boolean,
    now: Date,
    endOfDay: Date,
  ): Promise<CrmSummary> {
    const today = istYmd(now);
    const startOfMonth = istStartOfDay(monthStartYmd(today));
    const startOfLastMonth = istStartOfDay(previousMonthStartYmd(today));
    const open: Prisma.LeadWhereInput = { stage: { in: [...OPEN_LEAD_STAGES] } };

    const [newThis, newLast, followUps, pipeline, lost, totalCustomers, newCustomers] = await Promise.all([
      this.prisma.lead.count({ where: { AND: [leadScope, { createdAt: { gte: startOfMonth } }] } }),
      this.prisma.lead.count({ where: { AND: [leadScope, { createdAt: { gte: startOfLastMonth, lte: sameTimeLastMonth(now) } }] } }),
      this.prisma.lead.count({ where: { AND: [leadScope, open, { nextFollowUpAt: { gte: now, lte: endOfDay } }] } }),
      this.pipeline(scopeSql(leadScope, "l", LEAD_SCOPE), startOfMonth),
      this.prisma.lead.groupBy({ by: ["lostReason"], where: { AND: [leadScope, { stage: "LOST", stageChangedAt: { gte: startOfMonth } }] }, _count: true }),
      customerScope ? this.prisma.customer.count({ where: { AND: [customerScope, { deletedAt: null }] } }) : Promise.resolve(0),
      customerScope ? this.prisma.customer.count({ where: { AND: [customerScope, { deletedAt: null, createdAt: { gte: startOfMonth } }] } }) : Promise.resolve(0),
    ]);

    const sumOf = (pick: (g: (typeof pipeline)[number]) => boolean) =>
      pipeline.filter(pick).reduce((sum, g) => ({ count: sum.count + toNumber(g.count), value: sum.value + toNumber(g.value) }), { count: 0, value: 0 });
    const openNow = sumOf((g) => g.stage !== "WON");
    const wonNow = sumOf((g) => g.stage === "WON");
    const lostCount = lost.reduce((sum, row) => sum + row._count, 0);
    const closed = wonNow.count + lostCount;

    // A missing reason and "Other" share one row.
    const reasons = new Map<CrmSummary["lostReasons"][number]["reason"], number>();
    for (const row of lost) {
      const reason = row.lostReason ?? "OTHER";
      reasons.set(reason, (reasons.get(reason) ?? 0) + row._count);
    }

    const team = new Map<string, CrmSummary["team"][number]>();
    if (withTeam) {
      const owners = await loadUserRefs(this.prisma, pipeline.map((g) => g.ownerId));
      for (const g of pipeline) {
        const name = g.ownerId ? owners.get(g.ownerId)?.name : undefined;
        if (!g.ownerId || name === undefined) continue;
        const row = team.get(g.ownerId) ?? { ownerId: g.ownerId, name, openLeads: 0, pipelineValue: 0, won: 0, wonValue: 0 };
        if (g.stage === "WON") {
          row.won += toNumber(g.count);
          row.wonValue += toNumber(g.value);
        } else {
          row.openLeads += toNumber(g.count);
          row.pipelineValue += toNumber(g.value);
        }
        team.set(g.ownerId, row);
      }
    }

    return {
      newLeadsThisMonth: newThis,
      newLeadsLastMonth: newLast,
      openLeads: openNow.count,
      hotLeads: sumOf((g) => g.stage !== "WON" && g.priority === "HOT").count,
      pipelineValue: openNow.value,
      followUpsDueToday: followUps,
      quotationsAwaiting: sumOf((g) => g.stage === "QUOTATION"),
      won: wonNow,
      lostThisMonth: lostCount,
      conversionRate: closed ? Math.round((wonNow.count / closed) * 100) : null,
      customers: customerScope ? { total: totalCustomers, newThisMonth: newCustomers } : null,
      lostReasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      team: [...team.values()].sort((a, b) => b.wonValue - a.wonValue || b.pipelineValue - a.pipelineValue || a.name.localeCompare(b.name)),
    };
  }

  /**
   * Open leads, and those won this month, counted and valued per owner, stage and priority. A lead is worth its newest
   * live quotation, else the amount quoted, else the top of its budget.
   */
  private pipeline(scope: Prisma.Sql, startOfMonth: Date) {
    return this.prisma.$queryRaw<{ ownerId: string | null; stage: LeadStage; priority: string; count: bigint; value: bigint }[]>(Prisma.sql`
      SELECT l."ownerId", l."stage"::text AS stage, l."priority"::text AS priority, COUNT(*) AS count,
        SUM(COALESCE(q."totalPrice", l."quotedAmount", l."budgetMax", 0)) AS value
      FROM "Lead" l
      LEFT JOIN LATERAL (
        SELECT i."totalPrice" FROM "Itinerary" i
        WHERE i."leadId" = l."id" AND i."archivedAt" IS NULL AND NOT i."isTemplate" AND i."totalPrice" > 0
        ORDER BY i."updatedAt" DESC LIMIT 1
      ) q ON TRUE
      WHERE ${scope} AND (l."stage"::text IN (${Prisma.join([...OPEN_LEAD_STAGES])}) OR (l."stage" = 'WON' AND l."stageChangedAt" >= ${sqlMoment(startOfMonth)}))
      GROUP BY 1, 2, 3`);
  }

  private async contentStatus(today: Date) {
    const [publishedPackages, draftPackages, publishedDestinations, draftDestinations, reviewsToApprove, openDepartures] = await Promise.all([
      this.prisma.package.count({ where: { published: true } }),
      this.prisma.package.count({ where: { published: false } }),
      this.prisma.destination.count({ where: { published: true } }),
      this.prisma.destination.count({ where: { published: false } }),
      this.prisma.testimonial.count({ where: { published: false, reviewBookingId: { not: null } } }),
      this.prisma.packageDeparture.count({ where: { active: true, departureDate: { gte: today } } }),
    ]);
    return { publishedPackages, draftPackages, publishedDestinations, draftDestinations, reviewsToApprove, openDepartures };
  }

  async b2b(actor: RequestUser): Promise<B2BDashboardSummary> {
    if (!actor.partnerId) throw AppError.forbidden();
    const partnerId = actor.partnerId;
    const [openBookings, awaiting, enquiries, customers, wallet] = await Promise.all([
      this.prisma.booking.count({ where: { partnerId, status: { in: ["PENDING_APPROVAL", "IN_PROGRESS", "CONFIRMED"] } } }),
      this.prisma.booking.count({ where: { partnerId, status: "PENDING_APPROVAL" } }),
      this.prisma.lead.count({ where: { partnerId } }),
      this.prisma.customer.count({ where: { partnerId, deletedAt: null } }),
      this.prisma.walletAccount.findUnique({ where: { partnerId } }),
    ]);
    const balance = wallet?.balance ?? 0;
    return { openBookings, bookingsAwaitingApproval: awaiting, enquiries, customers, balance, available: balance + (wallet?.creditLimit ?? 0) };
  }

  async b2c(actor: RequestUser): Promise<B2CDashboardSummary> {
    if (!actor.customerId) throw AppError.forbidden();
    const customerId = actor.customerId;
    const active = { customerId, status: { in: ["QUOTE", "PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED"] as BookingStatus[] } };
    const [upcoming, activeTrips, openRequests, bookings] = await Promise.all([
      this.prisma.booking.findFirst({ where: { ...active, travelFrom: { gte: calendarDate() } }, orderBy: { travelFrom: "asc" } }),
      this.prisma.booking.count({ where: active }),
      this.prisma.lead.count({ where: { customerId, stage: { in: [...OPEN_LEAD_STAGES] } } }),
      this.prisma.booking.findMany({ where: { customerId, status: { in: ["PENDING_PAYMENT", "IN_PROGRESS", "CONFIRMED"] } }, include: { payments: true } }),
    ]);
    const totalDue = bookings.reduce((sum, b) => {
      const collected = b.payments.filter((p) => p.status === "VERIFIED" && p.direction === "COLLECTION").reduce((s, p) => s + p.amount, 0);
      const refunded = b.payments.filter((p) => p.status === "VERIFIED" && p.direction === "REFUND").reduce((s, p) => s + p.amount, 0);
      return sum + Math.max(0, b.totalSell - collected + refunded);
    }, 0);
    return {
      upcomingTrip: upcoming ? { id: upcoming.id, refNo: upcoming.refNo, destination: upcoming.destination, travelFrom: toDateOnly(upcoming.travelFrom) } : null,
      totalDue,
      activeTrips,
      openRequests,
    };
  }
}
