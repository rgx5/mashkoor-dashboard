import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { subject } from "@casl/ability";
import { accessibleBy } from "@casl/prisma";
import {
  itineraryTotal,
  lineTotal,
  type BookingData,
  type DepositSource,
  type ItineraryDepositInput,
  type PaymentLinkRow,
  type ItineraryData,
  type ItineraryDay,
  type ItineraryDetail,
  type ItineraryLine,
  type FlightSegment,
  type HotelStay,
  type PaymentScheduleItem,
  type ItineraryListQuery,
  type ItineraryRow,
  type ItineraryUpdateData,
  type Paginated,
  type PublicItinerary,
  type QuoteLine,
  inventoryKey,
  stayNights,
  BASE_CURRENCY,
  convertInstalments,
  isForeignQuote,
  quoteFactor,
  quoteFinalAmount,
  round2,
} from "@mashkoor/shared";
import { Prisma, type Itinerary } from "@prisma/client";
import { fromDateOnly, orderByFrom, paginate, toDateOnly, toIso, userRef, userRefSelect } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import { randomToken } from "../../../core/auth/crypto";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppConfig } from "../../../core/config/app-config.service";
import { describeDevice } from "../../../core/http/device";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { emails } from "../../../core/mail/templates";
import { SequenceService } from "../../../core/numbering/sequence.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { ActivitiesService } from "../../activities/domain/activities.service";
import { BookingsService } from "../../bookings/domain/bookings.service";
import { CompanyService } from "../../company/company.service";
import { CustomersService } from "../../customers/domain/customers.service";
import { PaymentLinksService } from "../../payments/domain/payment-links.service";

const include = {
  customer: { select: { id: true, fullName: true } },
  lead: { select: { id: true, refNo: true } },
  owner: userRefSelect,
  relationshipManager: userRefSelect,
  views: { orderBy: { at: "desc" }, take: 20, select: { at: true, device: true } },
  flightImages: { orderBy: { createdAt: "asc" }, select: { id: true, caption: true, lineId: true } },
} satisfies Prisma.ItineraryInclude;
type ItineraryWithRefs = Prisma.ItineraryGetPayload<{ include: typeof include }>;

const DAY = 24 * 3600_000;

