import { createHmac } from "node:crypto";
import { MetaLeadsService, normalisePhone, validMetaSignature } from "./meta-leads.service";

const SECRET = "test-app-secret";
const sign = (body: Buffer) => `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;

function setup() {
  const seen = new Set<string>();
  const prisma = {
    inboundEvent: {
      create: async ({ data }: { data: { channel: string; externalId: string } }) => {
        const key = `${data.channel}:${data.externalId}`;
        if (seen.has(key)) {
          const { Prisma } = jest.requireActual("@prisma/client");
          throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
        }
        seen.add(key);
        return { id: key };
      },
      update: jest.fn(),
      delete: jest.fn(),
    },
    enquiry: { findUniqueOrThrow: jest.fn(async () => ({ message: "first message" })), update: jest.fn() },
  };
  const env: Record<string, string> = { META_APP_SECRET: SECRET, META_VERIFY_TOKEN: "verify-me" };
  const intake = { fromChat: jest.fn(async () => ({ customerId: null, leadId: null, enquiryId: "enq-1", ownerId: null, created: true })) };
  const activities = { record: jest.fn() };
  const service = new MetaLeadsService(prisma as never, { get: (k: string) => env[k] } as never, intake as never, activities as never);
  return { service, prisma, intake, activities, env };
}

const whatsapp = (id = "wamid.1") =>
  Buffer.from(
    JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: "919812345678", profile: { name: "Imran" } }], messages: [{ id, from: "919812345678", type: "text", text: { body: "Umrah in March for 4 people?" } }] } }] }],
    }),
  );

describe("Meta lead webhook", () => {
  it("accepts only bodies signed with the app secret", () => {
    const body = whatsapp();
    expect(validMetaSignature(body, sign(body), SECRET)).toBe(true);
    expect(validMetaSignature(body, sign(body), "another-secret")).toBe(false);
    expect(validMetaSignature(body, undefined, SECRET)).toBe(false);
    expect(validMetaSignature(body, "sha256=abc", SECRET)).toBe(false);
  });

  it("normalises numbers to the form the CRM stores", () => {
    expect(normalisePhone("919812345678")).toBe("+919812345678");
    expect(normalisePhone("98123 45678")).toBe("+919812345678");
    expect(normalisePhone("12345")).toBeNull();
  });

  it("turns a WhatsApp message into an intake, once however often it is delivered", async () => {
    const { service, intake } = setup();
    const body = whatsapp();
    await expect(service.handle(body, sign(body))).resolves.toEqual({ received: 1 });
    expect(intake.fromChat).toHaveBeenCalledWith(expect.objectContaining({ phone: "+919812345678", name: "Imran", text: "Umrah in March for 4 people?", source: "WHATSAPP" }));
    await expect(service.handle(body, sign(body))).resolves.toEqual({ received: 0 });
    expect(intake.fromChat).toHaveBeenCalledTimes(1);
  });

  it("adds a later message to the enquiry that is already open", async () => {
    const { service, intake, prisma } = setup();
    intake.fromChat.mockResolvedValueOnce({ customerId: null, leadId: null, enquiryId: "enq-1", ownerId: null, created: false } as never);
    const body = whatsapp("wamid.2");
    await service.handle(body, sign(body));
    expect(prisma.enquiry.update).toHaveBeenCalledWith({ where: { id: "enq-1" }, data: { message: "first message\n\nWhatsApp message: Umrah in March for 4 people?" } });
  });

  it("rejects a bad signature, and is off entirely without the secret", async () => {
    const { service, env } = setup();
    const body = whatsapp();
    await expect(service.handle(body, "sha256=00")).rejects.toMatchObject({ status: 401 });
    delete env.META_APP_SECRET;
    await expect(service.handle(body, sign(body))).rejects.toThrow();
  });

  it("answers Meta's handshake only with the right verify token", () => {
    const { service } = setup();
    expect(service.verifySubscription("subscribe", "verify-me", "12345")).toBe("12345");
    expect(() => service.verifySubscription("subscribe", "wrong", "12345")).toThrow();
  });

  it("reads an Instagram lead-ad form through the Graph API", async () => {
    const { service, intake, env } = setup();
    env.META_PAGE_ACCESS_TOKEN = "page-token";
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ platform: "ig", field_data: [{ name: "full_name", values: ["Ayesha Khan"] }, { name: "phone_number", values: ["+91 98765 43210"] }] })),
    );
    const body = Buffer.from(JSON.stringify({ object: "page", entry: [{ changes: [{ field: "leadgen", value: { leadgen_id: "555" } }] }] }));
    await expect(service.handle(body, sign(body))).resolves.toEqual({ received: 1 });
    expect(intake.fromChat).toHaveBeenCalledWith(expect.objectContaining({ phone: "+919876543210", name: "Ayesha Khan", source: "INSTAGRAM", sourceDetail: "Instagram lead ad" }));
    fetchMock.mockRestore();
  });
});
