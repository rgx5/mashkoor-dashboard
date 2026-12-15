import { addDaysYmd, istYmd } from "@mashkoor/shared";
import { AbilityFactory } from "../../../core/rbac/ability.factory";
import { InvoicesService } from "./invoices.service";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const actor = { id: "u-sa", role: "SUPER_ADMIN", portal: "admin", partnerId: null, customerId: null, features: [] } as never;
const today = istYmd();
const dueIn = (days: number) => new Date(`${addDaysYmd(today, days)}T00:00:00.000Z`);

const invoice = (id: string, overrides: Row = {}): Row => ({
  id,
  refNo: `TVV-${id}`,
  status: "ISSUED",
  bookingId: "booking-1",
  customerId: "c1",
  total: 10_000,
  adjustment: 0,
  lines: [],
  subject: null,
  notes: "Thanks!",
  terms: null,
  itineraryId: null,
  ownsBooking: false,
  leadId: null,
  issueDate: dueIn(-30),
  dueDate: dueIn(-5),
  sentAt: null,
  createdAt: new Date(),
  booking: { id: "booking-1", refNo: "TVB-1", productType: "HOLIDAY" },
  customer: { id: "c1", refNo: "TVC-1", fullName: "Asha Patil", email: "asha@example.com" },
  lead: null,
  payments: [],
  creditNotes: [],
  ...overrides,
});

function build(rows: Row[]) {
  const updates: Row[] = [];
  const emails: Row[] = [];
  let emailResult: Row = { sent: true, payLink: true };
  const prisma = {
    invoice: {
      findMany: async () => rows,
      findUnique: async ({ where }: Row) => rows.find((r) => r.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where }: Row) => rows.find((r) => r.id === where.id)!,
      update: async ({ where, data }: Row) => (updates.push({ id: where.id, ...data }), {}),
    },
  };
  const service = new InvoicesService(
    prisma as never,
    new AbilityFactory(),
    {} as never,
    { record: async () => undefined } as never,
    {} as never,
    {} as never,
    { sendInvoiceEmail: async (e: Row) => (emails.push(e), emailResult) } as never,
    { get: async () => ({ name: "Test Travels", legalName: null, gstin: null }) } as never,
  );
  return { service, updates, emails, setEmailResult: (r: Row) => (emailResult = r) };
}

describe("emailing an invoice", () => {
  it("hands the invoice to the mailer with what the email needs, and marks it sent", async () => {
    const { service, updates, emails } = build([invoice("a")]);
    const result = await service.send(actor, "a");
    expect(result).toEqual({ sent: true, payLink: true });
    expect(emails[0]).toMatchObject({ id: "a", refNo: "TVV-a", bookingId: "booking-1", bookingRef: "TVB-1", customerName: "Asha Patil", customerEmail: "asha@example.com", total: 10_000, paid: 0, balance: 10_000, notes: "Thanks!" });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.sentAt).toBeInstanceOf(Date);
  });

  it("does not mark it sent when the email could not go (so reminders don't start for an invoice nobody received)", async () => {
    const { service, updates, setEmailResult } = build([invoice("a", { customer: { id: "c1", refNo: "TVC-1", fullName: "Asha", email: null } })]);
    setEmailResult({ sent: false, reason: "This customer has no email address on file", payLink: false });
    expect(await service.send(actor, "a")).toMatchObject({ sent: false, reason: expect.stringMatching(/no email/) });
    expect(updates).toHaveLength(0);
  });

  it("refuses a cancelled invoice", async () => {
    const { service, emails } = build([invoice("a", { status: "CANCELLED" })]);
    await expect(service.send(actor, "a")).rejects.toMatchObject({ status: 409 });
    expect(emails).toHaveLength(0);
  });
});
