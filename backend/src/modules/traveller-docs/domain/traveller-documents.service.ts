import { subject } from "@casl/ability";
import { HttpStatus, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import type { DocumentChecklistItem, Traveler, TravellerDocument } from "@prisma/client";
import {
  DEFAULT_DOCUMENT_TEMPLATES,
  documentTemplatesSchema,
  MAX_TRAVELLER_DOCUMENT_BYTES,
  REUSABLE_DOCUMENT_KINDS,
  type BookingDocumentChecklist,
  type ChecklistRequestData,
  type DocumentReviewInput,
  type DocumentTemplate,
  type TravellerDocumentRow,
  type TravellerDocumentUpload,
} from "@mashkoor/shared";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppError } from "../../../core/http/app-error";
import { LeaseService } from "../../../core/jobs/lease.service";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { StorageIntegrityError, StorageService } from "../../../core/storage/storage.service";
import { BookingsService } from "../../bookings/domain/bookings.service";
import { CustomersService } from "../../customers/domain/customers.service";
import { guessKind, itemStatus, sniffDocument, validUntilNeeded } from "./checklist-rules";

const NAMESPACE = "traveller-docs";
const TEMPLATES_KEY = "documents.templates";
const MAX_PER_TRAVELLER = 60;
const SWEEP_EVERY_MS = 6 * 3600_000;
const ORPHAN_MIN_AGE_MS = 24 * 3600_000;

