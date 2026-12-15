import { OPEN_LEAD_STAGES, type AutomationConfig, type AutomationRuleKey } from "@mashkoor/shared";
import type { AppConfig } from "../../core/config/app-config.service";
import type { MailService } from "../../core/mail/mail.service";
import { emails } from "../../core/mail/templates";
import { itemStatus } from "../traveller-docs/domain/checklist-rules";
import type { PrismaService } from "../../core/prisma/prisma.service";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A rule looks at no more than this many records in one pass; the rest are picked up on the next pass. */
const BATCH = 200;

export interface RuleContext {
  prisma: PrismaService;
  mail: MailService;
  config: AppConfig;
  now: Date;
  cfg: AutomationConfig;
  /** Reads a stored link back into text (the upload link is kept encrypted so it can be resent). */
  decrypt?: (stored: string) => string;
}

/** One thing a rule would do for one record. A rule returns these without doing anything; the engine decides whether to act. */
export interface Candidate {
  entityType: "Itinerary" | "Lead" | "PaymentLink" | "Booking";
  entityId: string;
  /** "QT-12 · Asha Patil": how the log names it. */
  label: string;
  /** How the rule remembers it has already done this, so it never repeats. */
  dedupeKey: string;
  /** Set when a customer is contacted, for the one-message-a-day limit. */
  customerKey?: string;
  /** Why it will be skipped this time (nothing to send to, no owner, …). */
  skipReason?: string;
  kind: "SENT" | "TASK";
  /** What acting means, in words, shown in a preview. */
  describe: string;
  act: () => Promise<string | void>;
}

const num = (cfg: AutomationConfig, key: string) => Number(cfg[key]);
const adminUrl = (ctx: RuleContext, path: string) => `${ctx.config.get("APP_URL").replace(/\/$/, "")}/admin/${path}`;
const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Who a quotation is for: its customer, else the lead's contact. */
async function recipientOf(ctx: RuleContext, i: { customerId: string | null; leadId: string | null }) {
  if (i.customerId) {
    const c = await ctx.prisma.customer.findUnique({ where: { id: i.customerId }, select: { fullName: true, email: true, whatsappOptIn: true } });
    return c ? { name: c.fullName, email: c.email, key: `c:${i.customerId}` } : null;
  }
  if (i.leadId) {
    const l = await ctx.prisma.lead.findUnique({ where: { id: i.leadId }, select: { contactName: true, email: true } });
    return l ? { name: l.contactName, email: l.email, key: `l:${i.leadId}` } : null;
  }
  return null;
}

async function createTask(ctx: RuleContext, t: { assigneeId: string; title: string; description: string; dueAt: Date; leadId?: string | null; customerId?: string | null; priority?: "HOT" | "WARM" | "COLD" }) {
  await ctx.prisma.task.create({ data: { title: t.title, description: t.description, dueAt: t.dueAt, priority: t.priority ?? "HOT", assigneeId: t.assigneeId, leadId: t.leadId ?? null, customerId: t.customerId ?? null } });
}

const owner = (ctx: RuleContext, id: string | null) => (id ? ctx.prisma.user.findFirst({ where: { id, type: "STAFF", status: "ACTIVE" }, select: { id: true, name: true, email: true } }) : null);

// ─── Rules ──────────────────────────────────────────────────────────────────

