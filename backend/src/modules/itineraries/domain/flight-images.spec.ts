import { companyProfileSchema } from "@mashkoor/shared";
import { FlightImagesService, sniffScreenshot } from "./flight-images.service";
import { imageSize, renderLineDocument, type LineDocument } from "./line-document-pdf";

/** A real 1x1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
/** The start of a JPEG with a 40x20 baseline frame header. */
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x14, 0x00, 0x28, 0x01, 0x01, 0x11, 0x00]), Buffer.alloc(8)]);
const actor = { id: "u1", portal: "admin" } as never;

describe("screenshot files", () => {
  it("accepts PNG and JPEG by their first bytes, and nothing else, whatever the name says", () => {
    expect(sniffScreenshot(PNG)).toBe("image/png");
    expect(sniffScreenshot(JPEG)).toBe("image/jpeg");
    expect(sniffScreenshot(Buffer.from("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(sniffScreenshot(Buffer.from("%PDF-1.7 .............."))).toBeNull();
    expect(sniffScreenshot(Buffer.from("RIFF....WEBPVP8 ........"))).toBeNull(); // WebP can't be printed in the PDF
    expect(sniffScreenshot(Buffer.alloc(4))).toBeNull();
  });

  it("reads the size of a PNG and a JPEG, and refuses anything else", () => {
    expect(imageSize(PNG)).toEqual({ width: 1, height: 1 });
    expect(imageSize(JPEG)).toEqual({ width: 40, height: 20 });
    expect(() => imageSize(Buffer.from("not an image at all, just text"))).toThrow();
  });
});

function build(options: { status?: string; count?: number } = {}) {
  const rows: Record<string, unknown>[] = Array.from({ length: options.count ?? 0 }, (_, n) => ({ id: `img-${n}`, itineraryId: "it-1", storageKey: `quote-images/aa/${n}`, sha256: "x", mimeType: "image/png", caption: null }));
  const saved: Buffer[] = [];
  const removed: string[] = [];
  const prisma = {
    itineraryImage: {
      count: async () => rows.length,
      create: async ({ data }: { data: Record<string, unknown> }) => (rows.push({ id: `img-new`, ...data }), { id: "img-new", caption: data.caption ?? null, lineId: data.lineId }),
      findFirst: async ({ where }: { where: { id: string } }) => rows.find((r) => r.id === where.id) ?? null,
      findMany: async () => rows,
      delete: async ({ where }: { where: { id: string } }) => void rows.splice(rows.findIndex((r) => r.id === where.id), 1),
    },
  };
  const storage = { save: async (_ns: string, data: Buffer) => (saved.push(data), { key: "quote-images/aa/new", sha256: "abc", size: data.length }), remove: async (key: string) => void removed.push(key), read: async () => PNG };
  const itineraries = { findAccessible: async () => ({ id: "it-1", status: options.status ?? "DRAFT", lines: [{ id: "line-air", kind: "FLIGHT" }, { id: "line-hotel", kind: "HOTEL" }] }), detailForToken: async (token: string) => { if (token !== "good") throw new Error("not found"); return { id: "it-1" }; } };
  const service = new FlightImagesService(prisma as never, storage as never, { record: async () => undefined } as never, itineraries as never);
  return { service, rows, saved, removed };
}

const upload = (buffer: Buffer, size = buffer.length) => ({ buffer, size }) as unknown as Express.Multer.File;

describe("adding a flight screenshot", () => {
  it("stores a PNG with its real type and returns its id", async () => {
    const { service, saved } = build();
    expect(await service.add(actor, "it-1", upload(PNG), "line-air")).toMatchObject({ id: "img-new", lineId: "line-air" });
    expect(saved).toHaveLength(1);
  });

  it("refuses a file that isn't a PNG or JPEG, an empty request, and one over 5 MB", async () => {
    const { service, saved } = build();
    await expect(service.add(actor, "it-1", upload(Buffer.from("<svg onload=alert(1)></svg>")), "line-air")).rejects.toMatchObject({ status: 400 });
    await expect(service.add(actor, "it-1", undefined, "line-air")).rejects.toMatchObject({ status: 400 });
    await expect(service.add(actor, "it-1", upload(PNG, 6 * 1024 * 1024), "line-air")).rejects.toMatchObject({ status: 400 });
    expect(saved).toHaveLength(0);
  });

  it("only attaches to an air ticket item of this quotation", async () => {
    const { service, saved } = build();
    await expect(service.add(actor, "it-1", upload(PNG), "line-hotel")).rejects.toMatchObject({ status: 400 });
    await expect(service.add(actor, "it-1", upload(PNG), "nope")).rejects.toMatchObject({ status: 400 });
    await expect(service.add(actor, "it-1", upload(PNG))).rejects.toMatchObject({ status: 400 });
    expect(saved).toHaveLength(0);
  });

  it("allows four screenshots per quotation and not a fifth", async () => {
    const { service } = build({ count: 4 });
    await expect(service.add(actor, "it-1", upload(PNG), "line-air")).rejects.toMatchObject({ status: 409 });
  });

  it("won't change an accepted quotation", async () => {
    for (const status of ["ACCEPTED", "CONVERTED"]) {
      const { service } = build({ status, count: 1 });
      await expect(service.add(actor, "it-1", upload(PNG), "line-air")).rejects.toMatchObject({ status: 409 });
      await expect(service.remove(actor, "it-1", "img-0")).rejects.toMatchObject({ status: 409 });
    }
  });
});

describe("removing and reading", () => {
  it("removes the row and the file, and 404s for another quotation's picture", async () => {
    const { service, rows, removed } = build({ count: 1 });
    await service.remove(actor, "it-1", "img-0");
    expect(rows).toHaveLength(0);
    expect(removed).toEqual(["quote-images/aa/0"]);
    await expect(service.remove(actor, "it-1", "missing")).rejects.toMatchObject({ status: 404 });
  });

  it("gives the picture to a valid share link only", async () => {
    const { service } = build({ count: 1 });
    expect((await service.readForToken("good", "img-0")).mimeType).toBe("image/png");
    await expect(service.readForToken("bad", "img-0")).rejects.toBeTruthy();
    await expect(service.readForToken("good", "other")).rejects.toMatchObject({ status: 404 });
  });
});

describe("the quotation PDF", () => {
  const profile = companyProfileSchema.parse({ name: "Mashkoor Test" });
  const document = (extra: Partial<LineDocument>): LineDocument => ({ kind: "QUOTATION", refNo: "QT-1", headerNote: "", customerLabel: "Prepared for", customer: { name: "Asha" }, facts: [], lines: [], adjustment: 0, total: 0, packageLabel: "Package price", ...extra }) as LineDocument;
  const flight = { tripType: "Onward", departureCity: "Mumbai", departureAt: "12 Jan 06:15", arrivalCity: "Jeddah", arrivalAt: "12 Jan 09:40", airline: "Air India", flightNumber: "AI 925", stops: "Via Dubai", layover: "3h 20m", handCarry: "7kg", checkInBaggage: "30kg", zamzam: "5L" };

  it("prints flights with the flight number, stops and layover, and screenshots, as a valid PDF", async () => {
    const pdf = await renderLineDocument(profile, document({ flights: [flight], flightImages: [PNG, JPEG] }), true, "Quotation");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1500);
  });

  it("prints just the screenshots when no legs were typed, and skips a broken image instead of failing", async () => {
    const withImage = await renderLineDocument(profile, document({ flightImages: [PNG] }), true, "Quotation");
    const withBroken = await renderLineDocument(profile, document({ flightImages: [Buffer.from("garbage bytes here that are not an image")] }), true, "Quotation");
    expect(withImage.subarray(0, 5).toString()).toBe("%PDF-");
    expect(withBroken.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
