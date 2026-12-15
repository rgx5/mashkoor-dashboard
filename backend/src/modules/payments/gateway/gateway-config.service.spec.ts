import { createHmac, randomBytes } from "node:crypto";
import { FieldEncryptionService } from "../../../core/crypto/field-encryption.service";
import { GatewayConfigService } from "./gateway-config.service";

const APP_ID = "TEST10000abcdef";
const SECRET = "cfsk_ma_test_plain_secret_123";
const actor = { id: "admin-1", portal: "admin" } as never;

interface Options {
  env?: Record<string, string | undefined>;
  production?: boolean;
}

function build(options: Options = {}) {
  const rows = new Map<string, { value: unknown }>();
  const audits: Record<string, unknown>[] = [];
  const prisma = {
    setting: {
      findUnique: async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null,
      upsert: async ({ where, create, update }: { where: { key: string }; create: { value: unknown }; update: { value: unknown } }) => (rows.set(where.key, { value: rows.has(where.key) ? update.value : create.value }), undefined),
      update: async ({ where, data }: { where: { key: string }; data: { value: unknown } }) => (rows.set(where.key, { value: data.value }), undefined),
    },
  };
  const env: Record<string, unknown> = { APP_URL: "https://app.agency.test/", PAYMENT_GATEWAY: "mock", ...options.env };
  const config = { get: (key: string) => env[key], isProduction: options.production ?? false };
  const crypto = new FieldEncryptionService({ get: () => randomBytes(32).toString("base64") } as never);
  const mock = { enabled: !(options.production ?? false) };
  const audit = { record: async (entry: Record<string, unknown>) => void audits.push(entry) };
  const service = new GatewayConfigService(prisma as never, config as never, crypto, audit as never, mock as never);
  return { service, rows, audits };
}

const input = { appId: APP_ID, secretKey: SECRET, mode: "sandbox" as const, enabled: true };

afterEach(() => jest.restoreAllMocks());

