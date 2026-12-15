import { createHash, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { companyProfileSchema, type SetupAdminInput, setupAdminSchema, type SetupChecklist, type SetupStatus } from "@mashkoor/shared";
import { AuditService } from "../../core/audit/audit.service";
import { hashPassword } from "../../core/auth/crypto";
import type { RequestUser } from "../../core/auth/request-user";
import { AppConfig } from "../../core/config/app-config.service";
import { AppError } from "../../core/http/app-error";
import { MailService } from "../../core/mail/mail.service";
import { PrismaService } from "../../core/prisma/prisma.service";

const DISMISSED_KEY = "setup.checklistDismissed";
/** Arbitrary constant: two simultaneous first-run requests take the same lock, so only one can create the admin. */
const SETUP_LOCK = 7_312_001;

const sameSecret = (given: string, expected: string) => timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(expected).digest());

/** First-run setup: creating the first Super Admin, and the "Getting started" checklist that follows it. */
@Injectable()
export class SetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly mail: MailService,
  ) {}

  async status(): Promise<SetupStatus> {
    const staff = await this.prisma.user.count({ where: { type: "STAFF" } });
    const token = this.config.get("SETUP_TOKEN");
    return { needsSetup: staff === 0, tokenRequired: Boolean(token), available: !this.config.isProduction || Boolean(token) };
  }

  /** Creates the first Super Admin. Refused once any staff account exists, so a finished install can never be taken over through here. */
  async createFirstAdmin(raw: SetupAdminInput): Promise<{ email: string }> {
    const input = setupAdminSchema.parse(raw);
    const status = await this.status();
    if (!status.available) throw AppError.forbidden("First-run setup is switched off on this server. Ask whoever installed it to set SETUP_TOKEN, or create the admin from the command line.");
    if (!status.needsSetup) throw AppError.conflict("Setup has already been completed. Sign in instead.");

    const expected = this.config.get("SETUP_TOKEN");
    if (expected && !(input.setupToken && sameSecret(input.setupToken, expected))) throw AppError.forbidden("That setup code isn't right. It's the SETUP_TOKEN set on the server.");

    const passwordHash = await hashPassword(input.password);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`;
      if ((await tx.user.count({ where: { type: "STAFF" } })) > 0) throw AppError.conflict("Setup has already been completed. Sign in instead.");
      return tx.user.create({ data: { type: "STAFF", role: "SUPER_ADMIN", name: input.name, email: input.email, passwordHash, status: "ACTIVE" } });
    });
    await this.audit.record({ actorId: created.id, portal: "admin", action: "setup.admin_created", entityType: "User", entityId: created.id, after: { email: created.email } });
    return { email: created.email };
  }

  /** What is still left to set up, worked out from the data itself, so it stays right however things were done. */
  async checklist(): Promise<SetupChecklist> {
    const [profileRow, dismissed, staff, customers, itineraries] = await Promise.all([
      this.prisma.setting.findUnique({ where: { key: "company.profile" } }),
      this.prisma.setting.findUnique({ where: { key: DISMISSED_KEY } }),
      this.prisma.user.count({ where: { type: "STAFF" } }),
      this.prisma.customer.count(),
      this.prisma.itinerary.count(),
    ]);
    const parsed = companyProfileSchema.safeParse({ name: "Your Travel Agency", ...((profileRow?.value as object) ?? {}) });
    const profile = parsed.success ? parsed.data : null;
    const mail = this.mail.status();

    const items = [
      { id: "company", label: "Add your company details", hint: "Name, address, phone and GSTIN print on every quotation and invoice.", done: Boolean(profile && (profile.address || profile.phones.length > 0 || profile.gstin)), href: "/admin/company-profile" },
      { id: "brand", label: "Add your logo", hint: "It prints on quotations and invoices.", done: Boolean(profile?.logoDataUrl), href: "/admin/company-profile" },
      { id: "team", label: "Invite your team", hint: "Give agents, accountants and operations staff their own sign-in.", done: staff > 1, href: "/admin/users" },
      { id: "email", label: "Set up email sending", hint: "Invites, quotations and receipts are emailed from here.", done: mail.configured && mail.provider !== "console", href: "/admin/notifications" },
      { id: "import", label: "Bring in your customers", hint: "Import them from Excel or CSV, or add them one by one.", done: customers > 0, href: "/admin/import" },
      { id: "quote", label: "Create your first quotation", hint: "Build a priced itinerary and share it with a customer.", done: itineraries > 0, href: "/admin/quotations" },
    ];
    return { items, complete: items.every((i) => i.done), dismissed: dismissed?.value === true };
  }

  async dismissChecklist(actor: RequestUser): Promise<void> {
    await this.prisma.setting.upsert({ where: { key: DISMISSED_KEY }, create: { key: DISMISSED_KEY, value: true, updatedById: actor.id }, update: { value: true, updatedById: actor.id } });
  }
}
