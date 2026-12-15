import { Injectable, Logger } from "@nestjs/common";
import { accessibleBy } from "@casl/prisma";
import { subject } from "@casl/ability";
import type { Paginated, VisaCase as VisaCaseDto, VisaCaseData, VisaCaseListQuery, VisaCasePublic, VisaCaseUpdateData, VisaChecklistItem } from "@mashkoor/shared";
import { OPEN_VISA_STATUSES } from "@mashkoor/shared";
import type { Prisma } from "@prisma/client";
import { fromDateOnly, paginate, toDateOnly, toIso, userRef, userRefSelect } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppError } from "../../../core/http/app-error";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { BookingsService } from "../../bookings/domain/bookings.service";
import { guessKind } from "../../traveller-docs/domain/checklist-rules";
import { TravellerDocumentsService } from "../../traveller-docs/domain/traveller-documents.service";

const include = {
  booking: { select: { id: true, refNo: true, customerId: true, customer: { select: { id: true, refNo: true, fullName: true } } } },
  traveler: { select: { id: true, firstName: true, lastName: true } },
  assignedTo: userRefSelect,
} satisfies Prisma.VisaCaseInclude;

type VisaCaseWithRefs = Prisma.VisaCaseGetPayload<{ include: typeof include }>;

const toPublicDto = (v: VisaCaseWithRefs): VisaCasePublic => ({
  id: v.id,
  traveler: v.traveler,
  country: v.country,
  visaType: v.visaType,
  status: v.status,
  checklist: (v.checklist as unknown as VisaChecklistItem[]) ?? [],
  referenceNumber: v.referenceNumber,
  submittedAt: toIso(v.submittedAt),
  decisionAt: toIso(v.decisionAt),
  expiryDate: toDateOnly(v.expiryDate),
  rejectionReason: v.rejectionReason,
});

const toDto = (v: VisaCaseWithRefs): VisaCaseDto => ({
  id: v.id,
  booking: { id: v.booking.id, refNo: v.booking.refNo },
  customer: v.booking.customer,
  traveler: v.traveler,
  country: v.country,
  visaType: v.visaType,
  status: v.status,
  checklist: (v.checklist as unknown as VisaChecklistItem[]) ?? [],
  referenceNumber: v.referenceNumber,
  submittedAt: toIso(v.submittedAt),
  decisionAt: toIso(v.decisionAt),
  expiryDate: toDateOnly(v.expiryDate),
  rejectionReason: v.rejectionReason,
  notes: v.notes,
  assignedTo: userRef(v.assignedTo),
  createdAt: toIso(v.createdAt)!,
  updatedAt: toIso(v.updatedAt)!,
});

