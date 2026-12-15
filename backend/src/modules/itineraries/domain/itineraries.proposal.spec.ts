import { itineraryTotal } from "@mashkoor/shared";
import { describeDevice } from "../../../core/http/device";
import { ItinerariesService } from "./itineraries.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAY = 86_400_000;
const lines = [
  { kind: "HOTEL", description: "Makkah hotel", detail: null, quantity: 1, unitPrice: 50_000, currency: "INR", discount: 0, taxPercent: 5 },
  { kind: "OTHER", description: "Transfers", detail: null, quantity: 2, unitPrice: 4_000, currency: "INR", discount: 500, taxPercent: 18 },
];

function build(over: Row = {}) {
  const row: Row = {
    id: "it1", refNo: "QT-1", title: "Umrah 7 nights", status: "SHARED", shareToken: "tok", archivedAt: null, customerId: "c1", leadId: "l1", ownerId: "u1", relationshipManagerId: null,
    productType: "HOLIDAY", destination: "Makkah", travelFrom: null, travelTo: null, adults: 2, children: 0, days: [{ day: 1, title: "Arrive", description: "" }], lines,
    adjustment: -1_000, totalPrice: itineraryTotal(lines as never, -1_000), currency: "INR", inclusions: [], exclusions: [], terms: null, subject: "Umrah package", quoteDescription: "Hi", quoteNotes: "Note",
    fullPaymentDueDate: null, paymentSchedule: [{ label: "Deposit", dueDate: "2026-11-01", amount: 20_000 }], flights: [], hotels: [], showBreakup: true,
    validUntil: new Date(Date.now() + 5 * DAY), viewCount: 0, lastViewedAt: null, lastViewAlertAt: null, acceptedAt: null, acceptedBy: null, acceptedIp: null, acceptedDevice: null,
    declinedAt: null, declineReason: null, changesRequestedAt: null, changesRequestNote: null, ...over,
  };
  const views: Row[] = [];
  const mails: Row[] = [];
  const staffMails: Row[] = [];
  const timeline: string[] = [];
  const audits: string[] = [];
  const prisma = {
    itinerary: {
      findUnique: async ({ where }: Row) => (where.shareToken === row.shareToken ? { ...row } : null),
      update: async ({ data }: Row) => {
        for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in (v as Row) ? row[k] + (v as Row).increment : v;
        return { ...row };
      },
    },
    itineraryView: { create: async ({ data }: Row) => (views.push(data), data) },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
    customer: { findUnique: async () => ({ fullName: "Asha Patil", email: "asha@example.com" }) },
    lead: { findUnique: async () => null },
    user: { findUnique: async ({ where }: Row) => ({ name: "Priya Agent", email: "priya@x.in", phone: "+919800000001", id: where.id }) },
  };
  const company = { get: async () => ({ name: "Test Travels", brandName: null, phones: ["+910000000000"], email: "hi@x.in", address: "Pune", logoDataUrl: null, gstin: null, upiId: "test@upi", bank: { beneficiary: "Test Travels", bankName: "HDFC", accountNo: "123", ifsc: "HDFC0001", branch: null } }) };
  const service = new ItinerariesService(
    prisma as never, {} as never, {} as never, { record: async ({ action }: Row) => void audits.push(action) } as never,
    { record: async ({ body }: Row) => void timeline.push(body) } as never, {} as never, {} as never,
    { send: async (m: Row) => void mails.push(m), sendToStaff: async (_r: string[], b: () => Row) => void staffMails.push(b()) } as never,
    { get: (k: string) => (k === "APP_URL" ? "https://app.test" : undefined) } as never, company as never,
    { depositFor: async () => null } as never,
  );
  return { service, row, views, mails, staffMails, timeline, audits };
}

describe("the proposal page's data", () => {
  it("shows the stored total, with tax, discounts and the adjustment in it, like the PDF", async () => {
    const { service } = build();
    const p = await service.viewByToken("tok", { preview: true });
    // 52,500 + 8,850 - 1,000
    expect(p.totalPrice).toBe(60_350);
    expect(p.adjustment).toBe(-1_000);
    expect(p.lines).toHaveLength(2);
  });

  it("carries everything the PDF has: schedule, notes, bank and UPI, the consultant and the branding", async () => {
    const { service } = build();
    const p = await service.viewByToken("tok", { preview: true });
    expect(p).toMatchObject({
      subject: "Umrah package", description: "Hi", notes: "Note", showBreakup: true, hotelDistanceLabel: "From Haram",
      paymentSchedule: [{ label: "Deposit", dueDate: "2026-11-01", amount: 20_000 }],
      consultant: { name: "Priya Agent", phone: "+919800000001" },
      bank: { bankName: "HDFC", upiId: "test@upi" },
      company: { name: "Test Travels", address: "Pune" },
    });
  });

  it("is gone for a draft, an archived quotation and an unknown link", async () => {
    await expect(build({ status: "DRAFT" }).service.viewByToken("tok")).rejects.toMatchObject({ status: 404 });
    await expect(build({ archivedAt: new Date() }).service.viewByToken("tok")).rejects.toMatchObject({ status: 404 });
    await expect(build().service.viewByToken("nope")).rejects.toMatchObject({ status: 404 });
  });
});

