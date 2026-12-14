import { gstinCheckChar } from "@mashkoor/shared";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { InvoicesService } from "./invoices.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const actor = { id: "u-sa", role: "SUPER_ADMIN", portal: "admin", partnerId: null, customerId: null, features: [] } as never;
const gstin = (state: string, body = "AABCU9603R1Z") => `${state}${body}${gstinCheckChar(`${state}${body}`)}`;
const MH = gstin("27"); // seller's state
const KA = gstin("29", "BBBCK1234Q1Z");

const line = (over: Row = {}) => ({ kind: "OTHER", description: "Tour", detail: null, quantity: 1, unitPrice: 10_000, currency: "INR", discount: 0, taxPercent: 5, ...over });

function build(opts: { profile?: Row; customer?: Row; existing?: Row } = {}) {
  const stored = new Map<string, Row>();
  const customer = { id: "c1", fullName: "Asha Patil", gstin: null, billingAddress: null, state: "Maharashtra", email: "a@x.in", refNo: "TVC-1", ...opts.customer };
  const profile = { name: "Test Travels", legalName: "Test Travels Pvt Ltd", gstin: MH, ...opts.profile };
  const tx = {
    $executeRaw: async () => 1,
    setting: { findUnique: async () => null },
    booking: { create: async () => ({ id: "b1" }) },
    invoice: {
      create: async ({ data }: Row) => {
        const row = { id: "i1", status: "ISSUED", ...data, lead: null, payments: [], creditNotes: [], createdAt: new Date(), booking: { id: "b1", refNo: "TVB-1", productType: "HOLIDAY" }, customer, issueDate: new Date(), dueDate: null, sentAt: null };
        stored.set("i1", row);
        return row;
      },
    },
    itinerary: { findUnique: async () => null },
  };
  if (opts.existing) stored.set(opts.existing.id, { creditNotes: [], booking: { id: "b1", refNo: "TVB-1", productType: "HOLIDAY" }, customer, lead: null, payments: [], issueDate: new Date(), dueDate: null, sentAt: null, createdAt: new Date(), status: "ISSUED", ...opts.existing });
  const updates: Row[] = [];
  const prisma = {
    customer: { findFirst: async () => customer, findUniqueOrThrow: async () => customer },
    invoice: {
      findFirst: async () => null,
      findUnique: async ({ where }: Row) => stored.get(where.id) ?? null,
      findUniqueOrThrow: async ({ where }: Row) => stored.get(where.id)!,
      update: async ({ where, data }: Row) => {
        updates.push(data);
        stored.set(where.id, { ...stored.get(where.id), ...data });
        return {};
      },
    },
    payment: { count: async () => 0 },
    creditNote: { count: async () => 0 },
    bookingItem: { deleteMany: async () => ({}) },
    $transaction: async (fn: (t: unknown) => unknown) => fn({ ...tx, booking: { ...tx.booking, update: async () => ({}) }, bookingItem: { deleteMany: async () => ({}) }, invoice: { ...tx.invoice, update: prisma.invoice.update } }),
  };
  const service = new InvoicesService(
    prisma as never,
    new AbilityFactory(),
    { next: async () => "TVV/26-27/000001" } as never,
    { record: async () => undefined } as never,
    { record: async () => undefined } as never,
    {} as never,
    {} as never,
    { get: async () => profile } as never,
  );
  return { service, updates };
}

