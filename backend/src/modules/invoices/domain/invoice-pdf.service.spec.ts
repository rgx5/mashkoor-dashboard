import { buildInvoiceGst, companyProfileSchema, gstinCheckChar, type InvoiceDetail } from "@mashkoor/shared";
import { InvoicePdfService } from "./invoice-pdf.service";

const gstin = (state: string, body: string) => `${state}${body}${gstinCheckChar(`${state}${body}`)}`;
const lines = [
  { kind: "HOTEL" as const, description: "Makkah hotel, 5 nights", detail: "Double room", quantity: 1, unitPrice: 50_000, currency: "INR", discount: 0, taxPercent: 5, sac: "9963" },
  { kind: "OTHER" as const, description: "Airport transfers", detail: null, quantity: 2, unitPrice: 4_000, currency: "INR", discount: 500, taxPercent: 18, sac: null },
];

const invoice = (sellerGstin: string | null, placeOfSupply: string | null): InvoiceDetail => {
  const gst = buildInvoiceGst({ seller: { name: "Test Travels Pvt Ltd", gstin: sellerGstin }, buyer: { name: "Asha Patil", gstin: gstin("29", "BBBCK1234Q1Z"), address: "12 MG Road, Bengaluru", state: null }, placeOfSupply, lines });
  return {
    id: "i1",
    refNo: "TVV/26-27/000001",
    state: "UNPAID",
    booking: { id: "b1", refNo: "TVB-26-000001" },
    customer: { id: "c1", refNo: "TVC-000001", fullName: "Asha Patil" },
    issueDate: "2026-10-27",
    dueDate: "2026-11-10",
    total: gst.summary.taxable + gst.summary.tax,
    paid: 0,
    balance: gst.summary.taxable + gst.summary.tax,
    overdue: false,
    daysOverdue: 0,
    sentAt: null,
    createdAt: "2026-10-27T00:00:00.000Z",
    lines,
    adjustment: 0,
    subject: "Umrah package",
    notes: null,
    terms: null,
    itineraryId: null,
    ownsBooking: false,
    productType: "HOLIDAY",
    linesLocked: false,
    lead: null,
    customerEmail: null,
    payments: [],
    credited: 0,
    refundDue: 0,
    creditNotes: [],
    creditSummary: { credited: 0, net: gst.summary.taxable + gst.summary.tax, creditable: gst.summary.taxable + gst.summary.tax, lines: [] },
    gst,
    placeOfSupply: gst.placeOfSupply?.code ?? null,
  } as InvoiceDetail;
};

const render = async (inv: InvoiceDetail) => {
  const profile = companyProfileSchema.parse({ name: "Test Travels", legalName: "Test Travels Pvt Ltd", address: "1 FC Road, Pune", gstin: inv.gst?.seller.gstin });
  const service = new InvoicePdfService({ customer: { findUnique: async () => ({ phone: "+919876543210", email: "asha@example.com" }) } } as never, { detail: async () => inv, get: async () => inv } as never, { get: async () => profile } as never);
  return service.renderPublic("i1");
};

describe("invoice PDF", () => {
  it("renders a tax invoice, within and between states", async () => {
    for (const place of ["27", "29"]) {
      const { data, fileName } = await render(invoice(gstin("27", "AABCU9603R1Z"), place));
      expect(data.subarray(0, 5).toString()).toBe("%PDF-");
      expect(data.length).toBeGreaterThan(3_000);
      expect(fileName).toBe("TVV-26-27-000001.pdf");
    }
  });

  it("renders a plain invoice for a seller with no GSTIN", async () => {
    const { data } = await render(invoice(null, null));
    expect(data.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("an older invoice with no GST snapshot still renders", async () => {
    const { data } = await render({ ...invoice(null, null), gst: null, placeOfSupply: null });
    expect(data.subarray(0, 5).toString()).toBe("%PDF-");
  });
});
