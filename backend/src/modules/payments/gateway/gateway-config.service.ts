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
import { CashfreeClient, GatewayError, type CashfreeMode } from "./cashfree.client";

const KEY = "payments.gateway";

/** What is saved in the `payments.gateway` setting. The secret is stored encrypted, never in clear. */
interface StoredGateway {
  cashfree?: { enabled: boolean; mode: CashfreeMode; appId: string; secretKeyEnc: string; verifiedAt: string | null };
}

export interface ResolvedCashfree {
  client: CashfreeClient;
  enabled: boolean;
  source: "settings" | "env";
  verifiedAt: string | null;
}

export type ActiveGateway = { name: "cashfree"; client: CashfreeClient } | { name: "mock" };

/**
 * Which payment gateway this install uses, and its credentials. Keys saved from the dashboard (encrypted with the same
 * key as passport numbers) win over the server's environment file, so an agency can connect Cashfree without touching a server.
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

  /** The Cashfree credentials in use, if any, whether or not online payments are switched on. */
  async cashfree(): Promise<ResolvedCashfree | null> {
    const saved = (await this.stored()).cashfree;
    if (saved?.appId && saved.secretKeyEnc) {
      try {
        const client = new CashfreeClient({ appId: saved.appId, secretKey: this.crypto.decrypt(saved.secretKeyEnc), mode: saved.mode ?? "sandbox" });
        return { client, enabled: saved.enabled, source: "settings", verifiedAt: saved.verifiedAt };
      } catch {
        return null; // saved with a different FIELD_ENCRYPTION_KEY: treat as not connected rather than crash every payment page
      }
    }
    const appId = this.config.get("CASHFREE_APP_ID");
    const secretKey = this.config.get("CASHFREE_SECRET_KEY");
    if (appId && secretKey) {
      const client = new CashfreeClient({ appId, secretKey, mode: this.config.get("CASHFREE_MODE") });
      return { client, enabled: this.config.get("PAYMENT_GATEWAY") === "cashfree", source: "env", verifiedAt: null };
    }
    return null;
  }

  /** The gateway customers pay through right now: Cashfree when connected and enabled, the test gateway outside production, otherwise none. */
  async active(): Promise<ActiveGateway | null> {
    const cashfree = await this.cashfree();
    if (cashfree?.enabled) return { name: "cashfree", client: cashfree.client };
    if (this.mock.enabled) return { name: "mock" };
    return null;
  }

  async activeName(): Promise<PaymentGatewayName | null> {
    return (await this.active())?.name ?? null;
  }

  private webhookUrl() {
    return `${this.config.get("APP_URL").replace(/\/$/, "")}/api/v1/webhooks/payments/cashfree`;
  }

  /** For the settings page. Never contains a secret. */
  async settings(): Promise<GatewaySettings> {
    const resolved = await this.cashfree();
    const saved = (await this.stored()).cashfree;
    return {
      active: await this.activeName(),
      cashfree: {
        enabled: resolved?.enabled ?? false,
        appId: resolved?.client.appId ?? null,
        mode: resolved?.client.mode ?? null,
        hasSecretKey: Boolean(resolved),
        verifiedAt: saved?.verifiedAt ?? resolved?.verifiedAt ?? null,
        source: resolved?.source ?? "none",
      },
      webhookUrl: this.webhookUrl(),
      mockAvailable: this.mock.enabled,
    };
  }

  async save(actor: RequestUser, raw: GatewaySettingsInput): Promise<GatewaySettings> {
    const input = gatewaySettingsInputSchema.parse(raw);
    const previous = (await this.stored()).cashfree;
    const sameApp = previous?.appId === input.appId;
    // A secret belongs to one App ID: changing the id means the old secret no longer applies.
    if (!input.secretKey && !(sameApp && previous?.secretKeyEnc)) throw new AppError(HttpStatus.BAD_REQUEST, "VALIDATION", "Enter the secret key for this App ID.");

    const value: StoredGateway = {
      cashfree: {
        enabled: input.enabled,
        mode: input.mode,
        appId: input.appId,
        secretKeyEnc: input.secretKey ? this.crypto.encrypt(input.secretKey) : previous!.secretKeyEnc,
        verifiedAt: null, // anything changed, so it needs testing again
      },
    };
    const json = value as unknown as Prisma.InputJsonValue;
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: json, updatedById: actor.id }, update: { value: json, updatedById: actor.id } });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment_gateway.updated", entityType: "Setting", entityId: KEY, after: { provider: "cashfree", appId: input.appId, mode: input.mode, enabled: input.enabled, secretChanged: Boolean(input.secretKey) } });
    return this.settings();
  }

  /** Makes one authenticated call to Cashfree so a wrong key is found now, not when a customer tries to pay. */
  async test(actor: RequestUser): Promise<GatewayTestResult> {
    const resolved = await this.cashfree();
    if (!resolved) return { ok: false, mode: null, message: "Save your Cashfree keys first." };
    const mode = resolved.client.mode;
    try {
      await resolved.client.ping();
    } catch (error) {
      return { ok: false, mode, message: error instanceof GatewayError ? error.message : "Couldn't check the keys. Try again." };
    }
    if (resolved.source === "settings") {
      const saved = (await this.stored()).cashfree!;
      const value = { cashfree: { ...saved, verifiedAt: new Date().toISOString() } } as unknown as Prisma.InputJsonValue;
      await this.prisma.setting.update({ where: { key: KEY }, data: { value, updatedById: actor.id } });
    }
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "payment_gateway.tested", entityType: "Setting", entityId: KEY, after: { mode } });
    return { ok: true, mode, message: `Connected to Cashfree in ${mode} mode. Webhooks are checked with the same secret key, so there is nothing more to enter.` };
  }
}