describe("saving Cashfree keys", () => {
  it("stores the secret encrypted, never in clear", async () => {
    const { service, rows, audits } = build();
    await service.save(actor, input);
    const stored = JSON.stringify(rows.get("payments.gateway"));
    expect(stored).not.toContain(SECRET);
    expect(stored).toContain("v1:"); // the ciphertext format
    expect(JSON.stringify(audits)).not.toContain(SECRET);
    expect(audits[0]).toMatchObject({ action: "payment_gateway.updated" });
  });

  it("reports the settings without ever returning the secret", async () => {
    const { service } = build();
    const settings = await service.save(actor, input);
    expect(settings.cashfree).toMatchObject({ enabled: true, appId: APP_ID, mode: "sandbox", hasSecretKey: true, source: "settings", verifiedAt: null });
    expect(settings.active).toBe("cashfree");
    expect(settings.webhookUrl).toBe("https://app.agency.test/api/v1/webhooks/payments/cashfree");
    expect(JSON.stringify(settings)).not.toContain(SECRET);
  });

  it("keeps the saved secret when it is left blank on a later save", async () => {
    const { service } = build();
    await service.save(actor, input);
    await service.save(actor, { appId: APP_ID, secretKey: "", mode: "production", enabled: false });
    const resolved = await service.cashfree();
    expect(resolved).toMatchObject({ enabled: false, source: "settings" });
    expect(resolved!.client.mode).toBe("production");
    // The kept secret still verifies a webhook signed with it.
    const body = "{}";
    const sig = createHmac("sha256", SECRET).update("123" + body).digest("base64");
    expect(resolved!.client.verifyWebhookSignature(body, "123", sig)).toBe(true);
  });

  it("needs a new secret when the App ID changes", async () => {
    const { service } = build();
    await service.save(actor, input);
    await expect(service.save(actor, { appId: "LIVE20000zyxwvu", secretKey: "" })).rejects.toMatchObject({ status: 400 });
    await expect(service.save(actor, { appId: "LIVE20000zyxwvu", secretKey: "a-new-live-secret-1", mode: "production" })).resolves.toBeDefined();
    expect((await service.settings()).cashfree).toMatchObject({ appId: "LIVE20000zyxwvu", mode: "production" });
  });

  it("rejects anything that isn't an App ID, and the first save without a secret", async () => {
    const { service } = build();
    await expect(service.save(actor, { ...input, appId: "no" })).rejects.toBeTruthy();
    await expect(service.save(actor, { ...input, appId: "has spaces in it" })).rejects.toBeTruthy();
    await expect(service.save(actor, { appId: APP_ID, secretKey: "" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("which gateway is active", () => {
  it("is Cashfree once connected and enabled", async () => {
    const { service } = build();
    await service.save(actor, input);
    expect(await service.active()).toMatchObject({ name: "cashfree" });
    expect(await service.activeName()).toBe("cashfree");
  });

  it("falls back to the test gateway in development when Cashfree is switched off or absent", async () => {
    const { service } = build();
    expect(await service.activeName()).toBe("mock");
    await service.save(actor, { ...input, enabled: false });
    expect(await service.activeName()).toBe("mock");
  });

  it("never offers the test gateway in production", async () => {
    const { service } = build({ production: true });
    expect(await service.activeName()).toBeNull();
    expect((await service.settings()).mockAvailable).toBe(false);
    await service.save(actor, { ...input, enabled: false });
    expect(await service.activeName()).toBeNull();
    await service.save(actor, input);
    expect(await service.activeName()).toBe("cashfree");
  });

  it("can be configured from the environment when nothing is saved, but only if the environment selects it", async () => {
    const keys = { CASHFREE_APP_ID: APP_ID, CASHFREE_SECRET_KEY: SECRET, CASHFREE_MODE: "sandbox" };
    expect(await build({ env: { ...keys, PAYMENT_GATEWAY: "cashfree" } }).service.activeName()).toBe("cashfree");
    expect((await build({ env: { ...keys, PAYMENT_GATEWAY: "cashfree" } }).service.settings()).cashfree.source).toBe("env");
    expect(await build({ env: { ...keys, PAYMENT_GATEWAY: "mock" } }).service.activeName()).toBe("mock");
  });

  it("prefers keys saved in the dashboard over the environment", async () => {
    const { service } = build({ env: { CASHFREE_APP_ID: "FromEnv0000app", CASHFREE_SECRET_KEY: "env-secret-value-1", CASHFREE_MODE: "production", PAYMENT_GATEWAY: "cashfree" } });
    await service.save(actor, input);
    expect((await service.settings()).cashfree).toMatchObject({ appId: APP_ID, source: "settings", mode: "sandbox" });
  });

  it("treats keys it can no longer decrypt as not connected instead of failing every payment page", async () => {
    const { service, rows } = build();
    await service.save(actor, input);
    const saved = rows.get("payments.gateway")!.value as { cashfree: { secretKeyEnc: string } };
    saved.cashfree.secretKeyEnc = "v1:AAAA:BBBB:CCCC";
    expect(await service.cashfree()).toBeNull();
    expect(await service.activeName()).toBe("mock");
  });
});

describe("testing the connection", () => {
  const reply = (status: number, body: unknown = {}) => jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it("asks Cashfree (sandbox host for sandbox keys) and records when the keys were last verified", async () => {
    const { service } = build();
    await service.save(actor, input);
    const spy = reply(404, { message: "order not found" }); // right keys, no such order
    const result = await service.test(actor);
    expect(result).toMatchObject({ ok: true, mode: "sandbox" });
    expect(String(spy.mock.calls[0]![0])).toMatch(/^https:\/\/sandbox\.cashfree\.com\/pg\/orders\//);
    const headers = (spy.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers).toMatchObject({ "x-client-id": APP_ID, "x-client-secret": SECRET });
    expect((await service.settings()).cashfree.verifiedAt).toEqual(expect.any(String));
  });

  it("uses the production host for live keys", async () => {
    const { service } = build();
    await service.save(actor, { ...input, mode: "production" });
    const spy = reply(404, {});
    await service.test(actor);
    expect(String(spy.mock.calls[0]![0])).toMatch(/^https:\/\/api\.cashfree\.com\/pg\/orders\//);
  });

  it("reports wrong keys plainly and does not mark them verified", async () => {
    const { service } = build();
    await service.save(actor, input);
    reply(401, { message: "authentication Failed" });
    const result = await service.test(actor);
    expect(result).toMatchObject({ ok: false, mode: "sandbox" });
    expect(result.message).toMatch(/rejected these keys/);
    expect((await service.settings()).cashfree.verifiedAt).toBeNull();
  });

  it("asks for keys first when none are saved", async () => {
    expect(await build().service.test(actor)).toMatchObject({ ok: false, mode: null });
  });
});
