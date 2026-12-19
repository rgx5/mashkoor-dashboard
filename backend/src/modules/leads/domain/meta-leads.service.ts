import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import type { InboundChannel, LeadSource, Prisma } from "@prisma/client";
import { Prisma as PrismaNs } from "@prisma/client";
import { createHmac, timingSafeEqual } from "node:crypto";
import { AppConfig } from "../../../core/config/app-config.service";
import { AppError } from "../../../core/http/app-error";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { ActivitiesService } from "../../activities/domain/activities.service";
import { LeadIntakeService } from "./lead-intake.service";

const GRAPH = "https://graph.facebook.com/v21.0";

interface Arrival {
  channel: InboundChannel;
  externalId: string;
  phone: string;
  name: string | null;
  text: string;
  source: LeadSource;
  sourceDetail: string;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Meta signs every delivery with the app secret, over the exact bytes it sent. */
export function validMetaSignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice(7), "hex");
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Meta gives numbers as digits with the country code; the CRM stores them with a leading +. */
export function normalisePhone(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 10) return `+91${digits}`;
  return digits.length >= 11 && digits.length <= 15 ? `+${digits}` : null;
}

/** The text of one WhatsApp message, or what kind of thing was sent when it has no text. */
function whatsappText(message: Json): string {
  return message.text?.body ?? message.button?.text ?? message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? message[message.type]?.caption ?? `[${message.type ?? "message"}]`;
}

/**
 * Leads arriving from Meta: messages to the WhatsApp Business number, and Facebook / Instagram lead-ad forms. Each one goes through the
 * same matching as a website enquiry: it is added to the lead or enquiry already open for that number, or opens a new enquiry.
 */
@Injectable()
export class MetaLeadsService {
  private readonly logger = new Logger(MetaLeadsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly intake: LeadIntakeService,
    private readonly activities: ActivitiesService,
  ) {}

  /** Meta's one-time handshake when the webhook URL is saved in the app dashboard. */
  verifySubscription(mode: string | undefined, token: string | undefined, challenge: string | undefined): string {
    const expected = this.config.get("META_VERIFY_TOKEN");
    if (!expected) throw AppError.notFound("Webhook");
    if (mode !== "subscribe" || token !== expected || !challenge) throw AppError.forbidden();
    return challenge;
  }

  async handle(rawBody: Buffer | undefined, signature: string | undefined): Promise<{ received: number }> {
    const secret = this.config.get("META_APP_SECRET");
    if (!secret || !rawBody) throw AppError.notFound("Webhook");
    if (!validMetaSignature(rawBody, signature, secret)) throw new AppError(HttpStatus.UNAUTHORIZED, "INVALID_SIGNATURE", "Signature check failed");

    const body = JSON.parse(rawBody.toString("utf8")) as Json;
    let received = 0;
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (body.object === "whatsapp_business_account" && change.field === "messages") {
          for (const message of change.value?.messages ?? []) {
            const phone = normalisePhone(String(message.from ?? ""));
            if (!phone || !message.id) continue;
            const contact = (change.value.contacts ?? []).find((c: Json) => c.wa_id === message.from);
            if (await this.take({ channel: "WHATSAPP", externalId: String(message.id), phone, name: contact?.profile?.name ?? null, text: whatsappText(message), source: "WHATSAPP", sourceDetail: "WhatsApp message" }, message)) received++;
          }
        } else if (change.field === "leadgen" && change.value?.leadgen_id) {
          if (await this.takeLeadAd(String(change.value.leadgen_id), change.value)) received++;
        }
      }
    }
    return { received };
  }

  /** A lead-ad notification only carries an id; the person's answers are fetched with the Page's token. */
  private async takeLeadAd(id: string, value: Json): Promise<boolean> {
    const token = this.config.get("META_PAGE_ACCESS_TOKEN");
    if (!token) {
      this.logger.error(`Lead ad ${id} arrived but META_PAGE_ACCESS_TOKEN is not set, so its details can't be read`);
      throw new AppError(HttpStatus.SERVICE_UNAVAILABLE, "NOT_CONFIGURED", "Lead ads are not configured");
    }
    const res = await fetch(`${GRAPH}/${encodeURIComponent(id)}?fields=field_data,platform,campaign_name`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    // A failure is thrown so Meta gets a non-200 and delivers the lead again later.
    if (!res.ok) throw new AppError(HttpStatus.BAD_GATEWAY, "META_UNAVAILABLE", `Meta returned ${res.status} for lead ${id}`);
    const lead = (await res.json()) as Json;
    const fields = new Map<string, string>((lead.field_data ?? []).map((f: Json) => [String(f.name), (f.values ?? []).join(", ")]));
    const phone = normalisePhone(fields.get("phone_number") ?? fields.get("phone") ?? "");
    if (!phone) {
      this.logger.warn(`Lead ad ${id} has no usable phone number; skipped`);
      return false;
    }
    const instagram = lead.platform === "ig";
    const name = fields.get("full_name") ?? ([fields.get("first_name"), fields.get("last_name")].filter(Boolean).join(" ") || null);
    const text = [...fields].map(([k, v]) => `${k.replace(/_/g, " ")}: ${v}`).concat(lead.campaign_name ? [`campaign: ${lead.campaign_name}`] : []).join("\n");
    return this.take({ channel: "META_LEAD_AD", externalId: id, phone, name, text, source: instagram ? "INSTAGRAM" : "OTHER", sourceDetail: instagram ? "Instagram lead ad" : "Facebook lead ad" }, value);
  }

  /** Records one arrival once, however many times Meta delivers it. Returns false for a repeat. */
  private async take(arrival: Arrival, payload: Json): Promise<boolean> {
    let eventId: string;
    try {
      eventId = (await this.prisma.inboundEvent.create({ data: { channel: arrival.channel, externalId: arrival.externalId, payload: payload as Prisma.InputJsonValue } })).id;
    } catch (error) {
      if (error instanceof PrismaNs.PrismaClientKnownRequestError && error.code === "P2002") return false;
      throw error;
    }
    try {
      const placed = await this.intake.fromChat(arrival);
      const line = `${arrival.sourceDetail}: ${arrival.text}`.slice(0, 2000);
      if (!placed.created) {
        if (placed.enquiryId) {
          const enquiry = await this.prisma.enquiry.findUniqueOrThrow({ where: { id: placed.enquiryId }, select: { message: true } });
          await this.prisma.enquiry.update({ where: { id: placed.enquiryId }, data: { message: [enquiry.message, line].filter(Boolean).join("\n\n") } });
        } else if (placed.leadId) {
          await this.activities.record({ entityType: "LEAD", entityId: placed.leadId, customerId: placed.customerId, type: "SYSTEM", body: line });
        } else if (placed.customerId) {
          await this.activities.record({ entityType: "CUSTOMER", entityId: placed.customerId, customerId: placed.customerId, type: "SYSTEM", body: line });
        }
      }
      await this.prisma.inboundEvent.update({ where: { id: eventId }, data: { status: "PROCESSED", processedAt: new Date(), leadId: placed.leadId, enquiryId: placed.enquiryId } });
      return true;
    } catch (error) {
      // Forget the event so Meta's redelivery is processed instead of being turned away as a repeat.
      await this.prisma.inboundEvent.delete({ where: { id: eventId } }).catch(() => undefined);
      throw error;
    }
  }
}
