import { UploadLinkService } from "./upload-link.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The link service with an in-memory link row, a mailbox and a fake storage, so the checks can be tried without a database. */
function build(opts: { mode?: "EMAIL" | "PIN"; scan?: () => Promise<unknown> } = {}) {
  const mails: Row[] = [];
  const uploads: Row[] = [];
  const row: Row = { id: "L1", bookingId: "b1", tokenHash: "", tokenEnc: "x", verifyMode: opts.mode ?? "EMAIL", pinHash: null, codeHash: null, codeExpiresAt: null, codeSentAt: null, failedAttempts: 0, lockedUntil: null, expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null, lastUsedAt: null };
  const prisma = {
    documentUploadLink: {
      findUnique: async ({ where }: Row) => (where.tokenHash === row.tokenHash ? row : null),
      update: async ({ data }: Row) => Object.assign(row, data),
    },
    booking: { findUnique: async () => ({ customer: { email: "asha@example.com" } }), findUniqueOrThrow: async () => ({ refNo: "MKB-1", travelFrom: null, travelTo: null, ownerId: null, customer: { fullName: "Asha" } }) },
    documentChecklistItem: { findFirst: async () => ({ id: "i1", travelerId: "t1", kind: "PHOTO", label: "Photograph", document: null, traveler: {} }) },
    travellerDocument: { count: async () => 0 },
    $transaction: async (fn: (tx: unknown) => unknown) => fn({ travellerDocument: { create: async ({ data }: Row) => (uploads.push(data), { id: "d1" }) }, documentChecklistItem: { update: async () => ({}), count: async () => 0 }, }),
  };
  const config = { get: (k: string) => (k === "TOKEN_PEPPER" ? "pepper-pepper-pepper" : "https://app.test") };
  const service = new UploadLinkService(
    prisma as never, config as never, { encrypt: (s: string) => s, decrypt: (s: string) => s } as never,
    { send: async (m: Row) => void mails.push(m), sendToStaff: async () => undefined } as never, { record: async () => undefined } as never,
    { save: async () => ({ key: "k", sha256: "h", size: 12 }), remove: async () => undefined } as never,
    { scan: opts.scan ?? (async () => ({ clean: true })) } as never, {} as never, { get: async () => ({ name: "Mashkoor" }) } as never,
  );
  const token = "tok-abc";
  row.tokenHash = (service as unknown as { mac: (l: string, v: string) => string }).mac("link", token);
  return { service, token, row, mails, uploads };
}

const codeFrom = (mails: Row[]) => /\b(\d{6})\b/.exec(mails.at(-1)!.text)![1]!;
const PDF = Buffer.from("%PDF-1.4 hello world\n");

describe("customer upload link", () => {
  it("emails a code, accepts it once, and gives a session that lets uploads through", async () => {
    const { service, token, mails } = build();
    await service.sendCode(token);
    const { session } = await service.verify(token, codeFrom(mails));
    expect(await service.upload(token, session, { itemId: "i1", expiresOn: null }, PDF)).toEqual({ received: true });
    await expect(service.verify(token, codeFrom(mails))).rejects.toMatchObject({ status: 422 });
  });

  it("refuses uploads with no session, a forged session, or a session for another link", async () => {
    const { service, token } = build();
    await expect(service.upload(token, undefined, { itemId: "i1", expiresOn: null }, PDF)).rejects.toMatchObject({ status: 401 });
    await expect(service.upload(token, "L1.9999999999999.deadbeef", { itemId: "i1", expiresOn: null }, PDF)).rejects.toMatchObject({ status: 401 });
  });

  it("locks the link after five wrong codes", async () => {
    const { service, token, mails } = build();
    await service.sendCode(token);
    for (let i = 0; i < 4; i++) await expect(service.verify(token, "000000")).rejects.toMatchObject({ status: 422 });
    await expect(service.verify(token, "000000")).rejects.toMatchObject({ status: 429 });
    await expect(service.verify(token, codeFrom(mails))).rejects.toMatchObject({ status: 429 });
  });

  it("does not send codes more than once a minute", async () => {
    const { service, token } = build();
    await service.sendCode(token);
    await expect(service.sendCode(token)).rejects.toMatchObject({ status: 429 });
  });

  it("treats an unknown, stopped or expired link as not available", async () => {
    const { service, token, row } = build();
    expect((await service.open("nope")).available).toBe(false);
    row.revokedAt = new Date();
    expect(await service.open(token)).toMatchObject({ available: false, reason: "revoked" });
    row.revokedAt = null;
    row.expiresAt = new Date(Date.now() - 1000);
    expect(await service.open(token)).toMatchObject({ available: false, reason: "expired" });
  });

  it("rejects a file that is not a document, and one the virus check stops", async () => {
    const a = build();
    await a.service.sendCode(a.token);
    const { session } = await a.service.verify(a.token, codeFrom(a.mails));
    await expect(a.service.upload(a.token, session, { itemId: "i1", expiresOn: null }, Buffer.from("<html>not a pdf at all</html>"))).rejects.toMatchObject({ status: 422 });
    const b = build({ scan: async () => ({ clean: false, threat: "Eicar" }) });
    await b.service.sendCode(b.token);
    const s2 = await b.service.verify(b.token, codeFrom(b.mails));
    await expect(b.service.upload(b.token, s2.session, { itemId: "i1", expiresOn: null }, PDF)).rejects.toMatchObject({ status: 422 });
    expect(b.uploads).toHaveLength(0);
  });
});
