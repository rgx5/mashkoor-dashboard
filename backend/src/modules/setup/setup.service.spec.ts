import type { SetupStatus } from "@mashkoor/shared";
import { SetupService } from "./setup.service";

interface Options {
  staff?: number;
  token?: string;
  production?: boolean;
  /** Staff count seen again inside the transaction, to simulate losing a race. */
  staffInTx?: number;
}

function build(options: Options = {}) {
  const created: Record<string, unknown>[] = [];
  const audits: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    user: { count: async () => options.staffInTx ?? options.staff ?? 0, create: async ({ data }: { data: Record<string, unknown> }) => (created.push(data), { id: "u1", ...data }) },
  };
  const prisma = {
    user: { count: async () => options.staff ?? 0 },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  };
  const config = { get: (key: string) => (key === "SETUP_TOKEN" ? options.token : undefined), isProduction: options.production ?? false };
  const audit = { record: async (entry: { action: string }) => void audits.push(entry.action) };
  const service = new SetupService(prisma as never, config as never, audit as never, {} as never);
  return { service, created, audits };
}

const input = { name: "Priya Shah", email: "Priya@Example.com", password: "Sup3rSecret99" };

describe("SetupService.status", () => {
  it("needs setup while there is no staff account", async () => {
    const { service } = build({ staff: 0 });
    expect(await service.status()).toEqual<SetupStatus>({ needsSetup: true, tokenRequired: false, available: true });
  });

  it("is finished once a staff account exists", async () => {
    const { service } = build({ staff: 1 });
    expect((await service.status()).needsSetup).toBe(false);
  });

  it("is switched off in production without a SETUP_TOKEN", async () => {
    const { service } = build({ production: true });
    expect(await service.status()).toMatchObject({ available: false, tokenRequired: false });
  });

  it("is available in production once a token is configured", async () => {
    const { service } = build({ production: true, token: "a-long-enough-token-1" });
    expect(await service.status()).toMatchObject({ available: true, tokenRequired: true });
  });
});

describe("SetupService.createFirstAdmin", () => {
  it("creates a Super Admin with a hashed password and a lower-cased email", async () => {
    const { service, created, audits } = build();
    expect(await service.createFirstAdmin(input)).toEqual({ email: "priya@example.com" });
    expect(created[0]).toMatchObject({ type: "STAFF", role: "SUPER_ADMIN", status: "ACTIVE", email: "priya@example.com" });
    expect(String(created[0]!.passwordHash)).toMatch(/^\$argon2id/);
    expect(created[0]).not.toHaveProperty("password");
    expect(audits).toEqual(["setup.admin_created"]);
  });

  it("refuses once setup is finished", async () => {
    const { service, created } = build({ staff: 1 });
    await expect(service.createFirstAdmin(input)).rejects.toMatchObject({ status: 409 });
    expect(created).toHaveLength(0);
  });

  it("refuses when the race is lost inside the transaction", async () => {
    const { service, created } = build({ staff: 0, staffInTx: 1 });
    await expect(service.createFirstAdmin(input)).rejects.toMatchObject({ status: 409 });
    expect(created).toHaveLength(0);
  });

  it("refuses when setup is switched off", async () => {
    const { service } = build({ production: true });
    await expect(service.createFirstAdmin(input)).rejects.toMatchObject({ status: 403 });
  });

  it("requires the setup code when one is configured", async () => {
    const { service, created } = build({ token: "a-long-enough-token-1" });
    await expect(service.createFirstAdmin(input)).rejects.toMatchObject({ status: 403 });
    await expect(service.createFirstAdmin({ ...input, setupToken: "wrong-token-wrong-token" })).rejects.toMatchObject({ status: 403 });
    expect(created).toHaveLength(0);
    await expect(service.createFirstAdmin({ ...input, setupToken: "a-long-enough-token-1" })).resolves.toEqual({ email: "priya@example.com" });
  });

  it("rejects a weak password", async () => {
    const { service } = build();
    await expect(service.createFirstAdmin({ ...input, password: "short" })).rejects.toBeTruthy();
  });
});
