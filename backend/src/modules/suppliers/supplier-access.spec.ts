import { subject } from "@casl/ability";
import { financeEntryInputSchema, STAFF_FEATURES, STAFF_ROLES, supplierInputSchema, supplierNameKey, supplierUpdateSchema, type Role } from "@mashkoor/shared";
import { AbilityFactory } from "../../core/rbac/ability.factory";
import { BookingsService } from "../bookings/domain/bookings.service";
import { InvoicesService } from "../invoices/domain/invoices.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const SUPPLIER = "0199b1de-0000-7000-8000-000000000001";
const person = (role: Role, features: readonly string[] = STAFF_FEATURES) => ({
  id: "u-1",
  role,
  portal: role.startsWith("PARTNER") ? "b2b" : role === "CUSTOMER" ? "b2c" : "admin",
  partnerId: role.startsWith("PARTNER") ? "p-1" : null,
  customerId: role === "CUSTOMER" ? "c-1" : null,
  features: [...features],
});
const can = (role: Role, action: "read" | "create" | "update" | "delete", features?: readonly string[]) => new AbilityFactory().forUser(person(role, features) as never).can(action, "Supplier");

describe("who may use supplier records", () => {
  it.each([
    ["SUPER_ADMIN", ["read", "create", "update", "delete"]],
    ["OPS_MANAGER", ["read", "create", "update", "delete"]],
    ["ACCOUNTS", ["read", "create", "update"]],
    ["VISA_DOCS", ["read"]],
    ["SALES_AGENT", []],
    ["SUPPORT", []],
    ["CONTENT", []],
    ["PARTNER_ADMIN", []],
    ["PARTNER_USER", []],
    ["CUSTOMER", []],
  ] as const)("%s", (role, allowed) => {
    expect((["read", "create", "update", "delete"] as const).filter((action) => can(role, action))).toEqual(allowed);
  });

  it("covers every staff role above", () => {
    expect(STAFF_ROLES).toHaveLength(7);
  });

  it("lets accounts or bookings staff read them, but only the Suppliers area change them", () => {
    expect(can("OPS_MANAGER", "read", ["bookings"])).toBe(true);
    expect(can("OPS_MANAGER", "update", ["bookings"])).toBe(false);
    expect(can("OPS_MANAGER", "update", ["suppliers"])).toBe(true);
    expect(can("ACCOUNTS", "create", ["accounts"])).toBe(false);
    expect(can("OPS_MANAGER", "read", ["leads"])).toBe(false);
  });
});

describe("what is accepted for a supplier", () => {
  it("tidies the name and compares it ignoring case and spacing", () => {
    expect(supplierInputSchema.parse({ name: "  Taj   Holidays " }).name).toBe("Taj Holidays");
    expect(supplierNameKey(" TAJ  holidays")).toBe(supplierNameKey("Taj Holidays"));
  });

  it("checks tax numbers, and treats blanks as not given", () => {
    const parsed = supplierInputSchema.parse({ name: "Taj", gstin: "", pan: "abcde1234f", paymentTermsDays: "" });
    expect(parsed).toMatchObject({ gstin: null, pan: "ABCDE1234F", paymentTermsDays: null });
    expect(supplierInputSchema.safeParse({ name: "Taj", gstin: "27ABCDE" }).success).toBe(false);
    expect(supplierInputSchema.safeParse({ name: "Taj", pan: "12345" }).success).toBe(false);
    expect(supplierInputSchema.safeParse({ name: "Taj", paymentTermsDays: 400 }).success).toBe(false);
  });

  it("leaves what an update doesn't mention alone", () => {
    expect(supplierUpdateSchema.parse({ city: "Goa" })).toEqual({ city: "Goa" });
  });

  it("takes a supplier record in place of a typed name, only on supplier money", () => {
    const entry = { amount: 100, entryDate: "2026-01-05", method: "CASH" };
    expect(financeEntryInputSchema.safeParse({ ...entry, category: "SUPPLIER_PAYMENT", supplierId: SUPPLIER }).success).toBe(true);
    expect(financeEntryInputSchema.safeParse({ ...entry, category: "SUPPLIER_PAYMENT" }).success).toBe(false);
    expect(financeEntryInputSchema.safeParse({ ...entry, category: "OFFICE", supplierId: SUPPLIER }).success).toBe(false);
  });
});