async function depositReminder(ctx: RuleContext): Promise<Candidate[]> {
  const { now, cfg, prisma } = ctx;
  const first = num(cfg, "firstAfterHours");
  const last = num(cfg, "finalBeforeExpiryHours");
  const out: Candidate[] = [];

  // Waiting to be paid: a first reminder some hours after the link was made, a last one shortly before it expires.
  const waiting = await prisma.paymentLink.findMany({ where: { itineraryId: { not: null }, status: "ACTIVE", expiresAt: { gt: now } }, orderBy: { createdAt: "asc" }, take: BATCH });
  // Expired without payment (looked at by date, so a preview needs no job to have marked it first).
  const expired = cfg.ownerOnExpiry ? await prisma.paymentLink.findMany({ where: { itineraryId: { not: null }, status: { in: ["ACTIVE", "EXPIRED"] }, expiresAt: { lte: now, gte: new Date(now.getTime() - 3 * DAY) } }, take: BATCH }) : [];
  const ids = [...new Set([...waiting, ...expired].map((l) => l.itineraryId!))];
  if (ids.length === 0) return out;
  const itineraries = new Map((await prisma.itinerary.findMany({ where: { id: { in: ids } }, select: { id: true, refNo: true, title: true, customerId: true, leadId: true, ownerId: true, archivedAt: true, totalPrice: true } })).map((i) => [i.id, i]));
  const paid = new Set((await prisma.paymentLink.findMany({ where: { itineraryId: { in: ids }, status: "PAID" }, select: { itineraryId: true } })).map((l) => l.itineraryId));

  for (const link of waiting) {
    const it = itineraries.get(link.itineraryId!);
    if (!it) continue;
    const untilExpiry = link.expiresAt.getTime() - now.getTime();
    const age = now.getTime() - link.createdAt.getTime();
    const kind = last > 0 && untilExpiry <= last * HOUR ? "last" : first > 0 && age >= first * HOUR ? "first" : null;
    if (!kind) continue;
    const to = await recipientOf(ctx, it);
    const label = `${it.refNo} · ${to?.name ?? "customer"} · ${inr(link.amount)}`;
    out.push({
      entityType: "PaymentLink",
      entityId: link.id,
      label,
      dedupeKey: `${kind}:${link.id}`,
      customerKey: to?.key,
      kind: "SENT",
      describe: `Email ${to?.email ?? "(no address)"} the ${kind === "last" ? "last" : "first"} reminder to pay ${inr(link.amount)}`,
      skipReason: it.archivedAt ? "The quotation is archived" : paid.has(it.id) ? "A deposit for this quotation has already been paid" : !to?.email ? "No email address on file" : undefined,
      act: async () => {
        await ctx.mail.send({
          ...emails.depositReminder({ customerName: to!.name, title: it.title, amount: link.amount, payUrl: `${ctx.config.get("APP_URL").replace(/\/$/, "")}/pay/${link.token}`, expiresAt: link.expiresAt, last: kind === "last" }),
          to: to!.email!,
          toName: to!.name,
          dedupeKey: `auto:deposit_reminder:${kind}:${link.id}`,
          entityType: "PaymentLink",
          entityId: link.id,
        });
        return `Emailed ${to!.email}`;
      },
    });
  }

  for (const link of expired) {
    const it = itineraries.get(link.itineraryId!);
    // Only when nothing is waiting or paid any more: a newer link or a payment means the owner needn't chase.
    if (!it || paid.has(it.id) || waiting.some((w) => w.itineraryId === it.id)) continue;
    const to = await recipientOf(ctx, it);
    out.push({
      entityType: "PaymentLink",
      entityId: link.id,
      label: `${it.refNo} · ${to?.name ?? "customer"} · ${inr(link.amount)}`,
      dedupeKey: `expired:${link.id}`,
      kind: "TASK",
      describe: "Create a task for the owner: the deposit link expired unpaid",
      skipReason: it.archivedAt ? "The quotation is archived" : !it.ownerId ? "The quotation has no owner to give the task to" : undefined,
      act: async () => {
        const o = await owner(ctx, it.ownerId);
        if (!o) throw new Error("The owner is no longer an active staff member");
        await createTask(ctx, { assigneeId: o.id, title: `Deposit not paid: ${it.refNo} (${to?.name ?? "customer"})`, description: `The ${inr(link.amount)} deposit link for ${it.title} expired unpaid. Call the customer, or create a fresh deposit link from the quotation.`, dueAt: new Date(now.getTime() + 4 * HOUR), leadId: it.leadId, customerId: it.customerId });
        return `Task created for ${o.name}`;
      },
    });
  }
  return out;
}

