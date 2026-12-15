import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { DocumentUploadLink } from "@prisma/client";
import { MAX_TRAVELLER_DOCUMENT_BYTES, type PublicUploadChecklist, type PublicUploadLink, type UploadLinkCreateData, type UploadLinkInfo } from "@mashkoor/shared";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppConfig } from "../../../core/config/app-config.service";
import { FieldEncryptionService } from "../../../core/crypto/field-encryption.service";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { emails } from "../../../core/mail/templates";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { StorageService } from "../../../core/storage/storage.service";
import { ScannerUnavailableError, VirusScanService } from "../../../core/storage/virus-scan.service";
import { BookingsService } from "../../bookings/domain/bookings.service";
import { CompanyService } from "../../company/company.service";
import { itemStatus, sniffDocument } from "./checklist-rules";

const CODE_TTL_MS = 10 * 60_000;
const CODE_COOLDOWN_MS = 60_000;
const SESSION_TTL_MS = 30 * 60_000;
const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const NAMESPACE = "traveller-docs";
const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "document";
const travellerName = (t: { firstName: string; lastName: string | null }) => [t.firstName, t.lastName].filter(Boolean).join(" ");
const toDate = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00.000Z`) : null);

/**
 * The link a customer opens to send documents. It is upload-only: it never shows or returns a file, so a forwarded link leaks
 * nothing already sent. Opening it needs a code emailed to the customer (or a PIN staff pass on another way), after which a
 * 30-minute session lets them upload. Wrong codes lock it for 15 minutes, and staff can revoke or replace it at any time.
 */
@Injectable()
export class UploadLinkService {
  private readonly logger = new Logger("UploadLink");

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly fields: FieldEncryptionService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly scanner: VirusScanService,
    private readonly bookings: BookingsService,
    private readonly company: CompanyService,
  ) {}

  private mac(label: string, value: string) {
    return createHmac("sha256", this.config.get("TOKEN_PEPPER")).update(`${label}:${value}`).digest("hex");
  }
  private same(a: string, b: string) {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  }
  private urlFor(token: string) {
    return `${this.config.get("APP_URL").replace(/\/$/, "")}/u/${token}`;
  }
  private invalid(message: string, status = HttpStatus.UNPROCESSABLE_ENTITY) {
    return new AppError(status, "VALIDATION_FAILED", message);
  }

  // ─── Staff side ───────────────────────────────────────────────────────────

  async info(actor: RequestUser, bookingId: string): Promise<UploadLinkInfo> {
    await this.bookings.findAccessible(actor, bookingId, "read");
    const link = await this.prisma.documentUploadLink.findUnique({ where: { bookingId } });
    const email = await this.customerEmail(bookingId);
    if (!link) return { exists: false, url: null, verifyMode: null, expiresAt: null, revoked: false, expired: false, lastUsedAt: null, customerEmail: email };
    return { exists: true, url: this.urlFor(this.fields.decrypt(link.tokenEnc)), verifyMode: link.verifyMode, expiresAt: link.expiresAt.toISOString(), revoked: Boolean(link.revokedAt), expired: link.expiresAt < new Date(), lastUsedAt: link.lastUsedAt?.toISOString() ?? null, customerEmail: email };
  }

  /** Makes the booking's link, replacing any earlier one (which stops working at once). */
  async create(actor: RequestUser, bookingId: string, input: UploadLinkCreateData): Promise<UploadLinkInfo> {
    await this.bookings.findAccessible(actor, bookingId, "read");
    const hasList = await this.prisma.documentChecklist.count({ where: { bookingId, items: { some: {} } } });
    if (!hasList) throw AppError.conflict("Request some documents first, so there is something to upload");
    if (input.verifyMode === "EMAIL" && !(await this.customerEmail(bookingId))) throw AppError.conflict("This customer has no email address. Add one, or choose a PIN instead.");

    const token = randomBytes(32).toString("base64url");
    const pin = input.verifyMode === "PIN" ? String(randomInt(0, 1_000_000)).padStart(6, "0") : null;
    const data = {
      tokenHash: this.mac("link", token),
      tokenEnc: this.fields.encrypt(token),
      verifyMode: input.verifyMode,
      pinHash: null as string | null,
      codeHash: null, codeExpiresAt: null, codeSentAt: null, failedAttempts: 0, lockedUntil: null, revokedAt: null, lastUsedAt: null,
      expiresAt: new Date(Date.now() + input.validForDays * 86_400_000),
      createdById: actor.id,
    };
    const link = await this.prisma.documentUploadLink.upsert({ where: { bookingId }, create: { bookingId, ...data }, update: data });
    if (pin) await this.prisma.documentUploadLink.update({ where: { id: link.id }, data: { pinHash: this.mac(`pin:${link.id}`, pin) } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.link_created", entityType: "Booking", entityId: bookingId, after: { validForDays: input.validForDays, verifyMode: input.verifyMode } });
    return { ...(await this.info(actor, bookingId)), ...(pin ? { pin } : {}) };
  }

  async revoke(actor: RequestUser, bookingId: string) {
    await this.bookings.findAccessible(actor, bookingId, "read");
    await this.prisma.documentUploadLink.updateMany({ where: { bookingId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "documents.link_revoked", entityType: "Booking", entityId: bookingId });
  }

  async emailToCustomer(actor: RequestUser, bookingId: string): Promise<{ sent: boolean; reason?: string }> {
    const info = await this.info(actor, bookingId);
    if (!info.exists || info.revoked || info.expired || !info.url) throw AppError.conflict("There is no working link. Make a new one first.");
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { customer: { select: { fullName: true, email: true } } } });
    if (!booking.customer.email) return { sent: false, reason: "This customer has no email address on file" };
    await this.mail.send({
      ...emails.documentLink({ customerName: booking.customer.fullName, tripLabel: booking.refNo, url: info.url, expiresAt: new Date(info.expiresAt!), usesEmailCode: info.verifyMode === "EMAIL" }),
      to: booking.customer.email, toName: booking.customer.fullName, entityType: "Booking", entityId: bookingId,
    });
    return { sent: true };
  }

  // ─── The customer's side ──────────────────────────────────────────────────

  async open(token: string): Promise<PublicUploadLink> {
    const [link, profile] = await Promise.all([this.find(token), this.company.get()]);
    const base = { verifyMode: link?.verifyMode ?? ("EMAIL" as const), maskedEmail: null as string | null, companyName: profile.name };
    // An unknown link looks the same as a dead one: nothing to learn by guessing.
    if (!link || link.revokedAt) return { available: false, reason: "revoked", ...base };
    if (link.expiresAt < new Date()) return { available: false, reason: "expired", ...base };
    return { available: true, ...base, maskedEmail: link.verifyMode === "EMAIL" ? mask(await this.customerEmail(link.bookingId)) : null };
  }

  async sendCode(token: string) {
    const link = await this.usable(token);
    if (link.verifyMode !== "EMAIL") throw this.invalid("This link uses a PIN, not an emailed code");
    if (link.codeSentAt && Date.now() - link.codeSentAt.getTime() < CODE_COOLDOWN_MS) throw this.invalid("A code was just sent. Wait a minute before asking for another.", HttpStatus.TOO_MANY_REQUESTS);
    const email = await this.customerEmail(link.bookingId);
    if (!email) throw this.invalid("We have no email address for this booking. Please contact us.");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await this.prisma.documentUploadLink.update({ where: { id: link.id }, data: { codeHash: this.mac(`code:${link.id}`, code), codeExpiresAt: new Date(Date.now() + CODE_TTL_MS), codeSentAt: new Date() } });
    await this.mail.send({ ...emails.documentCode({ code }), to: email, entityType: "Booking", entityId: link.bookingId });
    return { sent: true, maskedEmail: mask(email) };
  }

  async verify(token: string, code: string): Promise<{ session: string; expiresAt: string }> {
    const link = await this.usable(token);
    const expected = link.verifyMode === "PIN" ? link.pinHash : link.codeExpiresAt && link.codeExpiresAt > new Date() ? link.codeHash : null;
    const ok = Boolean(expected) && this.same(expected!, this.mac(link.verifyMode === "PIN" ? `pin:${link.id}` : `code:${link.id}`, code));
    if (!ok) {
      const failed = link.failedAttempts + 1;
      await this.prisma.documentUploadLink.update({ where: { id: link.id }, data: failed >= MAX_FAILED ? { failedAttempts: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } : { failedAttempts: failed } });
      throw this.invalid(failed >= MAX_FAILED ? "Too many wrong codes. Try again in 15 minutes." : "That code is not right, or it has expired.", failed >= MAX_FAILED ? HttpStatus.TOO_MANY_REQUESTS : HttpStatus.UNPROCESSABLE_ENTITY);
    }
    await this.prisma.documentUploadLink.update({ where: { id: link.id }, data: { failedAttempts: 0, codeHash: null, codeExpiresAt: null, lastUsedAt: new Date() } });
    const exp = Date.now() + SESSION_TTL_MS;
    return { session: `${link.id}.${exp}.${this.mac("session", `${link.id}.${exp}`)}`, expiresAt: new Date(exp).toISOString() };
  }

  async checklist(token: string, session: string | undefined): Promise<PublicUploadChecklist> {
    const link = await this.authorised(token, session);
    const [booking, list, profile] = await Promise.all([
      this.prisma.booking.findUniqueOrThrow({ where: { id: link.bookingId }, select: { travelFrom: true, travelTo: true } }),
      this.prisma.documentChecklist.findUnique({ where: { bookingId: link.bookingId }, include: { items: { include: { document: true, traveler: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } }),
      this.company.get(),
    ]);
    const travellers = new Map<string, PublicUploadChecklist["travellers"][number]>();
    for (const item of list?.items ?? []) {
      const status = itemStatus(item.kind, item.document, booking);
      const entry = travellers.get(item.travelerId) ?? { id: item.travelerId, name: travellerName(item.traveler), items: [] };
      entry.items.push({ id: item.id, label: item.label, required: item.required, status, rejectReason: status === "REJECTED" ? item.document?.rejectReason ?? null : null, canUpload: status === "REQUESTED" || status === "REJECTED" || status === "EXPIRED" });
      travellers.set(item.travelerId, entry);
    }
    return { companyName: profile.name, dueDate: list?.dueDate ? list.dueDate.toISOString().slice(0, 10) : null, travellers: [...travellers.values()] };
  }

  async upload(token: string, session: string | undefined, meta: { itemId: string; expiresOn: string | null }, body: Buffer) {
    const link = await this.authorised(token, session);
    const item = await this.prisma.documentChecklistItem.findFirst({ where: { id: meta.itemId, checklist: { bookingId: link.bookingId } }, include: { document: true, traveler: true } });
    if (!item) throw AppError.notFound("Document line");
    const booking = await this.prisma.booking.findUniqueOrThrow({ where: { id: link.bookingId }, select: { refNo: true, travelFrom: true, travelTo: true, ownerId: true, customer: { select: { fullName: true } } } });
    const status = itemStatus(item.kind, item.document, booking);
    if (status === "UPLOADED" || status === "APPROVED") throw AppError.conflict("This document is already with us. Thank you.");
    if ((item.kind === "PASSPORT" || item.kind === "VISA") && !meta.expiresOn) throw this.invalid("Enter the date this document is valid until");

    if (body.length === 0) throw this.invalid("The file is empty");
    if (body.length > MAX_TRAVELLER_DOCUMENT_BYTES) throw this.invalid(`Files can be up to ${MAX_TRAVELLER_DOCUMENT_BYTES / 1024 / 1024} MB`);
    const mimeType = sniffDocument(body);
    if (!mimeType) throw this.invalid("Please send a PDF or a photo (JPEG, PNG, WebP or HEIC)");
    try {
      const scan = await this.scanner.scan(body);
      if (!scan.clean) {
        this.logger.warn(`Blocked an upload for booking ${booking.refNo}: ${scan.threat}`);
        await this.audit.record({ action: "documents.upload_blocked", entityType: "Booking", entityId: link.bookingId, after: { threat: scan.threat } });
        throw this.invalid("That file was stopped by our virus check. Please send a clean copy.");
      }
    } catch (error) {
      if (error instanceof ScannerUnavailableError) {
        this.logger.error(error.message);
        throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, "SCAN_UNAVAILABLE", "We can't accept uploads right now. Please try again in a little while, or send the file to our team directly.");
      }
      throw error;
    }

    const stored = await this.storage.save(NAMESPACE, body);
    try {
      await this.prisma.$transaction(async (tx) => {
        const doc = await tx.travellerDocument.create({
          data: { travelerId: item.travelerId, kind: item.kind, label: item.label, fileName: safeName(`${item.label}.${mimeType.split("/")[1]}`), mimeType, sizeBytes: stored.size, storageKey: stored.key, sha256: stored.sha256, expiresOn: toDate(meta.expiresOn), status: "UPLOADED" },
        });
        await tx.documentChecklistItem.update({ where: { id: item.id }, data: { documentId: doc.id } });
        // A rejected or expired file that nothing else uses is replaced, not left behind.
        if (item.document && item.document.status !== "APPROVED" && !(await tx.documentChecklistItem.count({ where: { documentId: item.document.id } }))) {
          await tx.travellerDocument.delete({ where: { id: item.document.id } });
          await this.storage.remove(item.document.storageKey).catch(() => undefined);
        }
        await this.audit.record({ action: "documents.customer_uploaded", entityType: "Traveler", entityId: item.travelerId, after: { documentId: doc.id, kind: item.kind } }, tx);
      });
    } catch (error) {
      await this.storage.remove(stored.key).catch(() => undefined);
      throw error;
    }
    await this.prisma.documentUploadLink.update({ where: { id: link.id }, data: { lastUsedAt: new Date() } });
    void this.tellStaff(link.bookingId, booking).catch((error) => this.logger.warn(`Could not tell staff about an upload: ${error instanceof Error ? error.message : error}`));
    return { received: true };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private find(token: string) {
    return this.prisma.documentUploadLink.findUnique({ where: { tokenHash: this.mac("link", token) } });
  }

  private async usable(token: string): Promise<DocumentUploadLink> {
    const link = await this.find(token);
    if (!link || link.revokedAt || link.expiresAt < new Date()) throw AppError.notFound("Link");
    if (link.lockedUntil && link.lockedUntil > new Date()) throw this.invalid("Too many wrong codes. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    return link;
  }

  private async authorised(token: string, session: string | undefined): Promise<DocumentUploadLink> {
    const link = await this.usable(token);
    const [id, exp, sig] = (session ?? "").split(".");
    const good = id === link.id && Number(exp) > Date.now() && Boolean(sig) && this.same(sig!, this.mac("session", `${id}.${exp}`));
    if (!good) throw new AppError(HttpStatus.UNAUTHORIZED, "SESSION_EXPIRED", "Please enter your code again to continue.");
    return link;
  }

  private async customerEmail(bookingId: string) {
    const booking = await this.prisma.booking.findUnique({ where: { id: bookingId }, select: { customer: { select: { email: true } } } });
    return booking?.customer.email ?? null;
  }

  private async tellStaff(bookingId: string, booking: { refNo: string; ownerId: string | null; customer: { fullName: string } }) {
    const day = new Date().toISOString().slice(0, 10);
    const count = await this.prisma.travellerDocument.count({ where: { status: "UPLOADED", items: { some: { checklist: { bookingId } } } } });
    const message = { ...emails.documentsUploaded({ customerName: booking.customer.fullName, refNo: booking.refNo, count, url: `${this.config.get("APP_URL")}/admin/bookings/${bookingId}` }), entityType: "Booking", entityId: bookingId };
    // One email a day per booking, however many files arrive.
    const owner = booking.ownerId ? await this.prisma.user.findFirst({ where: { id: booking.ownerId, type: "STAFF", status: "ACTIVE" }, select: { name: true, email: true } }) : null;
    if (owner) await this.mail.send({ ...message, to: owner.email, toName: owner.name, dedupeKey: `documents-uploaded:${bookingId}:${day}:${owner.email}` });
    else await this.mail.sendToStaff(["OPS_MANAGER", "VISA_DOCS"], () => ({ ...message, dedupeKey: undefined }));
  }
}

const mask = (email: string | null) => (email ? email.replace(/^(.).*(@.*)$/, "$1•••$2") : null);