describe("a booking item's supplier", () => {
  function build(over: Row = {}, supplier: Row | null = { archivedAt: null }) {
    const item: Row = { id: "i1", bookingId: "b1", type: "OTHER", description: "Hotel", quantity: 1, costPrice: 500, sellPrice: 900, meta: null, supplierId: null, confirmationNo: null, ratePeriodId: null, flightSeatBlockId: null };
    const booking: Row = {
      id: "b1", refNo: "TVB-1", status: "IN_PROGRESS", ownerId: "u-1", customerId: "c-1", partnerId: "p-1", totalSell: 900, totalCost: 500, discount: 0, cancellationFee: 0, currency: "INR", source: "PHONE", productType: "HOLIDAY", tripType: "FIT",
      createdAt: new Date(), updatedAt: new Date(), travelFrom: null, travelTo: null, cancelledAt: null, cancelRequestedAt: null, customer: { id: "c-1", refNo: "C", fullName: "Asha", phone: "1" }, lead: null, owner: null, travelers: [],
      items: [{ ...item, package: null, flightSeatBlock: null, ratePeriod: null, supplier: { id: SUPPLIER, name: "Taj Holidays" }, confirmationNo: "CNF-77" }],
      ...over,
    };
    const itemUpdates: Row[] = [];
    const tx = { booking: { update: async () => ({}) }, bookingItem: { update: async ({ data }: Row) => void itemUpdates.push(data) } };
    const prisma = {
      booking: { findUnique: async () => booking, findUniqueOrThrow: async () => booking },
      bookingItem: { findUnique: async () => item },
      supplier: { findUnique: async () => supplier },
      $transaction: async (fn: (t: Row) => unknown) => fn(tx),
    };
    const noop = { record: async () => undefined };
    const service = new BookingsService(prisma as never, new AbilityFactory(), {} as never, noop as never, noop as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    return { service, itemUpdates };
  }

  it.each(["SUPER_ADMIN", "OPS_MANAGER", "ACCOUNTS", "VISA_DOCS"] as Role[])("is shown to %s", async (role) => {
    const detail = await build().service.get(person(role) as never, "b1");
    expect(detail.items[0]).toMatchObject({ supplier: { name: "Taj Holidays" }, confirmationNo: "CNF-77" });
  });

  it.each(["SALES_AGENT", "SUPPORT", "PARTNER_ADMIN", "PARTNER_USER", "CUSTOMER"] as Role[])("is never sent to %s", async (role) => {
    const detail = await build().service.get(person(role) as never, "b1");
    expect(detail.items[0]).toMatchObject({ supplier: null, confirmationNo: null });
    expect(JSON.stringify(detail)).not.toMatch(/Taj Holidays|CNF-77/);
  });

  it("can be set by a manager after work has started, without touching the price", async () => {
    const { service, itemUpdates } = build();
    await service.updateItem(person("OPS_MANAGER") as never, "b1", "i1", { supplierId: SUPPLIER, confirmationNo: "CNF-1" });
    expect(itemUpdates[0]).toMatchObject({ supplierId: SUPPLIER, confirmationNo: "CNF-1", sellPrice: 900, costPrice: 500 });
    expect(itemUpdates[0]!.meta).toBeUndefined();
  });

  it("can't be set by sales, on a cancelled booking, or to an archived or unknown supplier", async () => {
    const set = (b: ReturnType<typeof build>, role: Role = "OPS_MANAGER") => b.service.updateItem(person(role) as never, "b1", "i1", { supplierId: SUPPLIER });
    await expect(set(build(), "SALES_AGENT")).rejects.toThrow(/Only managers/);
    await expect(set(build({ status: "CANCELLED" }))).rejects.toThrow(/cancelled/);
    await expect(set(build({}, { archivedAt: new Date() }))).rejects.toThrow(/archived/);
    await expect(set(build({}, null))).rejects.toThrow(/Supplier/);
  });

  it("stays with its line when the invoice behind a booking changes", () => {
    const invoices = new InvoicesService({} as never, new AbilityFactory(), {} as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as {
      bookingItems: (lines: Row[], costs: Map<string, number>, previous?: Row[]) => Row[];
    };
    const lines = [{ id: "a", kind: "OTHER", description: "Hotel", quantity: 1, unitPrice: 900 }, { id: "b", kind: "OTHER", description: "Visa", quantity: 1, unitPrice: 100 }];
    const [hotel, visa] = invoices.bookingItems(lines, new Map([["a", 400]]), [{ description: "Hotel", costPrice: 0, supplierId: SUPPLIER, confirmationNo: "CNF-9" }]);
    // The cost still comes from the quotation, as nobody had entered one on the item.
    expect(hotel).toMatchObject({ supplierId: SUPPLIER, confirmationNo: "CNF-9", costPrice: 400 });
    expect(visa).not.toHaveProperty("supplierId");
  });

  it("is checked against the booking's own permission rules", () => {
    // A guard against the rules drifting: sales may update their own booking, which is why the supplier check is separate.
    const sales = new AbilityFactory().forUser(person("SALES_AGENT") as never);
    expect(sales.can("update", subject("Booking", { ownerId: "u-1" } as never))).toBe(true);
    expect(sales.can("read", "Supplier")).toBe(false);
  });
});