describe("views and alerts", () => {
  it("counts a visit, logs its device, and tells the owner the first time only", async () => {
    const { service, row, views, mails, timeline } = build();
    await service.viewByToken("tok", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17) AppleWebKit Mobile Safari/604" });
    expect(row.viewCount).toBe(1);
    expect(views).toEqual([{ itineraryId: "it1", device: "Mobile · Safari" }]);
    expect(timeline).toEqual(["Customer opened quotation QT-1"]);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "priya@x.in", event: "itinerary.viewed", subject: expect.stringContaining("opened") });

    await service.viewByToken("tok");
    await service.viewByToken("tok");
    expect(row.viewCount).toBe(3);
    expect(mails).toHaveLength(1); // a quiet day: no more alerts
    expect(timeline).toHaveLength(1);
  });

  it("tells the owner again when the customer comes back after a day", async () => {
    const { service, row, mails } = build();
    await service.viewByToken("tok");
    row.lastViewAlertAt = new Date(Date.now() - 25 * 3_600_000);
    await service.viewByToken("tok");
    expect(mails).toHaveLength(2);
    expect(mails[1]!.subject).toContain("opened it again");
  });

  it("does not count or announce staff previewing their own proposal", async () => {
    const { service, row, views, mails } = build();
    await service.viewByToken("tok", { preview: true });
    expect(row.viewCount).toBe(0);
    expect(views).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it("does not alert once the proposal is accepted", async () => {
    const { service, mails } = build({ status: "ACCEPTED", viewCount: 3 });
    await service.viewByToken("tok");
    expect(mails).toHaveLength(0);
  });
});

describe("accepting", () => {
  it("records who, when, from where, and tells the team", async () => {
    const { service, row, mails, staffMails, timeline } = build();
    const p = await service.acceptByToken("tok", { name: "Asha Patil" }, { ip: "203.0.113.7", userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537" });
    expect(row).toMatchObject({ status: "ACCEPTED", acceptedBy: "Asha Patil", acceptedIp: "203.0.113.7", acceptedDevice: "Desktop · Chrome" });
    expect(row.acceptedAt).toBeInstanceOf(Date);
    expect(p).toMatchObject({ status: "ACCEPTED", acceptedBy: "Asha Patil" });
    expect(timeline).toContain("Asha Patil accepted quotation QT-1");
    expect(mails).toHaveLength(1);
    expect(staffMails).toHaveLength(1);
  });

  it("can't be done twice, after expiry, on a draft, or after declining", async () => {
    const twice = build();
    await twice.service.acceptByToken("tok", { name: "Asha" });
    await expect(twice.service.acceptByToken("tok", { name: "Asha" })).rejects.toThrow(/already been accepted/);
    await expect(build({ validUntil: new Date(Date.now() - 1000) }).service.acceptByToken("tok", { name: "Asha" })).rejects.toThrow(/expired/);
    await expect(build({ declinedAt: new Date() }).service.acceptByToken("tok", { name: "Asha" })).rejects.toThrow(/declined/);
    await expect(build({ status: "DRAFT" }).service.acceptByToken("tok", { name: "Asha" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("declining and asking for changes", () => {
  it("records a decline with its reason, tells the owner, and keeps the proposal open for follow-up", async () => {
    const { service, row, mails, timeline } = build();
    const p = await service.declineByToken("tok", "Found a cheaper option");
    expect(row).toMatchObject({ declinedAt: expect.any(Date), declineReason: "Found a cheaper option", status: "SHARED" });
    expect(p.declined).toBe(true);
    expect(timeline).toEqual(["Customer declined quotation QT-1: Found a cheaper option"]);
    expect(mails[0]).toMatchObject({ event: "itinerary.declined", text: expect.stringContaining("Found a cheaper option") });
  });

  it("is quiet the second time", async () => {
    const { service, mails } = build();
    await service.declineByToken("tok", null);
    await service.declineByToken("tok", "again");
    expect(mails).toHaveLength(1);
  });

  it("can't decline what is already accepted", async () => {
    await expect(build({ status: "ACCEPTED" }).service.declineByToken("tok", null)).rejects.toMatchObject({ status: 409 });
  });

  it("passes a change request to the owner and flags the proposal until it is shared again", async () => {
    const { service, row, mails, timeline } = build();
    const p = await service.requestChangesByToken("tok", "Can we add a day in Madinah?");
    expect(row).toMatchObject({ changesRequestNote: "Can we add a day in Madinah?" });
    expect(row.changesRequestedAt).toBeInstanceOf(Date);
    expect(p.changesRequested).toBe(true);
    expect(timeline[0]).toContain("Can we add a day in Madinah?");
    expect(mails).toHaveLength(1);
    await expect(build({ status: "ACCEPTED" }).service.requestChangesByToken("tok", "x y z")).rejects.toMatchObject({ status: 409 });
  });
});

describe("reading the browser's description", () => {
  it("gives a short, rough device label", () => {
    expect(describeDevice("Mozilla/5.0 (Linux; Android 13) AppleWebKit Chrome/120 Mobile Safari/537")).toBe("Mobile · Chrome");
    expect(describeDevice("Mozilla/5.0 (iPad; CPU OS 17) AppleWebKit Version/17 Safari/604")).toBe("Tablet · Safari");
    expect(describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64) Gecko Firefox/121")).toBe("Desktop · Firefox");
    expect(describeDevice("Mozilla/5.0 (Linux; Android 12) Mobile WhatsApp/2.23")).toBe("Mobile · WhatsApp");
    expect(describeDevice("")).toBeNull();
    expect(describeDevice(undefined)).toBeNull();
  });
});
