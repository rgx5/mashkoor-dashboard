import { Injectable, Logger } from "@nestjs/common";
import { subject } from "@casl/ability";
import { currentReminderStep, daysBetween, istYmd, nextReminderStep, reminderSteps, type InvoiceReminderInfo, type ReminderStage } from "@mashkoor/shared";
import { toDateOnly } from "../../../common/serialize";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppConfig } from "../../../core/config/app-config.service";
import { AppError } from "../../../core/http/app-error";
import { MailService } from "../../../core/mail/mail.service";
import { emails, type BankDetails } from "../../../core/mail/templates";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { CompanyService } from "../../company/company.service";
import { GatewayConfigService } from "../../payments/gateway/gateway-config.service";
import { PaymentLinksService } from "../../payments/domain/payment-links.service";
import { balanceOf, netOf, paidOf } from "./invoice-math";
import { InvoiceLinkService } from "./invoice-links.service";

const PAUSED_KEY = "invoices.remindersPaused";
const HOUR = 3600_000;
/** Reminders by hand are rate-limited so a double-click (or two people) can't send the customer the same nag twice. */
const MANUAL_COOLDOWN_HOURS = 6;
const AUTO_KEY = (invoiceId: string, offset: number) => `invoice-reminder:${invoiceId}:${offset}`;
const MANUAL_KEY = (invoiceId: string, at: number) => `invoice-reminder-manual:${invoiceId}:${at}`;

/** An invoice with just what an email about it needs. */
export interface InvoiceForEmail {
  id: string;
  refNo: string;
  bookingId: string;
  bookingRef: string;
  customerName: string;
  customerEmail: string | null;
  total: number;
  paid: number;
  balance: number;
  dueDate: string | null;
  notes: string | null;
  lines: { description: string; quantity: number; unitPrice: number }[];
}

/**
 * Chasing unpaid invoices, and emailing them in the first place.
 *
 * Reminders follow the schedule in Company profile (days relative to the due date). Only invoices that have been emailed to the
 * customer are chased, and only the one reminder that is "current" today is ever sent — so downtime can't cause a burst. What has
 * been sent is remembered by the notification log's de-duplication key, so running the job as often as you like sends each once.
 */
@Injectable()
export class InvoiceRemindersService {
  private readonly logger = new Logger("InvoiceReminders");

  constructor(
    private readonly prisma: PrismaService,
    private readonly abilities: AbilityFactory,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    private readonly mail: MailService,
    private readonly company: CompanyService,
    private readonly links: PaymentLinksService,
    private readonly gateways: GatewayConfigService,
    private readonly signer: InvoiceLinkService,
  ) {}

  // ─── The invoice email itself ─────────────────────────────────────────────

  /** Emails the customer the invoice: a summary, a pay-online button when online payment is available, bank / UPI details, and a PDF link. */
  async sendInvoiceEmail(inv: InvoiceForEmail): Promise<{ sent: boolean; reason?: string; payLink: boolean }> {
    if (!inv.customerEmail) return { sent: false, reason: "This customer has no email address on file", payLink: false };
    const [payUrl, bank] = await Promise.all([this.payUrl(inv), this.bankDetails()]);
    await this.mail.send({
      ...emails.invoice({
        customerName: inv.customerName,
        invoiceRef: inv.refNo,
        bookingRef: inv.bookingRef,
        total: inv.total,
        paid: inv.paid,
        balance: inv.balance,
        dueDate: inv.dueDate,
        payUrl,
        pdfUrl: this.signer.pdfUrl(inv.id),
        summary: inv.lines.slice(0, 8).map((l) => `• ${l.description} — ${l.quantity} × Rs. ${l.unitPrice.toLocaleString("en-IN")}`).concat(inv.lines.length > 8 ? [`…and ${inv.lines.length - 8} more`] : []),
        notes: inv.notes,
        bank,
      }),
      to: inv.customerEmail,
      toName: inv.customerName,
      entityType: "Invoice",
      entityId: inv.id,
    });
    return { sent: true, payLink: payUrl !== null };
  }

  // ─── Automatic reminders (run by the scheduled job) ───────────────────────

