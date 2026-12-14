import { buildInvoiceGst, gstinCheckChar, STAFF_FEATURES } from "@mashkoor/shared";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { creditedOf, creditSummary } from "./credit-note-math";
import { CreditNotesService } from "./credit-notes.service";
import { balanceOf, refundDueOf } from "./invoice-math";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const user = (role: string) => ({ id: `u-${role}`, role, portal: "admin", partnerId: null, customerId: null, features: [...STAFF_FEATURES] }) as never;
const SUPER = user("SUPER_ADMIN");
const ACCOUNTS = user("ACCOUNTS");
const OPS = user("OPS_MANAGER");
const SALES = user("SALES_AGENT");

const gstin = (s: string, b: string) => `${s}${b}${gstinCheckChar(`${s}${b}`)}`;
const lines = [
  { kind: "HOTEL", description: "Makkah hotel", detail: null, quantity: 1, unitPrice: 50_000, currency: "INR", discount: 0, taxPercent: 5, sac: "9963" },
  { kind: "OTHER", description: "Transfers", detail: null, quantity: 2, unitPrice: 4_000, currency: "INR", discount: 500, taxPercent: 18, sac: null },
];
// 50,000 + 5% = 52,500; (8,000 - 500) + 18% = 8,850; total 61,350
const invoiceGst = (place = "27") => buildInvoiceGst({ seller: { name: "Seller", gstin: gstin("27", "AABCU9603R1Z") }, buyer: { name: "Asha", gstin: gstin("29", "BBBCK1234Q1Z") }, placeOfSupply: place, lines: lines as never });

function build(over: Row = {}) {
  const notes: Row[] = [];
  const bookings = { totalSell: 61_350 };
  const payments: Row[] = over.payments ?? [];
  const audits: string[] = [];
  const emails: Row[] = [];
  const invoice = {
    id: "inv1",
    refNo: "TVV/26-27/000001",
    status: "ISSUED",
    bookingId: "b1",
    customerId: "c1",
    leadId: null,
    issueDate: new Date("2026-10-01T00:00:00Z"),
    lines,
    adjustment: 0,
    total: 61_350,
    gst: invoiceGst(),
    booking: { id: "b1", refNo: "TVB-1", totalSell: bookings.totalSell },
    ...over.invoice,
  };
  const customer = { id: "c1", refNo: "TVC-1", fullName: "Asha Patil", email: over.noEmail ? null : "asha@example.com" };
  const invoiceView = () => ({ ...invoice, payments, creditNotes: notes.map((n) => ({ status: n.status, total: n.total })), booking: { id: "b1", refNo: "TVB-1", totalSell: bookings.totalSell } });
  const tx = {
    $executeRaw: async () => 1,
    setting: { findUnique: async () => null },
    $queryRaw: async () => [],
    invoice: { findUniqueOrThrow: async () => ({ ...invoice, creditNotes: notes, booking: { id: "b1", totalSell: bookings.totalSell } }) },
    booking: {
      update: async ({ data }: Row) => {
        if (data.totalSell.decrement !== undefined) bookings.totalSell -= data.totalSell.decrement;
        if (data.totalSell.increment !== undefined) bookings.totalSell += data.totalSell.increment;
        return {};
      },
    },
    creditNote: {
      create: async ({ data }: Row) => {
        const n = { id: `cn${notes.length + 1}`, status: "ISSUED", createdAt: new Date(), sentAt: null, cancelledAt: null, ...data, issueDate: data.issueDate ?? new Date() };
        notes.push(n);
        return n;
      },
      findUniqueOrThrow: async ({ where }: Row) => ({ ...notes.find((n) => n.id === where.id), invoice: { ...invoice, id: "inv1", bookingId: "b1" } }),
      update: async ({ where, data }: Row) => Object.assign(notes.find((n) => n.id === where.id)!, data),
    },
    payment: { count: async ({ where }: Row) => payments.filter((p) => p.direction === where.direction && p.createdAt >= where.createdAt.gte).length },
  };
  const prisma = {
    invoice: { findUnique: async () => invoice },
    creditNote: {
      findUnique: async ({ where }: Row) => {
        const n = notes.find((x) => x.id === where.id);
        return n ? { ...n, invoice } : null;
      },
      findUniqueOrThrow: async ({ where }: Row) => ({ ...notes.find((n) => n.id === where.id), invoice: invoiceView(), customer }),
      update: tx.creditNote.update,
    },
    $transaction: async (fn: (t: unknown) => unknown) => fn(tx),
  };
  const sequences = { next: async (_k: string, _t: unknown, at: Date) => `TVN/${at.toISOString().slice(0, 4)}/00000${notes.length + 1}` };
  const service = new CreditNotesService(
    prisma as never,
    new AbilityFactory(),
    sequences as never,
    { record: async ({ action }: Row) => void audits.push(action) } as never,
    { record: async () => undefined } as never,
    { send: async (m: Row) => void emails.push(m) } as never,
    { creditNotePdfUrl: () => "https://x/pdf" } as never,
  );
  return { service, notes, bookings, audits, emails, payments };
}