const travellerName = (t: { firstName: string; lastName: string | null }) => [t.firstName, t.lastName].filter(Boolean).join(" ");
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00.000Z`) : null);
const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "document";

/**
 * Passports, photos and other papers that belong to a traveller, and the per-booking checklist of what is still needed.
 * Seeing that a document exists ("read") is separate from opening it ("reveal"), and every opening is logged.
 */
@Injectable()
export class TravellerDocumentsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger("TravellerDocuments");
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bookings: BookingsService,
    private readonly customers: CustomersService,
    private readonly abilities: AbilityFactory,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly leases: LeaseService,
  ) {}

  onApplicationBootstrap() {
    // Removing a traveller removes their rows; this removes the files those rows pointed to.
    this.timer = setInterval(() => void this.leases.runExclusive("traveller-doc-orphans", () => this.sweepOrphans()).catch((error) => this.logger.warn(`Orphan sweep failed: ${error instanceof Error ? error.message : error}`)), SWEEP_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ─── Templates ────────────────────────────────────────────────────────────

  async templates(): Promise<DocumentTemplate[]> {
    const row = await this.prisma.setting.findUnique({ where: { key: TEMPLATES_KEY } });
    const parsed = documentTemplatesSchema.safeParse(row?.value);
    return parsed.success ? parsed.data.templates : DEFAULT_DOCUMENT_TEMPLATES;
  }

  async saveTemplates(actor: RequestUser, templates: DocumentTemplate[]): Promise<DocumentTemplate[]> {
    const value = { templates };
    await this.prisma.setting.upsert({ where: { key: TEMPLATES_KEY }, create: { key: TEMPLATES_KEY, value, updatedById: actor.id }, update: { value, updatedById: actor.id } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.templates_updated", entityType: "Setting", entityId: TEMPLATES_KEY });
    return this.templates();
  }

  // ─── The booking checklist ────────────────────────────────────────────────

  async checklist(actor: RequestUser, bookingId: string): Promise<BookingDocumentChecklist> {
    const booking = await this.bookings.findAccessible(actor, bookingId, "read");
    const list = await this.prisma.documentChecklist.findUnique({
      where: { bookingId },
      include: { items: { include: { document: true, traveler: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    });
    const items = list?.items ?? [];
    const names = await this.uploaderNames(items.map((i) => i.document));
    const trip = { travelFrom: booking.travelFrom, travelTo: booking.travelTo };

    const travellers = new Map<string, BookingDocumentChecklist["travellers"][number]>();
    const summary = { total: 0, approved: 0, toReview: 0, missing: 0 };
    for (const item of items) {
      const name = travellerName(item.traveler);
      const entry = travellers.get(item.travelerId) ?? { id: item.travelerId, name, items: [] };
      const status = itemStatus(item.kind, item.document, trip);
      entry.items.push({ id: item.id, kind: item.kind, label: item.label, required: item.required, status, document: item.document ? this.toRow(item.document, name, names) : null });
      travellers.set(item.travelerId, entry);
      if (!item.required) continue;
      summary.total++;
      if (status === "APPROVED") summary.approved++;
      else if (status === "UPLOADED") summary.toReview++;
      else summary.missing++;
    }
    return { dueDate: day(list?.dueDate ?? null), templateName: list?.templateName ?? null, travellers: [...travellers.values()], summary };
  }

  /** Adds lines to a booking's checklist, filling any that a document already on file satisfies. */
  async request(actor: RequestUser, bookingId: string, input: ChecklistRequestData): Promise<BookingDocumentChecklist> {
    const booking = await this.bookings.findAccessible(actor, bookingId, "read");
    const onBooking = await this.prisma.traveler.findMany({ where: { id: { in: input.travelerIds }, bookings: { some: { id: bookingId } } } });
    if (onBooking.length !== new Set(input.travelerIds).size) throw this.invalid("Choose travellers who are on this booking");

    const trip = { travelFrom: booking.travelFrom, travelTo: booking.travelTo };
    const onFile = await this.prisma.travellerDocument.findMany({
      where: { travelerId: { in: input.travelerIds }, status: "APPROVED", kind: { in: [...REUSABLE_DOCUMENT_KINDS] } },
      orderBy: { createdAt: "desc" },
    });
    const reusable = (travelerId: string, kind: DocumentChecklistItem["kind"]) =>
      onFile.find((d) => d.travelerId === travelerId && d.kind === kind && (!d.expiresOn || d.expiresOn >= validUntilNeeded(kind, trip)));

    await this.prisma.$transaction(async (tx) => {
      const data = { templateName: input.templateName ?? null, dueDate: toDate(input.dueDate) };
      const list = await tx.documentChecklist.upsert({ where: { bookingId }, create: { bookingId, createdById: actor.id, ...data }, update: data });
      await tx.documentChecklistItem.createMany({
        data: input.travelerIds.flatMap((travelerId) =>
          input.items.map((item) => ({ checklistId: list.id, travelerId, kind: item.kind, label: item.label, required: item.required, documentId: reusable(travelerId, item.kind)?.id ?? null })),
        ),
        // A line already on the list stays as it is, with whatever fills it.
        skipDuplicates: true,
      });
      await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.requested", entityType: "Booking", entityId: bookingId, after: { travellers: input.travelerIds.length, items: input.items.map((i) => i.label) } }, tx);
    });
    return this.checklist(actor, bookingId);
  }

  /**
   * Adds the lines of a visa case's checklist to the booking's list for that traveller, without touching the needed-by date. A passport or
   * photograph the traveller already has on the list is not asked for twice.
   */
  async addVisaCaseItems(bookingId: string, travelerId: string, labels: string[]) {
    const wanted = labels.map((label) => ({ label, kind: guessKind(label) }));
    if (wanted.length === 0) return;
    await this.prisma.$transaction(async (tx) => {
      const list = await tx.documentChecklist.upsert({ where: { bookingId }, create: { bookingId }, update: {} });
      const have = await tx.documentChecklistItem.findMany({ where: { checklistId: list.id, travelerId }, select: { kind: true } });
      const haveKinds = new Set(have.map((h) => h.kind));
      const unique = wanted.filter((w) => !((w.kind === "PASSPORT" || w.kind === "PHOTO") && haveKinds.has(w.kind)));
      const onFile = await tx.travellerDocument.findMany({ where: { travelerId, status: "APPROVED", kind: { in: [...REUSABLE_DOCUMENT_KINDS] } }, orderBy: { createdAt: "desc" } });
      const booking = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { travelFrom: true, travelTo: true } });
      await tx.documentChecklistItem.createMany({
        data: unique.map((w) => ({ checklistId: list.id, travelerId, kind: w.kind, label: w.label, required: true, documentId: onFile.find((d) => d.kind === w.kind && (!d.expiresOn || d.expiresOn >= validUntilNeeded(w.kind, booking)))?.id ?? null })),
        skipDuplicates: true,
      });
    });
  }

  /** For each case, what has been approved: by line name and by kind. A visa case's "received" ticks follow this. */
  async approvedFor(pairs: { bookingId: string; travelerId: string }[]): Promise<Map<string, { labels: Set<string>; kinds: Set<string> }>> {
    const out = new Map<string, { labels: Set<string>; kinds: Set<string> }>();
    if (pairs.length === 0) return out;
    const items = await this.prisma.documentChecklistItem.findMany({
      where: { document: { status: "APPROVED" }, OR: pairs.map((p) => ({ travelerId: p.travelerId, checklist: { bookingId: p.bookingId } })) },
      include: { checklist: { select: { bookingId: true } }, document: { select: { expiresOn: true } } },
    });
    const now = new Date();
    for (const i of items) {
      if (i.document?.expiresOn && i.document.expiresOn < now) continue;
      const k = `${i.checklist.bookingId}:${i.travelerId}`;
      const e = out.get(k) ?? { labels: new Set<string>(), kinds: new Set<string>() };
      e.labels.add(i.label);
      e.kinds.add(i.kind);
      out.set(k, e);
    }
    return out;
  }

  async removeItem(actor: RequestUser, itemId: string) {
    const item = await this.prisma.documentChecklistItem.findUnique({ where: { id: itemId }, include: { checklist: true } });
    if (!item) throw AppError.notFound("Checklist item");
    await this.bookings.findAccessible(actor, item.checklist.bookingId, "read");
    await this.prisma.documentChecklistItem.delete({ where: { id: itemId } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.item_removed", entityType: "Booking", entityId: item.checklist.bookingId, before: { label: item.label } });
  }

  // ─── Files ────────────────────────────────────────────────────────────────

  async upload(actor: RequestUser, meta: TravellerDocumentUpload, body: Buffer): Promise<TravellerDocumentRow> {
    const traveller = await this.accessibleTraveller(actor, meta.travelerId);
    let item: (DocumentChecklistItem & { checklist: { bookingId: string } }) | null = null;
    if (meta.itemId) {
      item = await this.prisma.documentChecklistItem.findUnique({ where: { id: meta.itemId }, include: { checklist: { select: { bookingId: true } } } });
      if (!item || item.travelerId !== traveller.id || item.kind !== meta.kind) throw this.invalid("That file doesn't match the checklist line");
      await this.bookings.findAccessible(actor, item.checklist.bookingId, "read");
    }

    if (body.length === 0) throw this.invalid("The file is empty");
    if (body.length > MAX_TRAVELLER_DOCUMENT_BYTES) throw this.invalid(`Files can be up to ${MAX_TRAVELLER_DOCUMENT_BYTES / 1024 / 1024} MB`);
    const mimeType = sniffDocument(body);
    if (!mimeType) throw this.invalid("Upload a PDF, JPEG, PNG, WebP or HEIC file");
    if ((await this.prisma.travellerDocument.count({ where: { travelerId: traveller.id } })) >= MAX_PER_TRAVELLER) throw AppError.conflict(`A traveller can hold up to ${MAX_PER_TRAVELLER} documents. Delete old ones first.`);

    // Whoever may approve documents has looked at what they are uploading; anyone else's upload waits for review.
    const approves = this.abilities.forUser(actor).can("update", "TravellerDocument");
    const expiresOn = toDate(meta.expiresOn);
    const stored = await this.storage.save(NAMESPACE, body);
    let doc: TravellerDocument;
    try {
      doc = await this.prisma.$transaction(async (tx) => {
        const created = await tx.travellerDocument.create({
          data: {
            travelerId: traveller.id, kind: meta.kind, label: meta.label, fileName: safeName(meta.fileName), mimeType, sizeBytes: stored.size,
            storageKey: stored.key, sha256: stored.sha256, expiresOn, uploadedById: actor.id,
            status: approves ? "APPROVED" : "UPLOADED", reviewedById: approves ? actor.id : null, reviewedAt: approves ? new Date() : null,
          },
        });
        if (item) await tx.documentChecklistItem.update({ where: { id: item.id }, data: { documentId: created.id } });
        if (meta.kind === "PASSPORT" && expiresOn && approves) await tx.traveler.update({ where: { id: traveller.id }, data: { passportExpiry: expiresOn } });
        await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.uploaded", entityType: "Traveler", entityId: traveller.id, after: { documentId: created.id, kind: meta.kind } }, tx);
        return created;
      });
    } catch (error) {
      await this.storage.remove(stored.key).catch(() => undefined);
      throw error;
    }
    return this.toRow(doc, travellerName(traveller), await this.uploaderNames([doc]));
  }

  async review(actor: RequestUser, id: string, input: DocumentReviewInput): Promise<TravellerDocumentRow> {
    const { doc, traveller } = await this.accessibleDocument(actor, id);
    const updated = await this.prisma.travellerDocument.update({
      where: { id },
      data: { status: input.decision, rejectReason: input.decision === "REJECTED" ? (input.reason ?? null) : null, reviewedById: actor.id, reviewedAt: new Date() },
    });
    if (input.decision === "APPROVED" && doc.kind === "PASSPORT" && doc.expiresOn) await this.prisma.traveler.update({ where: { id: traveller.id }, data: { passportExpiry: doc.expiresOn } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: input.decision === "APPROVED" ? "documents.approved" : "documents.rejected", entityType: "Traveler", entityId: traveller.id, after: { documentId: id, reason: input.reason ?? null } });
    return this.toRow(updated, travellerName(traveller), await this.uploaderNames([updated]));
  }

  async download(actor: RequestUser, id: string) {
    const { doc, traveller } = await this.accessibleDocument(actor, id);
    let data: Buffer;
    try {
      data = await this.storage.read(doc.storageKey, doc.sha256);
    } catch (error) {
      if (error instanceof StorageIntegrityError) throw new AppError(HttpStatus.INTERNAL_SERVER_ERROR, "FILE_CORRUPT", "This file could not be verified. Please upload it again.");
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new AppError(HttpStatus.NOT_FOUND, "FILE_MISSING", "This file is no longer available. Please upload it again.");
      throw error;
    }
    // Recorded before the bytes leave: who opened whose passport, and when.
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.opened", entityType: "Traveler", entityId: traveller.id, after: { documentId: id, kind: doc.kind } });
    return { fileName: doc.fileName, mimeType: doc.mimeType, data };
  }

  async remove(actor: RequestUser, id: string) {
    const { doc, traveller } = await this.accessibleDocument(actor, id);
    await this.prisma.travellerDocument.delete({ where: { id } });
    await this.storage.remove(doc.storageKey).catch((error) => this.logger.warn(`Could not delete file ${doc.storageKey}: ${error instanceof Error ? error.message : error}`));
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.deleted", entityType: "Traveler", entityId: traveller.id, before: { kind: doc.kind, label: doc.label } });
  }

  /** Everything on file for one customer's travellers. */
  async forCustomer(actor: RequestUser, customerId: string): Promise<TravellerDocumentRow[]> {
    await this.customers.findAccessible(actor, customerId, "read");
    const rows = await this.prisma.travellerDocument.findMany({ where: { traveler: { customerId } }, include: { traveler: true }, orderBy: { createdAt: "desc" } });
    const names = await this.uploaderNames(rows);
    return rows.map((d) => this.toRow(d, travellerName(d.traveler), names));
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async accessibleTraveller(actor: RequestUser, travelerId: string): Promise<Traveler> {
    const traveller = await this.prisma.traveler.findUnique({ where: { id: travelerId }, include: { customer: true } });
    if (!traveller) throw AppError.notFound("Traveller");
    if (!this.abilities.forUser(actor).can("read", subject("Customer", traveller.customer))) throw AppError.forbidden();
    return traveller;
  }

  private async accessibleDocument(actor: RequestUser, id: string) {
    const doc = await this.prisma.travellerDocument.findUnique({ where: { id } });
    if (!doc) throw AppError.notFound("Document");
    return { doc, traveller: await this.accessibleTraveller(actor, doc.travelerId) };
  }

  private async uploaderNames(docs: (TravellerDocument | null)[]) {
    const ids = [...new Set(docs.flatMap((d) => (d?.uploadedById ? [d.uploadedById] : [])))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    return new Map(users.map((u) => [u.id, u.name]));
  }

  private toRow(d: TravellerDocument, name: string, uploaders: Map<string, string>): TravellerDocumentRow {
    return {
      id: d.id, travelerId: d.travelerId, travellerName: name, kind: d.kind, label: d.label, fileName: d.fileName, mimeType: d.mimeType, sizeBytes: d.sizeBytes,
      expiresOn: day(d.expiresOn), status: d.status, rejectReason: d.rejectReason, uploadedBy: (d.uploadedById && uploaders.get(d.uploadedById)) || null, createdAt: d.createdAt.toISOString(),
    };
  }

  private invalid(message: string) {
    return new AppError(HttpStatus.UNPROCESSABLE_ENTITY, "VALIDATION_FAILED", message);
  }

  async sweepOrphans() {
    const old = await this.storage.listOlderThan(NAMESPACE, ORPHAN_MIN_AGE_MS);
    if (!old.length) return 0;
    const used = new Set((await this.prisma.travellerDocument.findMany({ where: { storageKey: { in: old } }, select: { storageKey: true } })).map((r) => r.storageKey));
    const orphans = old.filter((key) => !used.has(key));
    for (const key of orphans) await this.storage.remove(key);
    if (orphans.length) this.logger.log(`Removed ${orphans.length} file(s) no document points to`);
    return orphans.length;
  }
}