  /** Sends today's reminder for every invoice that is due one. Returns what it looked at and what it sent. */
  async sendDue(today = istYmd()): Promise<{ considered: number; sent: number }> {
    const profile = await this.company.get();
    const { enabled, offsets } = profile.invoiceReminders;
    if (!enabled) return { considered: 0, sent: 0 };

    const paused = new Set(await this.pausedIds());
    // Offsets run from 30 days before to 90 after the due date, so nothing outside this window can have a current reminder.
    const from = new Date(`${today}T00:00:00.000Z`);
    const invoices = await this.prisma.invoice.findMany({
      where: { status: "ISSUED", sentAt: { not: null }, dueDate: { gte: new Date(from.getTime() - 91 * 24 * HOUR), lte: new Date(from.getTime() + 31 * 24 * HOUR) } },
      include: { customer: { select: { fullName: true, email: true } }, booking: { select: { refNo: true } }, creditNotes: { where: { status: "ISSUED" }, select: { status: true, total: true } }, payments: { where: { status: "VERIFIED" }, select: { status: true, direction: true, amount: true } } },
    });

    let sent = 0;
    for (const invoice of invoices) {
      try {
        if (paused.has(invoice.id) || !invoice.customer.email) continue;
        const balance = balanceOf(invoice, paidOf(invoice.payments));
        if (balance <= 0) continue;
        const dueDate = toDateOnly(invoice.dueDate)!;
        const step = currentReminderStep(reminderSteps(dueDate, istYmd(invoice.sentAt!), offsets), today);
        if (!step) continue;
        const dedupeKey = AUTO_KEY(invoice.id, step.offset);
        if (await this.prisma.notificationLog.findUnique({ where: { dedupeKey }, select: { id: true } })) continue; // already sent

        await this.deliverReminder(
          { id: invoice.id, refNo: invoice.refNo, bookingId: invoice.bookingId, bookingRef: invoice.booking.refNo, customerName: invoice.customer.fullName, customerEmail: invoice.customer.email, total: netOf(invoice), paid: netOf(invoice) - balance, balance, dueDate, notes: null, lines: [] },
          step.stage,
          today,
          dedupeKey,
        );
        sent++;
      } catch (error) {
        this.logger.error(`Reminder for invoice ${invoice.refNo} failed: ${error instanceof Error ? error.message : error}`);
      }
    }
    if (sent > 0) this.logger.log(`Sent ${sent} invoice reminder(s)`);
    return { considered: invoices.length, sent };
  }

  private async deliverReminder(inv: InvoiceForEmail, stage: Exclude<ReminderStage, "MANUAL">, today: string, dedupeKey: string) {
    const [payUrl, bank] = await Promise.all([this.payUrl(inv), this.bankDetails()]);
    await this.mail.send({
      ...emails.invoiceReminder({
        customerName: inv.customerName,
        invoiceRef: inv.refNo,
        bookingRef: inv.bookingRef,
        total: inv.total,
        balance: inv.balance,
        dueDate: inv.dueDate!,
        daysFromDue: daysBetween(inv.dueDate!, today),
        stage,
        payUrl,
        pdfUrl: this.signer.pdfUrl(inv.id),
        bank,
      }),
      to: inv.customerEmail!,
      toName: inv.customerName,
      event: "invoice.reminder",
      dedupeKey,
      entityType: "Invoice",
      entityId: inv.id,
    });
    await this.audit.record({ action: "invoice.reminder_sent", entityType: "Invoice", entityId: inv.id, after: { stage, balance: inv.balance } });
  }

  // ─── By hand ──────────────────────────────────────────────────────────────

