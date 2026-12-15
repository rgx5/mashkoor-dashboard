import { STAFF_FEATURES } from "@mashkoor/shared";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { ItinerariesService } from "./itineraries.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const user = (role: string, id = `u-${role}`) => ({ id, role, portal: "admin", partnerId: null, customerId: null, features: [...STAFF_FEATURES] }) as never;
const SUPER = user("SUPER_ADMIN");
const SALES = user("SALES_AGENT", "agent-1");

function build(over: Row = {}, opts: { email?: string | null; depositPercent?: number; existingLink?: Row | null } = {}) {
  const row: Row = {
    id: "it1", refNo: "QT-7", title: "Umrah 7 nights", status: "ACCEPTED", archivedAt: null, ownerId: "agent-1", customerId: "c1", leadId: "l1", isTemplate: false, convertedBookingId: null,
    totalPrice: 80_000, paymentSchedule: [], days: [], lines: [], inclusions: [], exclusions: [], views: [], customer: { id: "c1", fullName: "Asha Patil" }, lead: null, owner: null, relationshipManager: null,
    productType: "HOLIDAY", tripType: "FIT", destination: null, travelFrom: null, travelTo: null, adults: 1, children: 0, flights: [], hotels: [], showBreakup: true, adjustment: 0, ...over,
  };
  const links: Row[] = [];
  const mails: Row[] = [];
  const timeline: string[] = [];
  const converted: string[] = [];
  const prisma = {
    itinerary: { findUnique: async () => ({ ...row }), findUniqueOrThrow: async () => ({ ...row }) },
    customer: { findUnique: async () => ({ fullName: "Asha Patil", email: opts.email === undefined ? "asha@example.com" : opts.email }) },
  };
  const company = { get: async () => ({ depositPercent: opts.depositPercent ?? 25, bank: { beneficiary: "Test", bankName: "HDFC", accountNo: "1", ifsc: "H1", branch: null }, upiId: "t@upi" }) };
  const paymentLinks = {
    depositFor: async () => (links.at(-1) ? { ...links.at(-1)!, token: "t" } : null),
    createForItinerary: async (_a: unknown, input: Row) => {
      const existing = links.find((l) => l.amount === input.amount && l.status === "ACTIVE");
      if (existing || opts.existingLink) return (existing ?? opts.existingLink) as Row;
      const l = { id: `pl${links.length + 1}`, bookingId: input.bookingId, amount: input.amount, status: "ACTIVE", url: `https://app.test/pay/tok${links.length + 1}`, note: input.note, expiresAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), paidAt: null, createdAt: new Date().toISOString() };
      links.push(l);
      return l;
    },
  };
  const service = new ItinerariesService(
    prisma as never, new AbilityFactory(), {} as never, { record: async () => undefined } as never, { record: async ({ body }: Row) => void timeline.push(body) } as never, {} as never, {} as never,
    { send: async (m: Row) => void mails.push(m) } as never, { get: () => "https://app.test" } as never, company as never, paymentLinks as never,
  );
  // Making the booking is the existing, separately tested conversion; here it only has to be called once and move the quotation on.
  jest.spyOn(service, "convertToBooking").mockImplementation(async () => {
    converted.push("b1");
    row.status = "CONVERTED";
    row.convertedBookingId = "b1";
    return { itinerary: {} as never, bookingId: "b1" };
  });
  return { service, row, links, mails, timeline, converted };
}