async function proposalNudge(ctx: RuleContext): Promise<Candidate[]> {
  const { now, cfg, prisma } = ctx;
  const rows = await prisma.itinerary.findMany({
    where: {
      status: "SHARED",
      isTemplate: false,
      archivedAt: null,
      declinedAt: null,
      changesRequestedAt: null,
      shareToken: { not: null },
      sharedAt: { lte: new Date(now.getTime() - num(cfg, "afterDays") * DAY) },
      OR: [{ validUntil: null }, { validUntil: { gt: now } }],
      ...(cfg.onlyIfOpened ? { viewCount: { gt: 0 } } : {}),
    },
    orderBy: { sharedAt: "asc" },
    take: BATCH,
  });
  const out: Candidate[] = [];
  for (const i of rows) {
    const to = await recipientOf(ctx, i);
    const o = await owner(ctx, i.ownerId);
    out.push({
      entityType: "Itinerary",
      entityId: i.id,
      label: `${i.refNo} · ${to?.name ?? "customer"}`,
      // Sharing again starts a new cycle, so the share time is part of the key.
      dedupeKey: `nudge:${i.id}:${i.sharedAt!.getTime()}`,
      customerKey: to?.key,
      kind: "SENT",
      describe: `Email ${to?.email ?? "(no address)"} a reminder about "${i.title}"`,
      skipReason: !to?.email ? "No email address on file" : undefined,
      act: async () => {
        await ctx.mail.send({
          ...emails.proposalNudge({ customerName: to!.name, title: i.title, url: `${ctx.config.get("APP_URL").replace(/\/$/, "")}/i/${i.shareToken}`, validUntil: i.validUntil, agentName: o?.name ?? null }),
          to: to!.email!,
          toName: to!.name,
          dedupeKey: `auto:proposal_nudge:${i.id}:${i.sharedAt!.getTime()}`,
          entityType: "Itinerary",
          entityId: i.id,
        });
        return `Emailed ${to!.email}`;
      },
    });
  }
  return out;
}

async function proposalExpiring(ctx: RuleContext): Promise<Candidate[]> {
  const { now, cfg, prisma } = ctx;
  const notify = String(cfg.notify);
  const rows = await prisma.itinerary.findMany({
    where: { status: "SHARED", isTemplate: false, archivedAt: null, declinedAt: null, validUntil: { gt: now, lte: new Date(now.getTime() + num(cfg, "hoursBefore") * HOUR) } },
    orderBy: { validUntil: "asc" },
    take: BATCH,
  });
  const out: Candidate[] = [];
  for (const i of rows) {
    const to = await recipientOf(ctx, i);
    out.push({
      entityType: "Itinerary",
      entityId: i.id,
      label: `${i.refNo} · ${to?.name ?? "customer"}`,
      dedupeKey: `exp:${i.id}:${i.validUntil!.getTime()}`,
      kind: notify === "email" ? "SENT" : "TASK",
      describe: `${notify === "email" ? "Email" : notify === "both" ? "Create a task for and email" : "Create a task for"} the owner: the link expires soon`,
      skipReason: !i.ownerId ? "The quotation has no owner to tell" : undefined,
      act: async () => {
        const o = await owner(ctx, i.ownerId);
        if (!o) throw new Error("The owner is no longer an active staff member");
        const parts: string[] = [];
        if (notify === "task" || notify === "both") {
          await createTask(ctx, { assigneeId: o.id, title: `Proposal expires soon: ${i.refNo} (${to?.name ?? "customer"})`, description: `${i.title}: the customer's link stops working soon and they haven't answered. Extend it, or call them.`, dueAt: new Date(now.getTime() + 2 * HOUR), leadId: i.leadId, customerId: i.customerId, priority: "WARM" });
          parts.push(`task for ${o.name}`);
        }
        if (notify === "email" || notify === "both") {
          await ctx.mail.send({ ...emails.proposalExpiring({ title: i.title, customerName: to?.name ?? "The customer", expiresAt: i.validUntil!, url: adminUrl(ctx, `itineraries/${i.id}`) }), to: o.email, toName: o.name, entityType: "Itinerary", entityId: i.id });
          parts.push(`email to ${o.email}`);
        }
        return parts.join(" and ");
      },
    });
  }
  return out;
}

