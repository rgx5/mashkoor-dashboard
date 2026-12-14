import { HttpStatus, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { gatewaySettingsInputSchema, type GatewaySettings, type GatewaySettingsInput, type GatewayTestResult, type PaymentGatewayName } from "@mashkoor/shared";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppConfig } from "../../../core/config/app-config.service";
import { FieldEncryptionService } from "../../../core/crypto/field-encryption.service";
import { AppError } from "../../../core/http/app-error";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { MockPaymentGateway } from "./mock-gateway";
import { GatewayError, RazorpayClient } from "./razorpay.client";

const KEY = "payments.gateway";

/** What is saved in the `payments.gateway` setting. Secrets are stored encrypted, never in clear. */
interface StoredGateway {
  razorpay?: { enabled: boolean; keyId: string; keySecretEnc: string; webhookSecretEnc: string | null; verifiedAt: string | null };
}

export interface ResolvedRazorpay {
  client: RazorpayClient;
  enabled: boolean;
  source: "settings" | "env";
  verifiedAt: string | null;
}

export type ActiveGateway = { name: "razorpay"; client: RazorpayClient } | { name: "mock" };

/**
 * Which payment gateway this install uses, and its credentials. Keys saved from the dashboard (encrypted with the same
 * key as passport numbers) win over the server's environment file, so an agency can connect Razorpay without touching a server.
 */
@Injectable()
export class GatewayConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly crypto: FieldEncryptionService,
    private readonly audit: AuditService,
    private readonly mock: MockPaymentGateway,
  ) {}

  private async stored(): Promise<StoredGateway> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
    return (row?.value ?? {}) as StoredGateway;
  }

  /** The Razorpay credentials in use, if any, whether or not online payments are switched on. */
  async razorpay(): Promise<ResolvedRazorpay | null> {
    const saved = (await this.stored()).razorpay;
    if (saved?.keyId && saved.keySecretEnc) {
      try {
        const client = new RazorpayClient({ keyId: saved.keyId, keySecret: this.crypto.decrypt(saved.keySecretEnc), webhookSecret: saved.webhookSecretEnc ? this.crypto.decrypt(saved.webhookSecretEnc) : null });
        return { client, enabled: saved.enabled, source: "settings", verifiedAt: saved.verifiedAt };
      } catch {
        return null; // saved with a different FIELD_ENCRYPTION_KEY: treat as not connected rather than crash every payment page
      }
    }
    const keyId = this.config.get("RAZORPAY_KEY_ID");
    const keySecret = this.config.get("RAZORPAY_KEY_SECRET");
    if (keyId && keySecret) {
      const client = new RazorpayClient({ keyId, keySecret, webhookSecret: this.config.get("RAZORPAY_WEBHOOK_SECRET") ?? null });
      return { client, enabled: this.config.get("PAYMENT_GATEWAY") === "razorpay", source: "env", verifiedAt: null };
    }
    return null;
  }

  /** The gateway customers pay through right now: Razorpay when connected and enabled, the test gateway outside production, otherwise none. */
  async active(): Promise<ActiveGateway | null> {
    const razorpay = await this.razorpay();
    if (razorpay?.enabled) return { name: "razorpay", client: razorpay.client };
    if (this.mock.enabled) return { name: "mock" };
    return null;
  }

  async activeName(): Promise<PaymentGatewayName | null> {
    return (await this.active())?.name ?? null;
  }

  private webhookUrl() {
    return `${this.config.get("APP_URL").replace(/\/$/, "")}/api/v1/webhooks/payments/razorpay`;
  }

  /** For the settings page. Never contains a secret. */
  async settings(): Promise<GatewaySettings> {
    const resolved = await this.razorpay();
    const saved = (await this.stored()).razorpay;
    return {
      active: await this.activeName(),
      razorpay: {
        enabled: resolved?.enabled ?? false,
        keyId: resolved?.client.keyId ?? null,
        mode: resolved ? (resolved.client.testMode ? "test" : "live") : null,
        hasKeySecret: Boolean(resolved),
        hasWebhookSecret: resolved?.client.hasWebhookSecret ?? false,
        verifiedAt: saved?.verifiedAt ?? resolved?.verifiedAt ?? null,
        source: resolved?.source ?? "none",
      },
      webhookUrl: this.webhookUrl(),
      mockAvailable: this.mock.enabled,
    };
  }

  async save(actor: RequestUser, raw: GatewaySettingsInput): Promise<GatewaySettings> {
    const input = gatewaySettingsInputSchema.parse(raw);
    const previous = (await this.stored()).razorpay;
    const sameKey = previous?.keyId === input.keyId;
    // A secret belongs to one key id: changing the id means the old secret no longer applies.
    if (!input.keySecret && !(sameKey && previous?.keySecretEnc)) throw new AppError(HttpStatus.BAD_REQUEST, "VALIDATION", "Enter the key secret for this key id.");

    const value: StoredGateway = {
      razorpay: {
        enabled: input.enabled,
        keyId: input.keyId,
        keySecretEnc: input.keySecret ? this.crypto.encrypt(input.keySecret) : previous!.keySecretEnc,
        webhookSecretEnc: input.webhookSecret ? this.crypto.encrypt(input.webhookSecret) : sameKey ? (previous?.webhookSecretEnc ?? null) : null,
        verifiedAt: null, // anything changed, so it needs testing again
      },
    };
    const json = value as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: json, updatedById: actor.id }, update: { value: json, updatedById: actor.id } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment_gateway.updated", entityType: "Setting", entityId: KEY, after: { provider: "razorpay", keyId: input.keyId, enabled: input.enabled, secretChanged: Boolean(input.keySecret), webhookSecretChanged: Boolean(input.webhookSecret) } });
    return this.settings();
  }

  /** Makes one authenticated call to Razorpay so a wrong key is found now, not when a customer tries to pay. */
  async test(actor: RequestUser): Promise<GatewayTestResult> {
    const resolved = await this.razorpay();
    if (!resolved) return { ok: false, mode: null, message: "Save your Razorpay keys first." };
    const mode = resolved.client.testMode ? "test" : "live";
    try {
      await resolved.client.ping();
    } catch (error) {
      return { ok: false, mode, message: error instanceof GatewayError ? error.message : "Couldn't check the keys. Try again." };
    }
    if (resolved.source === "settings") {
      const saved = (await this.stored()).razorpay!;
      const value = { razorpay: { ...saved, verifiedAt: new Date().toISOString() } } as unknown as Prisma.InputJsonValue;
      await this.prisma.setting.update({ where: { key: KEY }, data: { value, updatedById: actor.id } });
    }
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment_gateway.tested", entityType: "Setting", entityId: KEY, after: { mode } });
    return {
      ok: true,
      mode,
      message: resolved.client.hasWebhookSecret
        ? `Connected to Razorpay in ${mode} mode.`
        : `Connected to Razorpay in ${mode} mode. Add the webhook secret too, so payments are recorded the moment they happen.`,
    };
  }
}
