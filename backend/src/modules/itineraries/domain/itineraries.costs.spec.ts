import { itineraryUpdateSchema, STAFF_FEATURES } from "@mashkoor/shared";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { normalizeLines } from "../../invoices/domain/invoices.service";
import { ItinerariesService } from "./itineraries.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const user = (role: string, id = `u-${role}`) => ({ id, role, portal: "admin", partnerId: null, customerId: null, features: [...STAFF_FEATURES] }) as never;
const MANAGER = user("OPS_MANAGER");
const SALES = user("SALES_AGENT", "agent-1");

const line = (over: Row = {}): Row => ({ id: "a", kind: "OTHER", description: "Makkah hotel", detail: null, quantity: 2, unitPrice: 1_000, unitCost: 700, currency: "INR", discount: 0, taxPercent: 0, ...over });

function build(over: Row = {}) {
  const row: Row = {
    id: "it1", refNo: "QT-1", title: "Umrah 7 nights", status: "DRAFT", archivedAt: null, ownerId: "agent-1", customerId: "c1", leadId: null, isTemplate: false, convertedBookingId: null,
    totalPrice: 2_000, paymentSchedule: [], days: [], lines: [line()], inclusions: [], exclusions: [], views: [], customer: { id: "c1", fullName: "Asha Patil" }, lead: null, owner: null, relationshipManager: null,
    productType: "HOLIDAY", tripType: "FIT", destination: null, travelFrom: null, travelTo: null, adults: 1, children: 0, flights: [], hotels: [], showBreakup: true, adjustment: 0, shareToken: "tok", validUntil: null, relationshipManagerId: null, ...over,
  };
  const created: Row[] = [];
  const bookings: Row[] = [];
  const itinerary = {
    findUnique: async () => ({ ...row }),
    findUniqueOrThrow: async ({ where }: Row) => ({ ...(created.find((c) => c.id === where.id) ?? row) }),
    update: async ({ data }: Row) => Object.assign(row, data),
    updateMany: async ({ data }: Row) => (Object.assign(row, data), { count: 1 }),
    create: async ({ data }: Row) => {
      const copy = { ...row, ...data, id: "copy" };
      created.push(copy);
      return copy;
    },
  };
  const rates = (cost: number) => ({ findMany: async ({ where }: Row) => (where.id.in as string[]).map((id) => ({ id, costPrice: cost })) });
  const prisma = { itinerary, ratePeriod: rates(400), flightSeatBlock: rates(7_000), transportOption: rates(900), lead: { findUnique: async () => null }, user: { findUnique: async () => null }, customer: { findUnique: async () => null }, $transaction: async (fn: (tx: Row) => unknown) => fn({ itinerary }) };
  const service = new ItinerariesService(
    prisma as never, new AbilityFactory(), { next: async () => "QT-2" } as never, { record: async () => undefined } as never, { record: async () => undefined } as never,
    { findAccessible: async () => ({}) } as never,
    { createRecord: async (_actor: unknown, input: Row, _tx: unknown, from: Row) => (bookings.push({ input, from }), { id: "b1", refNo: "TVB-1" }) } as never,
    {} as never, { get: () => "https://app.test" } as never,
    { get: async () => ({ bank: {}, phones: [], depositPercent: 25, defaultTerms: null, name: "Test" }) } as never,
    { depositFor: async () => null } as never,
  );
  return { service, row, created, bookings };
}

const save = (service: ItinerariesService, actor: never, lines: Row[]) => service.update(actor, "it1", itineraryUpdateSchema.parse({ lines }));

describe("who sees a quotation line's cost", () => {
  it("shows it to someone who manages bookings and hides it from sales", async () => {
    const { service } = build();
    expect((await service.get(MANAGER, "it1")).lines[0]!.unitCost).toBe(700);
    expect((await service.get(SALES, "it1")).lines[0]).not.toHaveProperty("unitCost");
  });

  it("never puts it on the customer's link", async () => {
    const { service } = build({ status: "SHARED" });
    const shared = await service.viewByToken("tok", { preview: true });
    expect(shared.lines).toHaveLength(1);
    expect(JSON.stringify(shared)).not.toContain("unitCost");
    expect((await service.detailForToken("tok")).lines[0]).not.toHaveProperty("unitCost");
  });

  it("is left behind when quotation lines become invoice lines", () => {
    expect(normalizeLines([line()])[0]).not.toHaveProperty("unitCost");
    expect(normalizeLines([line()])[0]).toMatchObject({ id: "a" });
  });
});