/** Lines as anyone who mustn't see supplier cost gets them. */
const withoutCost = (lines: QuoteLine[]): ItineraryLine[] => lines.map(({ unitCost: _unitCost, ...line }) => line);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** M10 · Itineraries: build a priced day-by-day plan, share it by link, let the customer accept it, turn it into a booking. */
@Injectable()
export class ItinerariesService {
  private readonly logger = new Logger("Itineraries");

  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
    private readonly activities: ActivitiesService,
    private readonly customers: CustomersService,
    private readonly bookings: BookingsService,
    private readonly mail: MailService,
    private readonly config: AppConfig,
    private readonly company: CompanyService,
    private readonly paymentLinks: PaymentLinksService,
  ) {}

  private shareUrl(token: string | null) {
    return token ? `${this.config.get("APP_URL")}/i/${token}` : null;
  }

  private toRow(i: ItineraryWithRefs): ItineraryRow {
    return {
      id: i.id,
      refNo: i.refNo,
      archivedAt: toIso(i.archivedAt),
      title: i.title,
      productType: i.productType,
      tripType: i.tripType,
      status: i.status,
      isTemplate: i.isTemplate,
      customer: i.customer,
      lead: i.lead,
      owner: userRef(i.owner),
      destination: i.destination,
      travelFrom: toDateOnly(i.travelFrom),
      totalPrice: i.totalPrice,
      quoteCurrency: i.quoteCurrency,
      quoteTotal: quoteFinalAmount(i.totalPrice, i),
      viewCount: i.viewCount,
      shareUrl: this.shareUrl(i.shareToken),
      validUntil: toIso(i.validUntil),
      updatedAt: toIso(i.updatedAt)!,
    };
  }

  /** Supplier cost goes only to people who manage bookings, the same rule the booking screen uses. */
  private canSeeCost(actor: RequestUser) {
    return this.abilities.forUser(actor).can("manage", "Booking");
  }

  /**
   * The lines to store. Each keeps an id, and its cost follows that id: someone who can't see cost can't change it (and
   * saving doesn't wipe it); someone who can may set it, clear it with null, or leave it alone by not sending it. A line
   * picked from inventory with no cost takes the inventory's.
   */
  private async costedLines(actor: RequestUser, incoming: QuoteLine[], existing: QuoteLine[]): Promise<QuoteLine[]> {
    const allowed = this.canSeeCost(actor);
    const known = new Map(existing.flatMap((l) => (l.id ? [[l.id, l] as const] : [])));
    const used = new Set<string>();
    const lines = incoming.map((line) => {
      const before = line.id ? known.get(line.id) : undefined;
      const previous = before?.unitCost ?? null;
      let unitCost = allowed && line.unitCost !== undefined ? line.unitCost : previous;
      // Now a different room, seat, vehicle or length of stay: unless a new figure was given, the old cost goes.
      if (before && inventoryKey(before) !== inventoryKey(line) && unitCost === previous) unitCost = null;
      // A copied line arrives with the original's id; it needs one of its own.
      const id = line.id && !used.has(line.id) ? line.id : randomUUID();
      used.add(id);
      return { ...line, id, unitCost };
    });
    return this.withInventoryCosts(lines);
  }

  /** Fills the cost of lines that were picked from inventory and have none: the room rate for the stay, the seat, or the vehicle. */
  private async withInventoryCosts(lines: QuoteLine[]): Promise<QuoteLine[]> {
    const wanted = lines.filter((l) => l.unitCost == null && inventoryKey(l));
    if (!wanted.length) return lines;
    const ids = (kind: QuoteLine["kind"], key: "ratePeriodId" | "flightSeatBlockId" | "transportId") =>
      wanted.flatMap((l) => (l.kind === kind && UUID.test(l.attrs?.[key] ?? "") ? [l.attrs![key]!] : []));
    const find = async (list: string[], read: (where: { id: { in: string[] } }) => Promise<{ id: string; costPrice: number }[]>) =>
      new Map(list.length ? (await read({ id: { in: list } })).map((r) => [r.id, r.costPrice] as const) : []);
    const select = { id: true, costPrice: true } as const;
    const [rooms, seats, vehicles] = await Promise.all([
      find(ids("HOTEL", "ratePeriodId"), (where) => this.prisma.ratePeriod.findMany({ where, select })),
      find(ids("FLIGHT", "flightSeatBlockId"), (where) => this.prisma.flightSeatBlock.findMany({ where, select })),
      find(ids("TRANSPORT", "transportId"), (where) => this.prisma.transportOption.findMany({ where, select })),
    ]);
    return lines.map((l) => {
      if (l.unitCost != null || !inventoryKey(l)) return l;
      const a = l.attrs ?? {};
      const perNight = l.kind === "HOTEL" ? rooms.get(a.ratePeriodId!) : undefined;
      const cost = l.kind === "HOTEL" ? (perNight === undefined ? undefined : perNight * (stayNights(a) ?? 1)) : l.kind === "FLIGHT" ? seats.get(a.flightSeatBlockId!) : vehicles.get(a.transportId!);
      return cost === undefined ? l : { ...l, unitCost: cost };
    });
  }

  private toDetail(i: ItineraryWithRefs, showCost: boolean): Omit<ItineraryDetail, "deposit"> {
    const lines = (i.lines as unknown as QuoteLine[]) ?? [];
    return {
      ...this.toRow(i),
      relationshipManager: userRef(i.relationshipManager),
      travelTo: toDateOnly(i.travelTo),
      adults: i.adults,
      children: i.children,
      days: (i.days as unknown as ItineraryDay[]) ?? [],
      lines: showCost ? lines : withoutCost(lines),
      inclusions: i.inclusions,
      exclusions: i.exclusions,
      terms: i.terms,
      subject: i.subject,
      quoteDescription: i.quoteDescription,
      quoteNotes: i.quoteNotes,
      adjustment: i.adjustment,
      quoteFxRate: i.quoteFxRate,
      quoteAmount: i.quoteAmount,
      fullPaymentDueDate: toDateOnly(i.fullPaymentDueDate),
      paymentSchedule: (i.paymentSchedule as unknown as PaymentScheduleItem[]) ?? [],
      flights: (i.flights as unknown as FlightSegment[]) ?? [],
      flightImages: i.flightImages ?? [],
      hotels: (i.hotels as unknown as HotelStay[]) ?? [],
      sharedAt: toIso(i.sharedAt),
      lastViewedAt: toIso(i.lastViewedAt),
      showBreakup: i.showBreakup,
      views: i.views.map((v) => ({ at: v.at.toISOString(), device: v.device })),
      acceptedAt: toIso(i.acceptedAt),
      acceptedBy: i.acceptedBy,
      acceptedIp: i.acceptedIp,
      acceptedDevice: i.acceptedDevice,
      declinedAt: toIso(i.declinedAt),
      declineReason: i.declineReason,
      changesRequestedAt: toIso(i.changesRequestedAt),
      changesRequestNote: i.changesRequestNote,
      convertedBookingId: i.convertedBookingId,
      createdAt: toIso(i.createdAt)!,
    };
  }

  // ─── Queries ──────────────────────────────────────────────────────────────

  async list(actor: RequestUser, query: ItineraryListQuery): Promise<Paginated<ItineraryRow>> {
    const ability = this.abilities.forUser(actor);
    const where: Prisma.ItineraryWhereInput = {
      AND: [
        accessibleBy(ability).Itinerary,
        // The archive holds templates and customer quotations together.
        { isTemplate: query.template ?? (query.archived ? undefined : false) },
        query.archived ? { archivedAt: { not: null } } : { archivedAt: null },
        query.status ? { status: query.status } : {},
        query.customerId ? { customerId: query.customerId } : {},
        query.leadId ? { leadId: query.leadId } : {},
        query.q ? { OR: [{ title: { contains: query.q, mode: "insensitive" } }, { refNo: { contains: query.q, mode: "insensitive" } }, { destination: { contains: query.q, mode: "insensitive" } }, { customer: { fullName: { contains: query.q, mode: "insensitive" } } }] } : {},
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.itinerary.findMany({ where, include, orderBy: orderByFrom(query.sort, ["updatedAt", "createdAt", "title", "travelFrom"] as const, { updatedAt: "desc" }), ...paginate(query.page, query.pageSize) }),
      this.prisma.itinerary.count({ where }),
    ]);
    return { data: rows.map((r) => this.toRow(r)), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  async get(actor: RequestUser, id: string): Promise<ItineraryDetail> {
    await this.findAccessible(actor, id, "read");
    return this.detail(id, actor);
  }

  /** Itineraries shared with the signed-in customer, for the customer portal. */
  async listForCustomer(actor: RequestUser): Promise<ItineraryRow[]> {
    if (!actor.customerId) throw AppError.forbidden();
    const rows = await this.prisma.itinerary.findMany({ where: { customerId: actor.customerId, isTemplate: false, archivedAt: null, status: { in: ["SHARED", "ACCEPTED", "CONVERTED"] } }, include, orderBy: { sharedAt: "desc" } });
    return rows.map((r) => this.toRow(r));
  }

  // ─── Commands ─────────────────────────────────────────────────────────────

  /** `inherited` are the lines being copied from, when duplicating: their costs come across whoever makes the copy. */
  async create(actor: RequestUser, input: ItineraryData, inherited: QuoteLine[] = []): Promise<ItineraryDetail> {
    if (!this.abilities.forUser(actor).can("create", "Itinerary")) throw AppError.forbidden();

    let customerId = input.customerId ?? null;
    if (input.leadId) {
      const lead = await this.prisma.lead.findUnique({ where: { id: input.leadId } });
      if (!lead) throw AppError.notFound("Lead");
      customerId ??= lead.customerId;
    }
    if (customerId) await this.customers.findAccessible(actor, customerId, "read");

    const { travelFrom, travelTo, ownerId, paymentSchedule, flights, hotels, fullPaymentDueDate, ...rest } = input;
    await this.assertManager(rest.relationshipManagerId);
    const quote = this.quoteFields(rest.quoteCurrency, rest.quoteFxRate ?? null, rest.quoteAmount ?? null);
    // A new quotation starts from the company's standard terms unless the author wrote their own.
    const terms = rest.terms ?? (input.isTemplate ? null : (await this.company.get()).defaultTerms);
    const lines = await this.costedLines(actor, input.lines, inherited);
    const created = await this.prisma.$transaction(async (tx) => {
      const itinerary = await tx.itinerary.create({
        data: {
          ...rest,
          ...quote,
          terms,
          paymentSchedule: paymentSchedule as unknown as Prisma.InputJsonValue,
          flights: flights as unknown as Prisma.InputJsonValue,
          hotels: hotels as unknown as Prisma.InputJsonValue,
          customerId,
          leadId: input.leadId ?? null,
          // Templates belong to everyone; a working itinerary belongs to whoever made it unless a manager assigns it.
          ownerId: input.isTemplate ? null : ownerId === undefined ? actor.id : ownerId,
          travelFrom: fromDateOnly(travelFrom),
          travelTo: fromDateOnly(travelTo),
          days: input.days as unknown as Prisma.InputJsonValue,
          lines: lines as unknown as Prisma.InputJsonValue,
          fullPaymentDueDate: fromDateOnly(fullPaymentDueDate),
          totalPrice: itineraryTotal(input.lines, input.adjustment),
          refNo: await this.sequences.next("itinerary", tx),
          createdById: actor.id,
        },
      });
      if (!input.isTemplate && (customerId || input.leadId)) {
        await this.activities.record(
          { entityType: input.leadId ? "LEAD" : "CUSTOMER", entityId: (input.leadId ?? customerId)!, customerId, leadId: input.leadId ?? null, type: "SYSTEM", body: `Quotation ${itinerary.refNo} created: ${itinerary.title}`, actorId: actor.id },
          tx,
        );
      }
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.created", entityType: "Itinerary", entityId: itinerary.id, after: { refNo: itinerary.refNo, title: itinerary.title } }, tx);
      return itinerary;
    });
    return this.detail(created.id, actor);
  }

  async update(actor: RequestUser, id: string, input: ItineraryUpdateData): Promise<ItineraryDetail> {
    const before = await this.findAccessible(actor, id, "update");
    if (before.status === "ACCEPTED" || before.status === "CONVERTED") throw AppError.conflict("This quotation has been accepted, so it can't be changed. Duplicate it to make a new version.");

    const { travelFrom, travelTo, ownerId, days, lines, customerId, leadId, isTemplate, paymentSchedule, flights, hotels, fullPaymentDueDate, ...rest } = input;
    await this.assertManager(rest.relationshipManagerId);
    if (customerId) await this.customers.findAccessible(actor, customerId, "read");
    const data: Prisma.ItineraryUncheckedUpdateInput = { ...rest };
    if (travelFrom !== undefined) data.travelFrom = fromDateOnly(travelFrom);
    if (travelTo !== undefined) data.travelTo = fromDateOnly(travelTo);
    if (days) data.days = days as unknown as Prisma.InputJsonValue;
    if (paymentSchedule) data.paymentSchedule = paymentSchedule as unknown as Prisma.InputJsonValue;
    if (flights) data.flights = flights as unknown as Prisma.InputJsonValue;
    if (hotels) data.hotels = hotels as unknown as Prisma.InputJsonValue;
    if (fullPaymentDueDate !== undefined) data.fullPaymentDueDate = fromDateOnly(fullPaymentDueDate);
    if (lines) data.lines = (await this.costedLines(actor, lines, (before.lines as unknown as QuoteLine[]) ?? [])) as unknown as Prisma.InputJsonValue;
    if (lines || rest.adjustment !== undefined) {
      data.totalPrice = itineraryTotal(lines ?? ((before.lines as unknown as ItineraryLine[]) ?? []), rest.adjustment ?? before.adjustment);
    }
    if (rest.quoteCurrency !== undefined || rest.quoteFxRate !== undefined || rest.quoteAmount !== undefined) {
      Object.assign(
        data,
        this.quoteFields(rest.quoteCurrency ?? before.quoteCurrency, rest.quoteFxRate !== undefined ? rest.quoteFxRate : before.quoteFxRate, rest.quoteAmount !== undefined ? rest.quoteAmount : before.quoteAmount),
      );
    }
    if (customerId !== undefined) data.customerId = customerId;
    if (leadId !== undefined) data.leadId = leadId;
    if (isTemplate !== undefined) {
      data.isTemplate = isTemplate;
      if (isTemplate) data.ownerId = null;
    }
    if (ownerId !== undefined && !isTemplate && this.abilities.forUser(actor).can("manage", "Itinerary")) data.ownerId = ownerId;

    await this.prisma.itinerary.update({ where: { id }, data });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.updated", entityType: "Itinerary", entityId: id, before: { title: before.title, totalPrice: before.totalPrice }, after: { fields: Object.keys(input) } });
    return this.detail(id, actor);
  }

  /** A rupee quotation carries no rate or typed amount; a foreign one needs a rate (a typed amount alone is not enough to convert items). */
  private quoteFields(quoteCurrency: string | undefined, quoteFxRate: number | null, quoteAmount: number | null) {
    if (!quoteCurrency || quoteCurrency === BASE_CURRENCY) return { quoteCurrency: BASE_CURRENCY, quoteFxRate: null, quoteAmount: null };
    if (!quoteFxRate) throw AppError.conflict(`Enter the exchange rate for ${quoteCurrency}`);
    return { quoteCurrency, quoteFxRate, quoteAmount: quoteAmount === null ? null : round2(quoteAmount) };
  }

  /** The relationship manager is printed on the quotation, so it must be someone who works here. */
  private async assertManager(userId: string | null | undefined) {
    if (!userId) return;
    const user = await this.prisma.user.findFirst({ where: { id: userId, type: "STAFF", status: "ACTIVE" }, select: { id: true } });
    if (!user) throw AppError.notFound("Relationship manager");
  }

  /**
   * Deleting a quotation archives it: it leaves every list and its share link stops working, but the quotation, its numbering and
   * anything built from it (an invoice, a booking) stay intact, and it can be restored.
   */
  async remove(actor: RequestUser, id: string) {
    const itinerary = await this.findAccessible(actor, id, "delete");
    if (itinerary.archivedAt) return;
    await this.prisma.itinerary.update({ where: { id }, data: { archivedAt: new Date(), archivedById: actor.id } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.archived", entityType: "Itinerary", entityId: id, before: { refNo: itinerary.refNo, title: itinerary.title } });
  }

  /** Takes a quotation back out of the archive. */
  async restore(actor: RequestUser, id: string): Promise<ItineraryDetail> {
    const itinerary = await this.findAccessible(actor, id, "delete");
    if (!itinerary.archivedAt) return this.detail(id, actor);
    await this.prisma.itinerary.update({ where: { id }, data: { archivedAt: null, archivedById: null } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.restored", entityType: "Itinerary", entityId: id, after: { refNo: itinerary.refNo } });
    return this.detail(id, actor);
  }

  /** Copies an itinerary — to start from a template, or to revise one that's already been accepted. */
  async duplicate(actor: RequestUser, id: string, target: { customerId?: string | null; leadId?: string | null }): Promise<ItineraryDetail> {
    const source = await this.findAccessible(actor, id, "read");
    const d = await this.detail(source.id);
    const sourceLines = (source.lines as unknown as QuoteLine[]) ?? [];
    return this.create(actor, {
      title: source.isTemplate ? source.title : `${source.title} (copy)`,
      productType: source.productType,
      tripType: source.tripType,
      isTemplate: false,
      customerId: target.customerId ?? (source.isTemplate ? null : source.customerId),
      leadId: target.leadId ?? (source.isTemplate ? null : source.leadId),
      ownerId: actor.id,
      destination: source.destination,
      travelFrom: null,
      travelTo: null,
      adults: source.adults,
      children: source.children,
      days: d.days,
      lines: sourceLines,
      inclusions: source.inclusions,
      exclusions: source.exclusions,
      terms: source.terms,
      subject: null,
      quoteDescription: null,
      quoteNotes: null,
      adjustment: source.adjustment,
      quoteCurrency: source.quoteCurrency,
      quoteFxRate: source.quoteFxRate,
      quoteAmount: null,
      fullPaymentDueDate: null,
      paymentSchedule: [],
      flights: d.flights,
      hotels: d.hotels,
    }, sourceLines);
  }

  /** Publishes the itinerary at a private link and moves a linked lead on to "Proposal shared". */
  async share(actor: RequestUser, id: string, validForDays: number, showBreakup = true): Promise<ItineraryDetail> {
    const itinerary = await this.findAccessible(actor, id, "update");
    if (itinerary.isTemplate) throw AppError.conflict("Templates can't be shared — make a copy for a customer first");
    if (itinerary.status === "ACCEPTED" || itinerary.status === "CONVERTED") throw AppError.conflict("This quotation has already been accepted");
    if (!itinerary.days || (itinerary.days as unknown[]).length === 0) throw AppError.conflict("Add at least one day to the plan before sharing it");

    await this.prisma.$transaction(async (tx) => {
      await tx.itinerary.update({
        where: { id },
        data: { status: "SHARED", shareToken: itinerary.shareToken ?? randomToken(24), sharedAt: new Date(), validUntil: new Date(Date.now() + validForDays * DAY), showBreakup, declinedAt: null, declineReason: null, changesRequestedAt: null, changesRequestNote: null },
      });
      if (itinerary.leadId) {
        const lead = await tx.lead.findUnique({ where: { id: itinerary.leadId } });
        if (lead && ["NEW", "CONTACTED"].includes(lead.stage)) {
          await tx.lead.update({ where: { id: lead.id }, data: { stage: "QUOTATION", stageChangedAt: new Date() } });
          await this.activities.record({ entityType: "LEAD", entityId: lead.id, customerId: lead.customerId, type: "STAGE_CHANGE", body: `${lead.stage} → QUOTATION (quotation ${itinerary.refNo} shared)`, actorId: actor.id }, tx);
        }
      }
      if (itinerary.leadId || itinerary.customerId) {
        await this.activities.record({ entityType: itinerary.leadId ? "LEAD" : "CUSTOMER", entityId: (itinerary.leadId ?? itinerary.customerId)!, customerId: itinerary.customerId, leadId: itinerary.leadId, type: "SYSTEM", body: `Quotation ${itinerary.refNo} shared with the customer`, actorId: actor.id }, tx);
      }
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.shared", entityType: "Itinerary", entityId: id }, tx);
    });
    return this.detail(id, actor);
  }

  /** Gives a shared proposal more time, counted from now (a customer who needs a few more days to decide). */
  async extend(actor: RequestUser, id: string, validForDays: number): Promise<ItineraryDetail> {
    const itinerary = await this.findAccessible(actor, id, "update");
    if (itinerary.status !== "SHARED") throw AppError.conflict("Only a shared quotation can be extended");
    await this.prisma.itinerary.update({ where: { id }, data: { validUntil: new Date(Date.now() + validForDays * DAY) } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.extended", entityType: "Itinerary", entityId: id, after: { validForDays } });
    return this.detail(id, actor);
  }

  async unshare(actor: RequestUser, id: string): Promise<ItineraryDetail> {
    const itinerary = await this.findAccessible(actor, id, "update");
    if (itinerary.status !== "SHARED") throw AppError.conflict("Only a shared quotation can be withdrawn");
    await this.prisma.itinerary.update({ where: { id }, data: { status: "DRAFT", shareToken: null, validUntil: null } });
    return this.detail(id, actor);
  }

  /** Emails the share link to the customer. */
  async sendToCustomer(actor: RequestUser, id: string): Promise<{ sent: boolean; reason?: string }> {
    const itinerary = await this.findAccessible(actor, id, "update");
    if (itinerary.status !== "SHARED" || !itinerary.shareToken) throw AppError.conflict("Share the quotation first");
    const customer = await this.recipient(itinerary);
    if (!customer?.email) return { sent: false, reason: "This customer has no email address on file" };
    const owner = itinerary.ownerId ? await this.prisma.user.findUnique({ where: { id: itinerary.ownerId }, select: { name: true } }) : null;
    await this.mail.send({
      ...emails.itineraryShared({ customerName: customer.fullName, title: itinerary.title, url: this.shareUrl(itinerary.shareToken)!, validUntil: itinerary.validUntil, agentName: owner?.name ?? null }),
      to: customer.email,
      toName: customer.fullName,
      entityType: "Itinerary",
      entityId: itinerary.id,
    });
    return { sent: true };
  }

  /** Turns the priced lines into a booking for the customer and marks the itinerary as booked. */
  async convertToBooking(actor: RequestUser, id: string): Promise<{ itinerary: ItineraryDetail; bookingId: string }> {
    const itinerary = await this.findAccessible(actor, id, "update");
    if (itinerary.isTemplate) throw AppError.conflict("Templates can't be booked — make a copy for a customer first");
    if (itinerary.status === "CONVERTED") throw AppError.conflict("This quotation has already been converted");
    if (!itinerary.customerId) throw AppError.conflict("Link a customer before creating the booking");
    const lines = (itinerary.lines as unknown as QuoteLine[]) ?? [];
    if (lines.length === 0) throw AppError.conflict("Add priced lines to the quotation first");

    // Older quotations may predate costs, so inventory fills what it can at the last moment.
    const costed = await this.withInventoryCosts(lines);
    const items: (BookingData["items"][number] & { meta?: Prisma.InputJsonValue })[] = costed.map((l) => ({
      type: "OTHER",
      description: l.description,
      quantity: l.quantity,
      costPrice: l.unitCost ?? 0,
      sellPrice: Math.round(lineTotal(l) / l.quantity),
      // A cost entered as zero is a fact, not a gap.
      ...(l.unitCost === 0 ? { meta: { noSupplierCost: true } } : {}),
    }));
    // The quotation's own adjustment, plus any rupees lost splitting a line over its quantity, so the booking totals what was quoted.
    const gap = itinerary.totalPrice - items.reduce((sum, i) => sum + i.sellPrice * i.quantity, 0);

    const lead = itinerary.leadId ? await this.prisma.lead.findUnique({ where: { id: itinerary.leadId }, select: { source: true } }) : null;
    const input: BookingData = {
      customerId: itinerary.customerId,
      leadId: itinerary.leadId,
      productType: itinerary.productType,
      tripType: itinerary.tripType,
      destination: itinerary.destination,
      travelFrom: toDateOnly(itinerary.travelFrom),
      travelTo: toDateOnly(itinerary.travelTo),
      notes: `Created from quotation ${itinerary.refNo}: ${itinerary.title}`,
      source: lead?.source ?? "PHONE",
      ownerId: actor.id,
      discount: Math.max(0, -gap),
      travelerIds: [],
      items,
    };
    const booking = await this.prisma.$transaction(async (tx) => {
      // Claimed first, in the same transaction as the booking: a second press waits here, then finds it already converted.
      const claim = await tx.itinerary.updateMany({ where: { id, status: { not: "CONVERTED" } }, data: { status: "CONVERTED" } });
      if (claim.count === 0) throw AppError.conflict("This quotation has already been converted");
      const made = await this.bookings.createRecord(actor, input, tx, { quoted: true, surcharge: Math.max(0, gap) });
      await tx.itinerary.update({ where: { id }, data: { convertedBookingId: made.id } });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.converted", entityType: "Itinerary", entityId: id, after: { bookingId: made.id } }, tx);
      return made;
    });
    return { itinerary: await this.detail(id, actor), bookingId: booking.id };
  }

  /** From the B2C portal: the customer isn't happy with a shared plan and asks for it to be revised. */
  async requestChangesFromCustomer(actor: RequestUser, id: string, message: string): Promise<ItineraryDetail> {
    if (!actor.customerId) throw AppError.forbidden();
    const itinerary = await this.prisma.itinerary.findUnique({ where: { id } });
    if (!itinerary || itinerary.customerId !== actor.customerId) throw AppError.notFound("Itinerary");
    if (itinerary.status !== "SHARED") throw AppError.conflict("Changes can only be requested on a shared plan");

    await this.prisma.itinerary.update({ where: { id }, data: { changesRequestedAt: new Date(), changesRequestNote: message } });
    const customer = await this.prisma.customer.findUniqueOrThrow({ where: { id: actor.customerId }, select: { fullName: true } });
    await this.activities.record({ entityType: "CUSTOMER", entityId: actor.customerId, customerId: actor.customerId, type: "SYSTEM", body: `${customer.fullName} asked for changes to quotation ${itinerary.refNo}` });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.changes_requested", entityType: "Itinerary", entityId: id, after: { message } });

    const message_ = emails.itineraryChangesToStaff({ customerName: customer.fullName, title: itinerary.title, message, url: `${this.config.get("APP_URL")}/admin/itineraries/${id}` });
    const owner = itinerary.ownerId ? await this.prisma.user.findUnique({ where: { id: itinerary.ownerId }, select: { name: true, email: true } }) : null;
    if (owner) await this.mail.send({ ...message_, to: owner.email, toName: owner.name, entityType: "Itinerary", entityId: id });
    else await this.mail.sendToStaff(["OPS_MANAGER"], () => ({ ...message_, entityType: "Itinerary", entityId: id }));
    return this.detail(id);
  }

  // ─── Public side (the customer's link) ────────────────────────────────────

  /**
   * The proposal the customer opens. Each visit is logged (time and device, never an IP); the owner is told when it is first opened and
   * when the customer comes back after a day. `preview` is staff looking at their own proposal: nothing is counted or announced.
   */
  async viewByToken(token: string, options: { userAgent?: string; preview?: boolean } = {}): Promise<PublicItinerary> {
    const itinerary = await this.findByToken(token);
    if (options.preview) return this.toPublic(itinerary);

    const now = new Date();
    const returning = itinerary.viewCount > 0;
    const quietSince = itinerary.lastViewAlertAt ? now.getTime() - itinerary.lastViewAlertAt.getTime() : Infinity;
    const alert = (!returning || quietSince > DAY) && itinerary.status === "SHARED";
    const [updated] = await this.prisma.$transaction([
      this.prisma.itinerary.update({ where: { id: itinerary.id }, data: { viewCount: { increment: 1 }, lastViewedAt: now, ...(alert ? { lastViewAlertAt: now } : {}) } }),
      this.prisma.itineraryView.create({ data: { itineraryId: itinerary.id, device: describeDevice(options.userAgent) } }),
    ]);
    if (!returning && (itinerary.leadId || itinerary.customerId)) {
      await this.timeline(itinerary, `Customer opened quotation ${itinerary.refNo}`);
    }
    if (alert) await this.notifyOwner(itinerary, (url, customerName) => emails.proposalViewed({ title: itinerary.title, customerName, url, again: returning }));
    return this.toPublic(updated);
  }

  async acceptByToken(token: string, input: { name: string }, meta: { ip?: string; userAgent?: string } = {}): Promise<PublicItinerary> {
    const itinerary = await this.findByToken(token);
    if (itinerary.status !== "SHARED") throw AppError.conflict(itinerary.status === "DRAFT" ? "This quotation isn't available" : "This quotation has already been accepted");
    if (itinerary.declinedAt) throw AppError.conflict("This proposal was declined. Please ask us to send it again.");
    if (itinerary.validUntil && itinerary.validUntil < new Date()) throw AppError.conflict("This proposal has expired — please ask us to refresh it");

    const updated = await this.prisma.itinerary.update({
      where: { id: itinerary.id },
      data: { status: "ACCEPTED", acceptedAt: new Date(), acceptedBy: input.name, acceptedIp: meta.ip?.slice(0, 64) ?? null, acceptedDevice: describeDevice(meta.userAgent) },
    });
    await this.timeline(itinerary, `${input.name} accepted quotation ${itinerary.refNo}`);
    await this.audit.record({ action: "itinerary.accepted", entityType: "Itinerary", entityId: itinerary.id, after: { acceptedBy: input.name, ip: meta.ip ?? null } });

    const owner = itinerary.ownerId ? await this.prisma.user.findUnique({ where: { id: itinerary.ownerId }, select: { name: true, email: true } }) : null;
    const customer = await this.recipient(itinerary);
    const message = emails.itineraryAcceptedToStaff({ title: itinerary.title, customerName: customer?.fullName ?? input.name, url: `${this.config.get("APP_URL")}/admin/itineraries/${itinerary.id}` });
    if (owner) await this.mail.send({ ...message, to: owner.email, toName: owner.name, dedupeKey: `itinerary-accepted:${itinerary.id}:${owner.email}`, entityType: "Itinerary", entityId: itinerary.id });
    await this.mail.sendToStaff(["OPS_MANAGER"], () => ({ ...message, dedupeKey: undefined, entityType: "Itinerary", entityId: itinerary.id }));
    return this.toPublic(updated);
  }

  /** The customer turns the proposal down. It stays on record (and the lead stays open) so the team can follow up; sharing it again clears it. */
  async declineByToken(token: string, reason: string | null): Promise<PublicItinerary> {
    const itinerary = await this.findByToken(token);
    if (itinerary.status !== "SHARED") throw AppError.conflict("This quotation can no longer be declined");
    if (itinerary.declinedAt) return this.toPublic(itinerary);
    const updated = await this.prisma.itinerary.update({ where: { id: itinerary.id }, data: { declinedAt: new Date(), declineReason: reason } });
    await this.timeline(itinerary, `Customer declined quotation ${itinerary.refNo}${reason ? `: ${reason}` : ""}`);
    await this.audit.record({ action: "itinerary.declined", entityType: "Itinerary", entityId: itinerary.id, after: { reason } });
    await this.notifyOwner(itinerary, (url, customerName) => emails.proposalDeclined({ title: itinerary.title, customerName, url, reason }));
    return this.toPublic(updated);
  }

  /** The customer asks for changes from the link itself (the B2C portal has the same request). */
  async requestChangesByToken(token: string, message: string): Promise<PublicItinerary> {
    const itinerary = await this.findByToken(token);
    if (itinerary.status !== "SHARED") throw AppError.conflict("Changes can only be requested on a shared proposal");
    const updated = await this.prisma.itinerary.update({ where: { id: itinerary.id }, data: { changesRequestedAt: new Date(), changesRequestNote: message } });
    await this.timeline(itinerary, `Customer asked for changes to quotation ${itinerary.refNo}: ${message}`);
    await this.audit.record({ action: "itinerary.changes_requested", entityType: "Itinerary", entityId: itinerary.id, after: { message } });
    await this.notifyOwner(itinerary, (url, customerName) => emails.itineraryChangesToStaff({ customerName, title: itinerary.title, message, url }));
    return this.toPublic(updated);
  }

  /** The quotation behind a customer's link, in the staff form: what the public PDF is made from. */
  async detailForToken(token: string): Promise<ItineraryDetail> {
    return this.detail((await this.findByToken(token)).id);
  }

  private async toPublic(i: Itinerary & { flightImages?: { id: string; lineId: string | null }[] }): Promise<PublicItinerary> {
    const [customer, profile, manager] = await Promise.all([
      this.recipient(i),
      this.company.get(),
      i.relationshipManagerId ?? i.ownerId ? this.prisma.user.findUnique({ where: { id: (i.relationshipManagerId ?? i.ownerId)! }, select: { name: true, phone: true, email: true } }) : null,
    ]);
    const bank = profile.bank;
    const hasBank = Boolean(bank.beneficiary || bank.bankName || bank.accountNo || bank.ifsc || profile.upiId);
    const schedule = ((i.paymentSchedule as unknown as PaymentScheduleItem[]) ?? []).map((p) => ({ label: p.label, dueDate: p.dueDate ?? null, amount: p.amount }));
    const lines = this.publicLines(i);
    return {
      title: i.title,
      subject: i.subject,
      description: i.quoteDescription,
      notes: i.quoteNotes,
      productType: i.productType,
      destination: i.destination,
      travelFrom: toDateOnly(i.travelFrom),
      travelTo: toDateOnly(i.travelTo),
      adults: i.adults,
      children: i.children,
      days: (i.days as unknown as ItineraryDay[]) ?? [],
      lines,
      // In another currency this is whatever separates the printed lines from the quoted price, so the page adds up.
      adjustment: isForeignQuote(i) ? round2(quoteFinalAmount(i.totalPrice, i) - lines.reduce((sum, l) => sum + round2(l.quantity * l.unitPrice), 0)) : i.adjustment,
      flights: (i.flights as unknown as FlightSegment[]) ?? [],
      flightImages: (i.flightImages ?? []).filter((image) => image.lineId).map((image) => ({ id: image.id })),
      tripImages: (i.flightImages ?? []).filter((image) => !image.lineId).map((image) => ({ id: image.id })),
      hotels: (i.hotels as unknown as HotelStay[]) ?? [],
      hotelDistanceLabel: /makkah|madinah|mecca|medina|umrah|hajj/i.test(`${i.destination ?? ""} ${i.title}`) ? "From Haram" : "Distance",
      paymentSchedule: convertInstalments(schedule, i.totalPrice, i),
      fullPaymentDueDate: toDateOnly(i.fullPaymentDueDate),
      showBreakup: i.showBreakup,
      inclusions: i.inclusions,
      exclusions: i.exclusions,
      terms: i.terms,
      // The stored total, the same figure the PDF and the booking use: discounts, tax and the adjustment are already in it.
      totalPrice: quoteFinalAmount(i.totalPrice, i),
      currency: isForeignQuote(i) ? i.quoteCurrency : i.currency,
      status: i.status,
      validUntil: toIso(i.validUntil),
      expired: i.status === "SHARED" && !!i.validUntil && i.validUntil < new Date(),
      declined: i.status === "SHARED" && i.declinedAt !== null,
      changesRequested: i.status === "SHARED" && i.changesRequestedAt !== null,
      acceptedAt: toIso(i.acceptedAt),
      acceptedBy: i.acceptedBy,
      customerName: customer?.fullName ?? null,
      deposit: await this.publicDeposit(i),
      consultant: manager ? { name: manager.name, phone: manager.phone, email: manager.email } : null,
      bank: hasBank ? { beneficiary: bank.beneficiary, bankName: bank.bankName, accountNo: bank.accountNo, ifsc: bank.ifsc, upiId: profile.upiId } : null,
      company: { name: profile.name, phones: profile.phones, email: profile.email, address: profile.address, logoDataUrl: profile.logoDataUrl, gstin: profile.gstin },
    };
  }

  /** In another currency each item is sent as its converted line total, with nothing left that would reveal rupee prices or rates. */
  private publicLines(i: Itinerary): ItineraryLine[] {
    const lines = (i.lines as unknown as QuoteLine[]) ?? [];
    // Supplier costs never leave the building, in any currency.
    if (!isForeignQuote(i)) return withoutCost(lines);
    const factor = quoteFactor(i.totalPrice, i);
    return lines.map((l) => ({ kind: l.kind, description: l.description, detail: l.detail ?? null, quantity: l.quantity, unitPrice: round2(lineTotal(l) * factor) / l.quantity, currency: i.quoteCurrency, foreignAmount: null, fxRate: null, discount: 0, taxPercent: 0 }));
  }

  /** The deposit button on the accepted proposal: only while a link is waiting to be paid, or once it has been. */
  private async publicDeposit(i: Itinerary): Promise<PublicItinerary["deposit"]> {
    if (i.status !== "ACCEPTED" && i.status !== "CONVERTED") return null;
    const link = await this.paymentLinks.depositFor(i.id);
    if (!link) return null;
    return { amount: link.amount, url: link.url, paid: link.status === "PAID" };
  }

  /** A line on the lead's (or else the customer's) timeline. */
  private async timeline(i: { leadId: string | null; customerId: string | null }, body: string) {
    if (!i.leadId && !i.customerId) return;
    await this.activities.record({ entityType: i.leadId ? "LEAD" : "CUSTOMER", entityId: (i.leadId ?? i.customerId)!, customerId: i.customerId, leadId: i.leadId, type: "SYSTEM", body });
  }

  /** Tells whoever owns the quotation, or the ops managers when nobody does. A failed email never fails what the customer did. */
  private async notifyOwner(i: Itinerary, build: (url: string, customerName: string) => ReturnType<typeof emails.proposalViewed>) {
    try {
      const message = build(`${this.config.get("APP_URL")}/admin/itineraries/${i.id}`, (await this.recipient(i))?.fullName ?? "The customer");
      const owner = i.ownerId ? await this.prisma.user.findUnique({ where: { id: i.ownerId }, select: { name: true, email: true } }) : null;
      if (owner) await this.mail.send({ ...message, to: owner.email, toName: owner.name, entityType: "Itinerary", entityId: i.id });
      else await this.mail.sendToStaff(["OPS_MANAGER"], () => ({ ...message, entityType: "Itinerary", entityId: i.id }));
    } catch (error) {
      this.logger.warn(`Could not notify about quotation ${i.refNo}: ${error instanceof Error ? error.message : error}`);
    }
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Who the quotation is for: its customer, or — before the lead reaches Awaiting payment and gets one — the lead's contact. */
  private async recipient(i: { customerId: string | null; leadId: string | null }): Promise<{ fullName: string; email: string | null } | null> {
    if (i.customerId) return this.prisma.customer.findUnique({ where: { id: i.customerId }, select: { fullName: true, email: true } });
    if (i.leadId) {
      const lead = await this.prisma.lead.findUnique({ where: { id: i.leadId }, select: { contactName: true, email: true } });
      if (lead) return { fullName: lead.contactName, email: lead.email };
    }
    return null;
  }

  private async findByToken(token: string) {
    const itinerary = await this.prisma.itinerary.findUnique({ where: { shareToken: token }, include: { flightImages: { orderBy: { createdAt: "asc" }, select: { id: true, lineId: true } } } });
    // An archived quotation is gone as far as the customer is concerned: its link stops working.
    if (!itinerary || itinerary.status === "DRAFT" || itinerary.archivedAt) throw AppError.notFound("Itinerary");
    return itinerary;
  }

  async findAccessible(actor: RequestUser, id: string, action: "read" | "update" | "delete") {
    const itinerary = await this.prisma.itinerary.findUnique({ where: { id } });
    if (!itinerary) throw AppError.notFound("Itinerary");
    if (!this.abilities.forUser(actor).can(action, subject("Itinerary", itinerary))) throw AppError.forbidden();
    if (action === "update" && itinerary.archivedAt) throw AppError.conflict("This quotation is in the archive. Restore it to make changes.");
    return itinerary;
  }

  /** Without an `actor` (the customer's link, the portal) cost is always left out. */
  private async detail(id: string, actor?: RequestUser): Promise<ItineraryDetail> {
    const row = await this.prisma.itinerary.findUniqueOrThrow({ where: { id }, include });
    return { ...this.toDetail(row, actor ? this.canSeeCost(actor) : false), deposit: await this.depositInfo(row) };
  }

  /** What to ask as a deposit: the quotation's first instalment when it lists one, else the company's default percentage of the total. */
  depositSuggestion(i: { totalPrice: number; paymentSchedule: unknown }, depositPercent: number): { amount: number; source: DepositSource } {
    const first = ((i.paymentSchedule as PaymentScheduleItem[]) ?? []).find((p) => p.amount > 0);
    if (first) return { amount: Math.min(first.amount, i.totalPrice), source: "schedule" };
    return { amount: Math.min(i.totalPrice, Math.max(1, Math.round((i.totalPrice * depositPercent) / 100))), source: "percent" };
  }

  private async depositInfo(i: Itinerary): Promise<ItineraryDetail["deposit"]> {
    if (i.status !== "ACCEPTED" && i.status !== "CONVERTED") return null;
    const [profile, link] = await Promise.all([this.company.get(), this.paymentLinks.depositFor(i.id)]);
    const { token: _token, ...row } = link ?? ({} as never);
    return { suggested: this.depositSuggestion(i, profile.depositPercent), link: link ? (row as PaymentLinkRow) : null, bookingId: i.convertedBookingId };
  }

  /**
   * "Create booking and send deposit link", in one go for an accepted proposal: makes the booking if there is none yet, asks for the deposit
   * (the suggested amount unless staff change it) through a payment link, and emails it to the customer. Safe to repeat: the booking is made once
   * and an unexpired link for the same amount is reused. If a later step fails the earlier ones stand, and pressing again carries on.
   */
  async collectDeposit(actor: RequestUser, id: string, input: ItineraryDepositInput): Promise<{ itinerary: ItineraryDetail; link: PaymentLinkRow; bookingId: string; emailed: boolean; reason?: string }> {
    const itinerary = await this.findAccessible(actor, id, "update");
    if (itinerary.status !== "ACCEPTED" && itinerary.status !== "CONVERTED") throw AppError.conflict("The customer hasn't accepted this proposal yet");
    // Checked before anything is created, so someone who can't collect payments doesn't end up with a booking and no link.
    if (!this.abilities.forUser(actor).can("collect", "Booking")) throw AppError.forbidden("You don't have permission to collect payments");

    let bookingId = itinerary.convertedBookingId;
    if (itinerary.status === "ACCEPTED") bookingId = (await this.convertToBooking(actor, id)).bookingId;
    if (!bookingId) throw AppError.conflict("This quotation has no booking to collect a deposit for");

    const profile = await this.company.get();
    const amount = input.amount ?? this.depositSuggestion(itinerary, profile.depositPercent).amount;
    const link = await this.paymentLinks.createForItinerary(actor, { bookingId, itineraryId: id, amount, note: `Deposit for ${itinerary.refNo}` });
    await this.timeline(itinerary, `Deposit link for ₹${link.amount.toLocaleString("en-IN")} created for quotation ${itinerary.refNo}`);
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.deposit_link", entityType: "Itinerary", entityId: id, after: { bookingId, amount: link.amount, linkId: link.id } });

    let emailed = false;
    let reason: string | undefined;
    if (input.send) {
      const customer = await this.recipient(itinerary);
      if (!customer?.email) reason = "This customer has no email address on file";
      else {
        const bank = profile.bank;
        await this.mail.send({
          ...emails.proposalDeposit({ customerName: customer.fullName, title: itinerary.title, amount: link.amount, total: itinerary.totalPrice, payUrl: link.url, expiresAt: new Date(link.expiresAt), bank: { beneficiary: bank.beneficiary, bankName: bank.bankName, accountNo: bank.accountNo, ifsc: bank.ifsc, upiId: profile.upiId } }),
          to: customer.email,
          toName: customer.fullName,
          entityType: "Itinerary",
          entityId: id,
        });
        emailed = true;
      }
    }
    return { itinerary: await this.detail(id, actor), link, bookingId, emailed, ...(reason ? { reason } : {}) };
  }
}