async function leadNoContact(ctx: RuleContext): Promise<Candidate[]> {
  const { now, cfg, prisma } = ctx;
  const notify = String(cfg.notify);
  const rows = await prisma.lead.findMany({ where: { stage: "NEW", lastContactedAt: null, createdAt: { lte: new Date(now.getTime() - num(cfg, "afterHours") * HOUR) } }, orderBy: { createdAt: "asc" }, take: BATCH });
  const out: Candidate[] = [];
  for (const l of rows) {
    const o = await owner(ctx, l.ownerId);
    // Tasks need someone to own them; a lead with nobody goes to the ops managers by email whatever was chosen.
    const mode = o ? notify : "email";
    out.push({
      entityType: "Lead",
      entityId: l.id,
      label: `${l.refNo} · ${l.contactName}`,
      dedupeKey: `nocontact:${l.id}`,
      kind: mode === "email" ? "SENT" : "TASK",
      describe: o ? `${mode === "email" ? "Email" : mode === "both" ? "Create a task for and email" : "Create a task for"} ${o.name}: nobody has contacted this lead` : "Email the ops managers: this lead has no owner and no first contact",
      act: async () => {
        const message = emails.leadUncontacted({ contactName: l.contactName, refNo: l.refNo, hours: num(cfg, "afterHours"), url: adminUrl(ctx, `leads/${l.id}`), unowned: !o });
        const parts: string[] = [];
        if (o && (mode === "task" || mode === "both")) {
          await createTask(ctx, { assigneeId: o.id, title: `Contact new lead: ${l.contactName} (${l.refNo})`, description: `This lead came in ${num(cfg, "afterHours")}+ hours ago and nobody has contacted them yet.`, dueAt: new Date(now.getTime() + HOUR), leadId: l.id, customerId: l.customerId });
          parts.push(`task for ${o.name}`);
        }
        if (!o) {
          await ctx.mail.sendToStaff(["OPS_MANAGER", "SUPER_ADMIN"], () => ({ ...message, entityType: "Lead", entityId: l.id }));
          parts.push("email to the ops managers");
        } else if (mode === "email" || mode === "both") {
          await ctx.mail.send({ ...message, to: o.email, toName: o.name, entityType: "Lead", entityId: l.id });
          parts.push(`email to ${o.email}`);
        }
        return parts.join(" and ");
      },
    });
  }
  return out;
}

async function leadStale(ctx: RuleContext): Promise<Candidate[]> {
  const { now, cfg, prisma } = ctx;
  const quietFor = num(cfg, "afterDays") * DAY;
  const rows = await prisma.lead.findMany({ where: { stage: { in: [...OPEN_LEAD_STAGES] }, ownerId: { not: null } }, orderBy: { stageChangedAt: "asc" }, take: BATCH * 2 });
  const out: Candidate[] = [];
  for (const l of rows) {
    const lastTouch = new Date(Math.max(l.lastContactedAt?.getTime() ?? 0, l.stageChangedAt.getTime(), l.createdAt.getTime()));
    if (now.getTime() - lastTouch.getTime() < quietFor) continue;
    const openTasks = await prisma.task.count({ where: { leadId: l.id, status: "OPEN" } });
    const days = Math.floor((now.getTime() - lastTouch.getTime()) / DAY);
    out.push({
      entityType: "Lead",
      entityId: l.id,
      label: `${l.refNo} · ${l.contactName}`,
      dedupeKey: `stale:${l.id}:${lastTouch.getTime()}`,
      kind: "TASK",
      describe: `Create a follow-up task for the owner (quiet for ${days} days)`,
      skipReason: openTasks > 0 ? "It already has an open task" : undefined,
      act: async () => {
        const o = await owner(ctx, l.ownerId);
        if (!o) throw new Error("The owner is no longer an active staff member");
        await createTask(ctx, { assigneeId: o.id, title: `Follow up: ${l.contactName} (${l.refNo}), quiet for ${days} days`, description: `No contact or stage change on this lead for ${days} days. Reach out, or close it as lost.`, dueAt: new Date(now.getTime() + num(cfg, "dueInHours") * HOUR), leadId: l.id, customerId: l.customerId, priority: "WARM" });
        return `Task created for ${o.name}`;
      },
    });
  }
  return out;
}