describe("saving lines", () => {
  it("keeps the cost when someone who can't see it saves, and ignores any cost they send", async () => {
    const { service, row } = build();
    await save(service, SALES, [line({ unitCost: 1, unitPrice: 1_200 }), line({ id: undefined, description: "Visa", unitCost: 5 })]);
    expect(row.lines[0]).toMatchObject({ id: "a", unitCost: 700, unitPrice: 1_200 });
    expect(row.lines[1]).toMatchObject({ unitCost: null, id: expect.any(String) });
  });

  it("keeps the cost through a reorder", async () => {
    const { service, row } = build({ lines: [line(), line({ id: "b", unitCost: 300 })] });
    await save(service, SALES, [line({ id: "b", unitCost: undefined }), line({ unitCost: undefined })]);
    expect(row.lines.map((l: Row) => [l.id, l.unitCost])).toEqual([["b", 300], ["a", 700]]);
  });

  it("lets a manager set, clear or leave a cost, and gives a copied line its own id", async () => {
    const { service, row } = build();
    await save(service, MANAGER, [line({ unitCost: undefined })]);
    expect(row.lines[0].unitCost).toBe(700);
    await save(service, MANAGER, [line({ unitCost: 850 }), line({ unitCost: 850 })]);
    expect(row.lines.map((l: Row) => l.unitCost)).toEqual([850, 850]);
    expect(row.lines[1].id).not.toBe(row.lines[0].id);
    await save(service, MANAGER, [line({ unitCost: null })]);
    expect(row.lines[0].unitCost).toBeNull();
  });

  it("copies costs to a duplicate made by someone who can't see them", async () => {
    const { service, created } = build({ isTemplate: true, ownerId: null, customerId: null });
    const copy = await service.duplicate(SALES, "it1", {});
    expect(created[0]!.lines[0]).toMatchObject({ unitCost: 700 });
    expect(copy.lines[0]).not.toHaveProperty("unitCost");
  });
});

describe("cost from inventory", () => {
  const room = "11111111-1111-4111-8111-111111111111";
  const bus = "22222222-2222-4222-8222-222222222222";
  const hotel = (over: Row = {}) => line({ id: undefined, unitCost: undefined, kind: "HOTEL", attrs: { ratePeriodId: room, checkIn: "2026-12-01", checkOut: "2026-12-04" }, ...over });

  it("fills a picked room for the whole stay, and a picked vehicle, even for sales", async () => {
    const { service, row } = build({ lines: [] });
    await save(service, SALES, [hotel(), line({ id: undefined, unitCost: undefined, kind: "TRANSPORT", attrs: { transportId: bus } })]);
    expect(row.lines.map((l: Row) => l.unitCost)).toEqual([3 * 400, 900]);
  });

  it("replaces the cost when the stay changes, and drops it when the line is retyped", async () => {
    const { service, row } = build({ lines: [hotel({ id: "h", unitCost: 1_200 })] });
    await save(service, SALES, [hotel({ id: "h", attrs: { ratePeriodId: room, checkIn: "2026-12-01", checkOut: "2026-12-06" } })]);
    expect(row.lines[0].unitCost).toBe(5 * 400);
    await save(service, SALES, [hotel({ id: "h", attrs: { hotel: "Typed by hand" } })]);
    expect(row.lines[0].unitCost).toBeNull();
  });

  it("keeps a figure a manager entered", async () => {
    const { service, row } = build({ lines: [] });
    await save(service, MANAGER, [hotel({ unitCost: 999 })]);
    expect(row.lines[0].unitCost).toBe(999);
  });

  it("ignores a reference that isn't a record id", async () => {
    const { service, row } = build({ lines: [] });
    await save(service, SALES, [hotel({ attrs: { ratePeriodId: "not-an-id" } })]);
    expect(row.lines[0].unitCost).toBeNull();
  });

  it("fills an older quotation at the moment it is booked, and marks an entered zero as complete", async () => {
    const { service, bookings } = build({ status: "ACCEPTED", totalPrice: 4_000, lines: [hotel({ id: "h", quantity: 2 }), line({ id: "fee", description: "Service fee", unitCost: 0 })] });
    await service.convertToBooking(SALES, "it1");
    expect(bookings[0]!.input.items[0]).toMatchObject({ costPrice: 1_200 });
    expect(bookings[0]!.input.items[1]).toMatchObject({ costPrice: 0, meta: { noSupplierCost: true } });
  });
});

describe("turning a quotation into a booking", () => {
  it("carries each cost across, even when sales press the button", async () => {
    const { service, bookings } = build({ status: "ACCEPTED" });
    await service.convertToBooking(SALES, "it1");
    expect(bookings[0]!.input.items).toEqual([{ type: "OTHER", description: "Makkah hotel", quantity: 2, costPrice: 700, sellPrice: 1_000 }]);
    expect(bookings[0]!.from).toEqual({ quoted: true, surcharge: 0 });
  });

  it("makes the booking total what was quoted, with an added amount or a discount", async () => {
    const up = build({ status: "ACCEPTED", adjustment: 500, totalPrice: 2_500 });
    await up.service.convertToBooking(MANAGER, "it1");
    expect(up.bookings[0]!.from.surcharge).toBe(500);
    expect(up.bookings[0]!.input.discount).toBe(0);

    const down = build({ status: "ACCEPTED", adjustment: -300, totalPrice: 1_700 });
    await down.service.convertToBooking(MANAGER, "it1");
    expect(down.bookings[0]!.from.surcharge).toBe(0);
    expect(down.bookings[0]!.input.discount).toBe(300);
  });

  it("makes up rupees lost when a line doesn't divide by its quantity", async () => {
    const { service, bookings } = build({ status: "ACCEPTED", lines: [line({ quantity: 3, unitPrice: 1_000, discount: 1 })], totalPrice: 2_999 });
    await service.convertToBooking(MANAGER, "it1");
    const { input, from } = bookings[0]!;
    expect(input.items[0].sellPrice * 3 + from.surcharge - input.discount).toBe(2_999);
  });
});