const credit = (lineAmounts: [number, number][], over: Row = {}) => ({ invoiceId: "inv1", reason: "Hotel cancelled", issueDate: null, adjustment: 0, lines: lineAmounts.map(([lineIndex, amount]) => ({ lineIndex, amount })), ...over }) as never;

describe("issuing a credit note", () => {
  it("credits part of a line, reverses GST at the invoice's rates, and takes it off the booking", async () => {
    const { service, bookings } = build();
    const note = await service.create(ACCOUNTS, credit([[0, 10_000]]));
    // 10,000 + 5% tax; the invoice is Maharashtra seller -> place of supply 27, so CGST + SGST
    expect(note.total).toBe(10_500);
    expect(note.gst).toMatchObject({ placeOfSupply: { code: "27" }, summary: { mode: "INTRA", taxable: 10_000, cgst: 250, sgst: 250, tax: 500 } });
    expect(note.lines[0]).toMatchObject({ lineIndex: 0, description: "Makkah hotel", sac: "9963", taxPercent: 5, unitPrice: 10_000, quantity: 1 });
    expect(bookings.totalSell).toBe(61_350 - 10_500);
  });

  it("uses IGST when the invoice was an interstate sale", async () => {
    const { service } = build({ invoice: { gst: invoiceGst("29") } });
    const note = await service.create(SUPER, credit([[1, 3_000]]));
    expect(note.gst!.summary).toMatchObject({ mode: "INTER", igst: 540, cgst: 0 });
    expect(note.total).toBe(3_540);
  });

  it("crediting every line in full takes back exactly the invoice total", async () => {
    const { service, bookings } = build();
    const note = await service.create(SUPER, credit([[0, 50_000], [1, 7_500]]));
    expect(note.total).toBe(61_350);
    expect(bookings.totalSell).toBe(0);
  });

  it("never lets a line, or the invoice, be credited for more than it has left", async () => {
    const { service } = build();
    await service.create(SUPER, credit([[0, 40_000]]));
    await expect(service.create(SUPER, credit([[0, 10_001]]))).rejects.toMatchObject({ status: 409 });
    await expect(service.create(SUPER, credit([[1, 7_501]]))).rejects.toMatchObject({ status: 409 });
    await service.create(SUPER, credit([[0, 10_000]])); // exactly what is left
    await expect(service.create(SUPER, credit([[0, 1]]))).rejects.toThrow(/already been credited in full/);
  });

  it("caps the total including an adjustment, and refuses a nonsense line", async () => {
    const { service } = build();
    await expect(service.create(SUPER, credit([[0, 50_000], [1, 7_500]], { adjustment: 100 }))).rejects.toThrow(/left to credit/);
    await expect(service.create(SUPER, credit([[9, 100]]))).rejects.toThrow(/isn't on this invoice/);
    await expect(service.create(SUPER, credit([[0, 100], [0, 100]]))).rejects.toThrow(/listed twice/);
  });

  it("refuses a date in the future or before the invoice, and a cancelled invoice", async () => {
    const { service } = build();
    await expect(service.create(SUPER, credit([[0, 100]], { issueDate: "2099-01-01" }))).rejects.toMatchObject({ status: 409 });
    await expect(service.create(SUPER, credit([[0, 100]], { issueDate: "2026-09-01" }))).rejects.toMatchObject({ status: 409 });
    const cancelled = build({ invoice: { status: "CANCELLED" } });
    await expect(cancelled.service.create(SUPER, credit([[0, 100]]))).rejects.toThrow(/cancelled/);
  });

  it("numbers the credit note by the financial year of its own date, in India", async () => {
    const { service } = build({ invoice: { issueDate: new Date("2026-03-01T00:00:00Z") } });
    const note = await service.create(SUPER, credit([[0, 100]], { issueDate: "2026-04-01" }));
    expect(note.refNo).toMatch(/^TVN\/2026\//);
  });

  it("is for Super Admin and Accounts only", async () => {
    const { service } = build();
    await expect(service.create(OPS, credit([[0, 100]]))).rejects.toMatchObject({ status: 403 });
    await expect(service.create(SALES, credit([[0, 100]]))).rejects.toMatchObject({ status: 403 });
    await expect(service.create(ACCOUNTS, credit([[0, 100]]))).resolves.toBeDefined();
  });

  it("keeps an audit trail", async () => {
    const { service, audits } = build();
    const note = await service.create(ACCOUNTS, credit([[0, 100]]));
    await service.cancel(ACCOUNTS, note.id);
    expect(audits).toEqual(["credit_note.created", "credit_note.cancelled"]);
  });
});

describe("cancelling a credit note", () => {
  it("puts back exactly what it took off the booking, and frees the line to be credited again", async () => {
    const { service, bookings } = build();
    const note = await service.create(SUPER, credit([[0, 20_000]]));
    expect(bookings.totalSell).toBe(61_350 - 21_000);
    expect((await service.cancel(SUPER, note.id)).status).toBe("CANCELLED");
    expect(bookings.totalSell).toBe(61_350);
    await expect(service.create(SUPER, credit([[0, 50_000]]))).resolves.toBeDefined();
  });

  it("is a no-op the second time, so the booking isn't restored twice", async () => {
    const { service, bookings } = build();
    const note = await service.create(SUPER, credit([[0, 20_000]]));
    await service.cancel(SUPER, note.id);
    await service.cancel(SUPER, note.id);
    expect(bookings.totalSell).toBe(61_350);
  });

  it("is refused once a refund has gone out since", async () => {
    const payments: Row[] = [];
    const { service } = build({ payments });
    const note = await service.create(SUPER, credit([[0, 20_000]]));
    payments.push({ direction: "REFUND", createdAt: new Date(Date.now() + 1000), status: "VERIFIED", amount: 1 });
    await expect(service.cancel(SUPER, note.id)).rejects.toThrow(/refund/);
  });
});

describe("the invoice after credit notes", () => {
  const inv = { status: "ISSUED", total: 61_350 };
  const issued = [{ status: "ISSUED", total: 10_500, lines: [{ lineIndex: 0, unitPrice: 10_000 }] }];

  it("balance and refund due follow the net, and cancelled credit notes count for nothing", () => {
    const withCredit = { ...inv, creditNotes: issued };
    expect(balanceOf(withCredit, 0)).toBe(50_850);
    expect(balanceOf(withCredit, 50_850)).toBe(0);
    expect(refundDueOf(withCredit, 61_350)).toBe(10_500);
    const cancelledOnly = { ...inv, creditNotes: [{ status: "CANCELLED", total: 10_500 }] };
    expect(balanceOf(cancelledOnly, 0)).toBe(61_350);
    expect(creditedOf(cancelledOnly.creditNotes)).toBe(0);
    expect(balanceOf(inv, 0)).toBe(61_350);
  });

  it("tells what is left on each line", () => {
    const summary = creditSummary(inv, lines as never, issued);
    expect(summary).toMatchObject({ credited: 10_500, net: 50_850, creditable: 50_850 });
    expect(summary.lines.map((l) => l.remaining)).toEqual([40_000, 7_500]);
  });
});

describe("emailing a credit note", () => {
  it("sends it with the refund due when the customer has overpaid", async () => {
    const payments: Row[] = [{ status: "VERIFIED", direction: "COLLECTION", amount: 61_350 }];
    const { service, emails } = build({ payments });
    const note = await service.create(SUPER, credit([[0, 10_000]]));
    expect(await service.send(SUPER, note.id)).toEqual({ sent: true });
    expect(emails[0]).toMatchObject({ to: "asha@example.com", subject: expect.stringContaining("Credit note"), entityType: "CreditNote" });
    expect(emails[0].text).toContain("Refund due");
  });

  it("says so when the customer has no email, and does not send", async () => {
    const { service, emails } = build({ noEmail: true });
    const note = await service.create(SUPER, credit([[0, 100]]));
    expect(await service.send(SUPER, note.id)).toMatchObject({ sent: false });
    expect(emails).toHaveLength(0);
  });
});
