import { randomBytes } from "node:crypto";
import { FieldEncryptionService } from "../../../core/crypto/field-encryption.service";
import { GatewayConfigService } from "./gateway-config.service";

const KEY_ID = "rzp_test_AbCdEf123456";
const KEY_SECRET = "plain-key-secret-123";
const WEBHOOK_SECRET = "plain-webhook-secret";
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

const input = { keyId: KEY_ID, keySecret: KEY_SECRET, webhookSecret: WEBHOOK_SECRET, enabled: true };

afterEach(() => jest.restoreAllMocks());

describe("saving Razorpay keys", () => {
  it("stores the secrets encrypted, never in clear", async () => {
    const { service, rows, audits } = build();
    await service.save(actor, input);
    const stored = JSON.stringify(rows.get("payments.gateway"));
    expect(stored).not.toContain(KEY_SECRET);
    expect(stored).not.toContain(WEBHOOK_SECRET);
    expect(stored).toContain("v1:"); // the ciphertext format
    expect(JSON.stringify(audits)).not.toContain(KEY_SECRET);
    expect(JSON.stringify(audits)).not.toContain(WEBHOOK_SECRET);
    expect(audits[0]).toMatchObject({ action: "payment_gateway.updated" });
  });

  it("reports the settings without ever returning a secret", async () => {
    const { service } = build();
    const settings = await service.save(actor, input);
    expect(settings.razorpay).toMatchObject({ enabled: true, keyId: KEY_ID, mode: "test", hasKeySecret: true, hasWebhookSecret: true, source: "settings", verifiedAt: null });
    expect(settings.active).toBe("razorpay");
    expect(settings.webhookUrl).toBe("https://app.agency.test/api/v1/webhooks/payments/razorpay");
    expect(JSON.stringify(settings)).not.toContain(KEY_SECRET);
    expect(JSON.stringify(settings)).not.toContain(WEBHOOK_SECRET);
  });

  it("keeps the saved secrets when they are left blank on a later save", async () => {
    const { service } = build();
    await service.save(actor, input);
    await service.save(actor, { keyId: KEY_ID, keySecret: "", webhookSecret: "", enabled: false });
    const resolved = await service.razorpay();
    expect(resolved).toMatchObject({ enabled: false, source: "settings" });
    expect(resolved!.client.hasWebhookSecret).toBe(true);
    expect(resolved!.client.verifyCheckoutSignature("order_A1B2C3D4E5", "pay_A1B2C3D4E5", "0".repeat(64))).toBe(false);
  });

  it("needs a new secret when the key id changes", async () => {
    const { service } = build();
    await service.save(actor, input);
    await expect(service.save(actor, { keyId: "rzp_live_ZyXwVu987654", keySecret: "" })).rejects.toMatchObject({ status: 400 });
    await expect(service.save(actor, { keyId: "rzp_live_ZyXwVu987654", keySecret: "a-new-live-secret-1" })).resolves.toBeDefined();
    const settings = await service.settings();
    expect(settings.razorpay).toMatchObject({ keyId: "rzp_live_ZyXwVu987654", mode: "live", hasWebhookSecret: false }); // the old webhook secret belonged to the old key
  });

  it("rejects anything that isn't a Razorpay key id, and the first save without a secret", async () => {
    const { service } = build();
    await expect(service.save(actor, { ...input, keyId: "not-a-key" })).rejects.toBeTruthy();
    await expect(service.save(actor, { ...input, keyId: "rzp_test_" })).rejects.toBeTruthy();
    await expect(service.save(actor, { keyId: KEY_ID, keySecret: "" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("which gateway is active", () => {
  it("is Razorpay once connected and enabled", async () => {
    const { service } = build();
    await service.save(actor, input);
    expect(await service.active()).toMatchObject({ name: "razorpay" });
    expect(await service.activeName()).toBe("razorpay");
  });

  it("falls back to the test gateway in development when Razorpay is switched off or absent", async () => {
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
    expect(await service.activeName()).toBe("razorpay");
  });

  it("can be configured from the environment when nothing is saved, but only if the environment selects it", async () => {
    const keys = { RAZORPAY_KEY_ID: KEY_ID, RAZORPAY_KEY_SECRET: KEY_SECRET, RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET };
    expect(await build({ env: { ...keys, PAYMENT_GATEWAY: "razorpay" } }).service.activeName()).toBe("razorpay");
    expect((await build({ env: { ...keys, PAYMENT_GATEWAY: "razorpay" } }).service.settings()).razorpay.source).toBe("env");
    expect(await build({ env: { ...keys, PAYMENT_GATEWAY: "mock" } }).service.activeName()).toBe("mock");
  });

  it("prefers keys saved in the dashboard over the environment", async () => {
    const { service } = build({ env: { RAZORPAY_KEY_ID: "rzp_live_FromEnv123456", RAZORPAY_KEY_SECRET: "env-secret-value-1", PAYMENT_GATEWAY: "razorpay" } });
    await service.save(actor, input);
    expect((await service.settings()).razorpay).toMatchObject({ keyId: KEY_ID, source: "settings" });
  });

  it("treats keys it can no longer decrypt as not connected instead of failing every payment page", async () => {
    const { service, rows } = build();
    await service.save(actor, input);
    const saved = rows.get("payments.gateway")!.value as { razorpay: { keySecretEnc: string } };
    saved.razorpay.keySecretEnc = "v1:AAAA:BBBB:CCCC";
    expect(await service.razorpay()).toBeNull();
    expect(await service.activeName()).toBe("mock");
  });
});

describe("testing the connection", () => {
  const reply = (status: number, body: unknown = {}) => jest.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it("asks Razorpay and records when the keys were last verified", async () => {
    const { service } = build();
    await service.save(actor, input);
    const spy = reply(200, { items: [] });
    const result = await service.test(actor);
    expect(result).toMatchObject({ ok: true, mode: "test" });
    expect(String(spy.mock.calls[0]![0])).toBe("https://api.razorpay.com/v1/orders?count=1");
    expect((await service.settings()).razorpay.verifiedAt).toEqual(expect.any(String));
  });

  it("tells staff when the webhook secret is still missing", async () => {
    const { service } = build();
    await service.save(actor, { keyId: KEY_ID, keySecret: KEY_SECRET });
    reply(200, { items: [] });
    expect((await service.test(actor)).message).toMatch(/webhook secret/i);
  });

  it("reports wrong keys plainly and does not mark them verified", async () => {
    const { service } = build();
    await service.save(actor, input);
    reply(401, { error: { description: "Authentication failed" } });
    const result = await service.test(actor);
    expect(result).toMatchObject({ ok: false, mode: "test" });
    expect(result.message).toMatch(/rejected these keys/);
    expect((await service.settings()).razorpay.verifiedAt).toBeNull();
  });

  it("asks for keys first when none are saved", async () => {
    expect(await build().service.test(actor)).toMatchObject({ ok: false, mode: null });
  });
});