describe("raising a GST invoice", () => {
  it("splits tax as CGST + SGST when the customer is in the seller's state, and stores the snapshot", async () => {
    const { service } = build();
    const invoice = await service.create(actor, { customerId: "c1", lines: [line({ unitPrice: 20_000, taxPercent: 5 })], adjustment: 0, productType: "HOLIDAY" } as never);
    expect(invoice.placeOfSupply).toBe("27");
    expect(invoice.total).toBe(21_000);
    expect(invoice.gst).toMatchObject({
      seller: { name: "Test Travels Pvt Ltd", gstin: MH, stateCode: "27" },
      buyer: { name: "Asha Patil", stateCode: "27" },
      placeOfSupply: { code: "27", name: "Maharashtra" },
      summary: { mode: "INTRA", taxable: 20_000, cgst: 500, sgst: 500, igst: 0, tax: 1_000 },
    });
  });

  it("charges IGST when the buyer's GSTIN is from another state, whatever state the customer's address says", async () => {
    const { service } = build({ customer: { gstin: KA, state: "Maharashtra" } });
    const invoice = await service.create(actor, { customerId: "c1", lines: [line()], adjustment: 0, productType: "HOLIDAY" } as never);
    expect(invoice.gst).toMatchObject({ buyer: { gstin: KA }, placeOfSupply: { code: "29" }, summary: { mode: "INTER", igst: 500, cgst: 0 } });
  });

  it("lets the accountant choose the place of supply and override the buyer's details for one invoice", async () => {
    const { service } = build({ customer: { gstin: KA } });
    const invoice = await service.create(actor, { customerId: "c1", lines: [line()], adjustment: 0, productType: "HOLIDAY", placeOfSupply: "27", buyerGstin: null, buyerAddress: "12 MG Road, Pune" } as never);
    expect(invoice.gst).toMatchObject({ placeOfSupply: { code: "27" }, buyer: { address: "12 MG Road, Pune" }, summary: { mode: "INTRA" } });
  });

  it("works out the state from the customer's state name when there is no GSTIN", async () => {
    const { service } = build({ customer: { state: "Karnataka" } });
    const invoice = await service.create(actor, { customerId: "c1", lines: [line()], adjustment: 0, productType: "HOLIDAY" } as never);
    expect(invoice.placeOfSupply).toBe("29");
    expect(invoice.gst!.summary.mode).toBe("INTER");
  });

  it("without a company GSTIN there is no tax split and no place of supply is invented", async () => {
    const { service } = build({ profile: { gstin: null }, customer: { state: null } });
    const invoice = await service.create(actor, { customerId: "c1", lines: [line()], adjustment: 0, productType: "HOLIDAY" } as never);
    expect(invoice.gst).toMatchObject({ seller: { gstin: null }, placeOfSupply: null, summary: { mode: "NONE", cgst: 0, sgst: 0, igst: 0, tax: 500 } });
    expect(invoice.total).toBe(10_500);
  });

  it("refuses to issue when the company's GSTIN in the profile is not valid", async () => {
    const { service } = build({ profile: { gstin: "27AAPFU0939F1ZX" } });
    await expect(service.create(actor, { customerId: "c1", lines: [line()], adjustment: 0, productType: "HOLIDAY" } as never)).rejects.toMatchObject({ status: 409 });
  });
});

describe("editing a GST invoice", () => {
  const existing = () => {
    const gst = { seller: { name: "Old Name Pvt Ltd", gstin: MH, stateCode: "27" }, buyer: { name: "Asha Patil", gstin: null, address: null, stateCode: "27" }, placeOfSupply: { code: "27", name: "Maharashtra" }, summary: {} };
    return { id: "i9", refNo: "TVV/26-27/000009", customerId: "c1", bookingId: "b1", status: "ISSUED", lines: [line()], adjustment: 0, total: 10_500, placeOfSupply: "27", gst, ownsBooking: false, subject: null, notes: null, terms: null, itineraryId: null };
  };

  it("recomputes the split when the place of supply changes, and keeps the seller as issued", async () => {
    const { service, updates } = build({ existing: existing(), profile: { name: "New Name", legalName: null } });
    const invoice = await service.update(actor, "i9", { placeOfSupply: "29" } as never);
    expect(invoice.gst).toMatchObject({ seller: { name: "Old Name Pvt Ltd" }, placeOfSupply: { code: "29" }, summary: { mode: "INTER", igst: 500 } });
    expect(updates[0]).toMatchObject({ placeOfSupply: "29" });
    expect(invoice.total).toBe(10_500);
  });

  it("leaves the snapshot alone when only the wording changes", async () => {
    const { service, updates } = build({ existing: existing() });
    await service.update(actor, "i9", { notes: "Thanks" } as never);
    expect(updates[0]).not.toHaveProperty("gst");
  });
});