/** Visa and document tracking: a checklist and application status per traveller on a booking. */
@Injectable()
export class VisasService {
  private readonly logger = new Logger("Visas");

  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly audit: AuditService,
    private readonly bookings: BookingsService,
    private readonly documents: TravellerDocumentsService,
  ) {}

  /** A checklist line counts as received when the traveller's document for it has been approved on the booking's document list. */
  private async withDocuments<T extends { checklist: VisaChecklistItem[]; traveler: { id: string } }>(rows: T[], bookingOf: (row: T) => string): Promise<T[]> {
    const approved = await this.documents.approvedFor(rows.map((r) => ({ bookingId: bookingOf(r), travelerId: r.traveler.id })));
    return rows.map((r) => {
      const found = approved.get(`${bookingOf(r)}:${r.traveler.id}`);
      if (!found) return r;
      return { ...r, checklist: r.checklist.map((c) => ({ ...c, received: c.received || found.labels.has(c.label) || (guessKind(c.label) !== "OTHER" && found.kinds.has(guessKind(c.label))) })) };
    });
  }

  /** A customer's or B2B partner's own view of the visa cases on one of their bookings — no internal notes or assignee. */
  async listForBooking(actor: RequestUser, bookingId: string): Promise<VisaCasePublic[]> {
    await this.bookings.findAccessible(actor, bookingId, "read");
    const rows = await this.prisma.visaCase.findMany({ where: { bookingId }, include, orderBy: [{ createdAt: "desc" }] });
    return this.withDocuments(rows.map(toPublicDto), () => bookingId);
  }

  async list(actor: RequestUser, query: VisaCaseListQuery): Promise<Paginated<VisaCaseDto>> {
    const ability = this.abilities.forUser(actor);

    const assigneeFilter: Prisma.VisaCaseWhereInput =
      query.assignee === "all" ? {} : { assignedToId: query.assignee === "me" ? actor.id : query.assignee };

    const statusFilter: Prisma.VisaCaseWhereInput =
      query.status === "all" ? {} : query.status === "open" ? { status: { in: [...OPEN_VISA_STATUSES] } } : { status: query.status };

    const where: Prisma.VisaCaseWhereInput = {
      AND: [accessibleBy(ability).VisaCase, assigneeFilter, statusFilter, query.bookingId ? { bookingId: query.bookingId } : {}],
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.visaCase.findMany({ where, include, orderBy: [{ createdAt: "desc" }], ...paginate(query.page, query.pageSize) }),
      this.prisma.visaCase.count({ where }),
    ]);

    return { data: await this.withDocuments(rows.map(toDto), (r) => r.booking.id), meta: { page: query.page, pageSize: query.pageSize, total } };
  }

  async create(actor: RequestUser, input: VisaCaseData): Promise<VisaCaseDto> {
    const ability = this.abilities.forUser(actor);

    const booking = await this.prisma.booking.findUnique({ where: { id: input.bookingId } });
    if (!booking) throw AppError.notFound("Booking");
    if (!ability.can("read", subject("Booking", booking))) throw AppError.forbidden();

    const traveler = await this.prisma.traveler.findUnique({ where: { id: input.travelerId } });
    if (!traveler) throw AppError.notFound("Traveler");

    if (input.assignedToId) {
      const assignee = await this.prisma.user.findFirst({ where: { id: input.assignedToId, type: "STAFF", status: "ACTIVE" } });
      if (!assignee) throw AppError.notFound("Assignee");
    }

    const visaCase = await this.prisma.visaCase.create({
      data: {
        bookingId: input.bookingId,
        travelerId: input.travelerId,
        country: input.country,
        visaType: input.visaType,
        checklist: input.checklist as unknown as Prisma.InputJsonValue,
        notes: input.notes,
        assignedToId: input.assignedToId ?? null,
        createdById: actor.id,
      },
      include,
    });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "visa_case.created", entityType: "VisaCase", entityId: visaCase.id, after: { bookingId: input.bookingId, travelerId: input.travelerId, country: input.country } });
    // The checklist lives on the booking's document list too, so the customer can send these from the upload link.
    await this.documents.addVisaCaseItems(input.bookingId, input.travelerId, input.checklist.map((c) => c.label)).catch((error) => this.logger.warn(`Could not add the visa checklist to the document list: ${error instanceof Error ? error.message : error}`));
    return (await this.withDocuments([toDto(visaCase)], (r) => r.booking.id))[0]!;
  }

  async update(actor: RequestUser, id: string, input: VisaCaseUpdateData): Promise<VisaCaseDto> {
    const ability = this.abilities.forUser(actor);
    const existing = await this.prisma.visaCase.findUnique({ where: { id } });
    if (!existing) throw AppError.notFound("Visa case");
    if (!ability.can("update", subject("VisaCase", existing))) throw AppError.forbidden();

    if (input.assignedToId) {
      const assignee = await this.prisma.user.findFirst({ where: { id: input.assignedToId, type: "STAFF", status: "ACTIVE" } });
      if (!assignee) throw AppError.notFound("Assignee");
    }

    const status = input.status ?? existing.status;
    const decisionAt = input.decisionAt !== undefined ? (input.decisionAt ? new Date(input.decisionAt) : null) : status === "APPROVED" || status === "REJECTED" ? existing.decisionAt ?? new Date() : existing.decisionAt;

    const visaCase = await this.prisma.visaCase.update({
      where: { id },
      data: {
        country: input.country,
        visaType: input.visaType,
        status,
        checklist: input.checklist as unknown as Prisma.InputJsonValue | undefined,
        referenceNumber: input.referenceNumber,
        submittedAt: input.submittedAt !== undefined ? (input.submittedAt ? new Date(input.submittedAt) : null) : status === "SUBMITTED" && !existing.submittedAt ? new Date() : undefined,
        decisionAt,
        expiryDate: input.expiryDate !== undefined ? fromDateOnly(input.expiryDate) : undefined,
        rejectionReason: input.rejectionReason,
        notes: input.notes,
        assignedToId: input.assignedToId,
      },
      include,
    });

    if (input.status && input.status !== existing.status) {
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "visa_case.status_changed", entityType: "VisaCase", entityId: id, before: { status: existing.status }, after: { status: input.status } });
    }
    return (await this.withDocuments([toDto(visaCase)], (r) => r.booking.id))[0]!;
  }
}