describe("the suggested deposit", () => {
  const { service } = build();
  it("is the quotation's first instalment when it has one", () => {
    expect(service.depositSuggestion({ totalPrice: 80_000, paymentSchedule: [{ label: "Deposit", amount: 20_000 }, { label: "Balance", amount: 60_000 }] }, 25)).toEqual({ amount: 20_000, source: "schedule" });
  });
  it("is the company's percentage of the total when it has none", () => {
    expect(service.depositSuggestion({ totalPrice: 80_000, paymentSchedule: [] }, 25)).toEqual({ amount: 20_000, source: "percent" });
    expect(service.depositSuggestion({ totalPrice: 1_001, paymentSchedule: [] }, 25)).toEqual({ amount: 250, source: "percent" });
  });
  it("never asks for more than the total, or less than one rupee", () => {
    expect(service.depositSuggestion({ totalPrice: 5_000, paymentSchedule: [{ label: "x", amount: 9_000 }] }, 25).amount).toBe(5_000);
    expect(service.depositSuggestion({ totalPrice: 3, paymentSchedule: [] }, 1).amount).toBe(1);
    expect(service.depositSuggestion({ totalPrice: 80_000, paymentSchedule: [{ label: "Free", amount: 0 }] }, 10)).toEqual({ amount: 8_000, source: "percent" });
  });
});

describe("create the booking and send the deposit link", () => {
  it("makes the booking, the link at the suggested amount, and emails the customer", async () => {
    const { service, converted, links, mails, timeline } = build();
    const result = await service.collectDeposit(SUPER, "it1", { send: true });
    expect(converted).toHaveLength(1);
    expect(result).toMatchObject({ bookingId: "b1", emailed: true, link: { amount: 20_000, url: expect.stringContaining("/pay/") } });
    expect(links).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "asha@example.com", event: "itinerary.deposit", subject: expect.stringContaining("Umrah 7 nights") });
    expect(mails[0].text).toContain("/pay/tok1");
    expect(mails[0].text).toContain("HDFC"); // bank details alongside the button
    expect(timeline[0]).toContain("Deposit link for ₹20,000");
    expect(result.itinerary.deposit).toMatchObject({ suggested: { amount: 20_000, source: "percent" }, link: { amount: 20_000 }, bookingId: "b1" });
  });

  it("uses the amount staff typed instead", async () => {
    const { service } = build();
    expect((await service.collectDeposit(SUPER, "it1", { send: false, amount: 12_345 })).link.amount).toBe(12_345);
  });

  it("can skip the email, and says when the customer has no address", async () => {
    const quiet = build();
    expect(await quiet.service.collectDeposit(SUPER, "it1", { send: false })).toMatchObject({ emailed: false });
    expect(quiet.mails).toHaveLength(0);
    const none = build({}, { email: null });
    expect(await none.service.collectDeposit(SUPER, "it1", { send: true })).toMatchObject({ emailed: false, reason: expect.stringMatching(/no email/) });
  });

  it("does not make a second booking or a second link when pressed again", async () => {
    const { service, converted, links } = build();
    await service.collectDeposit(SUPER, "it1", { send: false });
    await service.collectDeposit(SUPER, "it1", { send: false });
    expect(converted).toHaveLength(1);
    expect(links).toHaveLength(1);
  });

  it("only works once the customer has accepted", async () => {
    for (const status of ["SHARED", "DRAFT"]) {
      const { service, converted } = build({ status });
      await expect(service.collectDeposit(SUPER, "it1", { send: true })).rejects.toThrow(/hasn't accepted/);
      expect(converted).toHaveLength(0);
    }
  });

  it("carries on for a quotation that already has its booking", async () => {
    const { service, converted } = build({ status: "CONVERTED", convertedBookingId: "b9" });
    expect((await service.collectDeposit(SUPER, "it1", { send: false })).bookingId).toBe("b9");
    expect(converted).toHaveLength(0);
  });

  it("refuses before making anything when the person isn't allowed to collect payments", async () => {
    const { service, converted, links } = build();
    // An agent who can edit quotations and bookings, but has the Payments area switched off.
    const noPayments = { id: "agent-1", role: "SALES_AGENT", portal: "admin", partnerId: null, customerId: null, features: ["quotations", "bookings", "leads", "customers"] } as never;
    await expect(service.collectDeposit(noPayments, "it1", { send: true })).rejects.toMatchObject({ status: 403 });
    expect(converted).toHaveLength(0);
    expect(links).toHaveLength(0);
  });

  it("lets a sales agent do it on their own quotation", async () => {
    const { service } = build({ ownerId: "agent-1" });
    await expect(service.collectDeposit(SALES, "it1", { send: false })).resolves.toBeDefined();
  });
});