  /** "Send reminder now" from the invoice page. */
  async sendNow(actor: RequestUser, invoiceId: string): Promise<{ sent: boolean; payLink: boolean }> {
    const invoice = await this.loadForStaff(actor, invoiceId);
    if (invoice.status !== "ISSUED") throw AppError.conflict("This invoice has been cancelled");
    const balance = balanceOf(invoice, paidOf(invoice.payments));
    if (balance <= 0) throw AppError.conflict("Nothing is owing on this invoice");
    if (!invoice.customer.email) throw AppError.conflict("This customer has no email address on file");
    if (!invoice.dueDate) throw AppError.conflict("Set a due date on the invoice first, so the reminder can say when it is due");

    const recent = await this.prisma.notificationLog.findFirst({ where: { entityType: "Invoice", entityId: invoiceId, event: "invoice.reminder", createdAt: { gt: new Date(Date.now() - MANUAL_COOLDOWN_HOURS * HOUR) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    if (recent) {
      const minutes = Math.max(1, Math.round((Date.now() - recent.createdAt.getTime()) / 60_000));
      throw AppError.conflict(`A reminder went to this customer ${minutes} minute${minutes === 1 ? "" : "s"} ago. Please wait before sending another.`);
    }

    const today = istYmd();
    const dueDate = toDateOnly(invoice.dueDate)!;
    const from = daysBetween(dueDate, today);
    const stage = from < 0 ? "UPCOMING" : from === 0 ? "DUE_TODAY" : "OVERDUE";
    await this.deliverReminder(
      { id: invoice.id, refNo: invoice.refNo, bookingId: invoice.bookingId, bookingRef: invoice.booking.refNo, customerName: invoice.customer.fullName, customerEmail: invoice.customer.email, total: netOf(invoice), paid: netOf(invoice) - balance, balance, dueDate, notes: null, lines: [] },
      stage,
      today,
      MANUAL_KEY(invoice.id, Date.now()),
    );
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.reminder_sent_by_hand", entityType: "Invoice", entityId: invoiceId });
    return { sent: true, payLink: (await this.gateways.activeName()) !== null };
  }

  async pause(actor: RequestUser, invoiceId: string): Promise<InvoiceReminderInfo> {
    await this.loadForStaff(actor, invoiceId);
    const ids = new Set(await this.pausedIds());
    ids.add(invoiceId);
    await this.savePaused([...ids], actor.id);
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.reminders_paused", entityType: "Invoice", entityId: invoiceId });
    return this.info(actor, invoiceId);
  }

  async resume(actor: RequestUser, invoiceId: string): Promise<InvoiceReminderInfo> {
    await this.loadForStaff(actor, invoiceId);
    const ids = new Set(await this.pausedIds());
    ids.delete(invoiceId);
    await this.savePaused([...ids], actor.id);
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "invoice.reminders_resumed", entityType: "Invoice", entityId: invoiceId });
    return this.info(actor, invoiceId);
  }

  // ─── What staff see ───────────────────────────────────────────────────────

  async info(actor: RequestUser, invoiceId: string): Promise<InvoiceReminderInfo> {
    const invoice = await this.loadForStaff(actor, invoiceId, "read");
    const profile = await this.company.get();
    const { enabled, offsets } = profile.invoiceReminders;
    const paused = (await this.pausedIds()).includes(invoiceId);
    const today = istYmd();

    const logs = await this.prisma.notificationLog.findMany({ where: { entityType: "Invoice", entityId: invoiceId, event: "invoice.reminder" }, orderBy: { createdAt: "asc" }, select: { createdAt: true, dedupeKey: true } });
    const dueDate = toDateOnly(invoice.dueDate);
    const steps = dueDate && invoice.sentAt ? reminderSteps(dueDate, istYmd(invoice.sentAt), offsets) : [];
    const sent = logs.map((log) => {
      const offset = log.dedupeKey?.startsWith(`invoice-reminder:${invoiceId}:`) ? Number(log.dedupeKey.split(":")[2]) : null;
      const stage: ReminderStage = offset === null ? "MANUAL" : (steps.find((s) => s.offset === offset)?.stage ?? "OVERDUE");
      return { at: log.createdAt.toISOString(), stage, offset };
    });

    const balance = balanceOf(invoice, paidOf(invoice.payments));
    const blockedReason = !enabled
      ? "Reminders are switched off in Company profile."
      : invoice.status !== "ISSUED"
        ? "This invoice is cancelled."
        : balance <= 0
          ? "Nothing is owing on this invoice."
          : !invoice.sentAt
            ? "Send the invoice to the customer first — reminders start after that."
            : !dueDate
              ? "Add a due date to the invoice to get reminders."
              : !invoice.customer.email
                ? "This customer has no email address on file."
                : null;

    let next: InvoiceReminderInfo["next"] = null;
    if (!blockedReason && !paused) {
      const current = currentReminderStep(steps, today);
      const upcoming = current && !sent.some((s) => s.offset === current.offset) ? current : nextReminderStep(steps, today);
      next = upcoming ? { date: upcoming.date, stage: upcoming.stage } : null;
    }
    return { enabled, paused, blockedReason, sent, next };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async loadForStaff(actor: RequestUser, invoiceId: string, action: "read" | "update" = "update") {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      include: { customer: { select: { fullName: true, email: true } }, booking: { select: { refNo: true } }, creditNotes: { where: { status: "ISSUED" }, select: { status: true, total: true } }, payments: { where: { status: "VERIFIED" }, select: { status: true, direction: true, amount: true } } },
    });
    if (!invoice) throw AppError.notFound("Invoice");
    if (!this.abilities.forUser(actor).can(action, subject("Invoice", invoice))) throw AppError.forbidden();
    return invoice;
  }

  /** A pay-online link for what is owing on this invoice, or null when no gateway is connected (the email then shows bank / UPI details instead). */
  private async payUrl(inv: Pick<InvoiceForEmail, "bookingId" | "refNo" | "balance">): Promise<string | null> {
    if (inv.balance <= 0 || !(await this.gateways.activeName())) return null;
    try {
      return (await this.links.createSystemLink(inv.bookingId, { amount: inv.balance, note: `Invoice ${inv.refNo}` }))?.url ?? null;
    } catch (error) {
      this.logger.warn(`Couldn't make a pay link for invoice ${inv.refNo}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  }

  private async bankDetails(): Promise<BankDetails | null> {
    const profile = await this.company.get();
    const bank: BankDetails = { ...profile.bank, upiId: profile.upiId };
    return Object.values(bank).some(Boolean) ? bank : null;
  }

  private async pausedIds(): Promise<string[]> {
    const row = await this.prisma.setting.findUnique({ where: { key: PAUSED_KEY } });
    return Array.isArray(row?.value) ? (row.value as string[]) : [];
  }

  private async savePaused(ids: string[], actorId: string) {
    await this.prisma.setting.upsert({ where: { key: PAUSED_KEY }, create: { key: PAUSED_KEY, value: ids, updatedById: actorId }, update: { value: ids, updatedById: actorId } });
  }
}