async function documentReminder(ctx: RuleContext): Promise<Candidate[]> {
  const { now, cfg, prisma } = ctx;
  const start = num(cfg, "startDaysBeforeDue");
  const every = num(cfg, "repeatEveryDays");
  const lists = await prisma.documentChecklist.findMany({
    where: {
      dueDate: { not: null, lte: new Date(now.getTime() + start * DAY) },
      booking: { status: { notIn: ["CANCELLED", "COMPLETED", "FAILED"] }, OR: [{ travelFrom: null }, { travelFrom: { gt: now } }] },
    },
    include: { booking: { select: { id: true, refNo: true, travelFrom: true, travelTo: true, customer: { select: { id: true, fullName: true, email: true } } } }, items: { include: { document: true, traveler: { select: { firstName: true } } } } },
    take: BATCH,
  });
  const out: Candidate[] = [];
  for (const list of lists) {
    const b = list.booking;
    const outstanding = list.items.filter((i) => i.required && ["REQUESTED", "REJECTED", "EXPIRED"].includes(itemStatus(i.kind, i.document, b, now)));
    if (outstanding.length === 0) continue;
    const travellers = new Set(list.items.map((i) => i.travelerId)).size;
    const missing = outstanding.map((i) => (travellers > 1 ? `${i.traveler.firstName}: ${i.label}` : i.label));
    const link = await prisma.documentUploadLink.findUnique({ where: { bookingId: b.id } });
    const live = link && !link.revokedAt && link.expiresAt > now && ctx.decrypt ? link : null;
    out.push({
      entityType: "Booking",
      entityId: b.id,
      label: `${b.refNo} · ${b.customer.fullName} · ${outstanding.length} missing`,
      dedupeKey: `docs:${b.id}:${Math.floor(now.getTime() / (every * DAY))}`,
      customerKey: `c:${b.customer.id}`,
      kind: "SENT",
      describe: `Email ${b.customer.email ?? "(no address)"} a reminder for ${missing.join(", ")}`,
      skipReason: !live ? "There is no working upload link. Make one on the booking." : !b.customer.email ? "No email address on file" : undefined,
      act: async () => {
        await ctx.mail.send({
          ...emails.documentReminder({ customerName: b.customer.fullName, tripLabel: b.refNo, missing, dueDate: list.dueDate, url: `${ctx.config.get("APP_URL").replace(/\/$/, "")}/u/${ctx.decrypt!(live!.tokenEnc)}` }),
          to: b.customer.email!,
          toName: b.customer.fullName,
          dedupeKey: `auto:document_reminder:${b.id}:${Math.floor(now.getTime() / (every * DAY))}`,
          entityType: "Booking",
          entityId: b.id,
        });
        return `Emailed ${b.customer.email}`;
      },
    });
  }
  return out;
}

export const RULE_EVALUATORS: Record<AutomationRuleKey, (ctx: RuleContext) => Promise<Candidate[]>> = {
  deposit_reminder: depositReminder,
  proposal_nudge: proposalNudge,
  proposal_expiring: proposalExpiring,
  lead_no_contact: leadNoContact,
  lead_stale: leadStale,
  document_reminder: documentReminder,
};
