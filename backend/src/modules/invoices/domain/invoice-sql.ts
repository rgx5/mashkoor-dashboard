import { Prisma } from "@prisma/client";
import { sqlDate, toNumber } from "../../../core/prisma/raw-sql";
import type { MoneyLookup } from "../../finance/domain/money-sql";

/**
 * One row per invoice matching `where` (aliases: `i` invoice, `c` its customer, `b` its booking) with what has been
 * credited and paid on it, and the balance, state and lateness that follow. The rules are those of `invoice-math.ts`,
 * written for the database so that lists and totals can be filtered and paged without loading every invoice.
 */
export function invoiceMoneySql(where: Prisma.Sql, today: string, lookup: MoneyLookup = "all", { names = true } = {}): Prisma.Sql {
  // Totals pass `names: false` (and a `where` about the invoice alone), which saves reading every customer and booking.
  const nameColumns = names ? Prisma.sql`c."id" AS customer_id, c."fullName" AS customer_name, c."phone" AS customer_phone, b."refNo" AS booking_ref,` : Prisma.empty;
  const nameJoins = names ? Prisma.sql`JOIN "Customer" c ON c."id" = i."customerId" JOIN "Booking" b ON b."id" = i."bookingId"` : Prisma.empty;
  const sum = Prisma.sql`SUM(CASE WHEN "direction" = 'COLLECTION' THEN "amount" ELSE -"amount" END) AS amount`;
  const payments =
    lookup === "each"
      ? Prisma.sql`LEFT JOIN LATERAL (SELECT ${sum} FROM "Payment" WHERE "invoiceId" = i."id" AND "status" = 'VERIFIED') pm ON TRUE`
      : Prisma.sql`LEFT JOIN (SELECT "invoiceId", ${sum} FROM "Payment" WHERE "status" = 'VERIFIED' AND "invoiceId" IS NOT NULL GROUP BY "invoiceId") pm ON pm."invoiceId" = i."id"`;
  return Prisma.sql`
    SELECT s.*,
      CASE WHEN s.status = 'CANCELLED' THEN 'CANCELLED'
           WHEN s.net = 0 AND s.credited > 0 THEN 'CREDITED'
           WHEN s.net > 0 AND s.paid >= s.net THEN 'PAID'
           WHEN s.paid > 0 THEN 'PARTIAL'
           ELSE 'UNPAID' END AS state,
      COALESCE(s.status = 'ISSUED' AND s.balance > 0 AND s."dueDate" < ${sqlDate(today)}, FALSE) AS overdue
    FROM (
      SELECT t.*, CASE WHEN t.status = 'CANCELLED' THEN 0 ELSE GREATEST(0, t.net - t.paid) END AS balance
      FROM (
        SELECT i."id", i."refNo", i."status"::text AS status, i."createdAt", i."dueDate", i."total",
          ${nameColumns}
          COALESCE(cn.amount, 0) AS credited, GREATEST(0, i."total" - COALESCE(cn.amount, 0)) AS net, COALESCE(pm.amount, 0) AS paid
        FROM "Invoice" i
        ${nameJoins}
        LEFT JOIN (SELECT "invoiceId", SUM("total") AS amount FROM "CreditNote" WHERE "status" = 'ISSUED' GROUP BY "invoiceId") cn ON cn."invoiceId" = i."id"
        ${payments}
        WHERE ${where}
      ) t
    ) s`;
}

export interface OverdueSummary {
  count: number;
  /** Total still owing across them. */
  amount: number;
}

/** Every issued invoice that is past its due date with money still owing: how many, and how much. */
export async function overdueSummary(prisma: { $queryRaw: <T>(query: Prisma.Sql) => PromiseLike<T> }, today: string): Promise<OverdueSummary> {
  const [row] = await prisma.$queryRaw<{ count: bigint; amount: bigint | null }[]>(
    Prisma.sql`SELECT COUNT(*) AS count, SUM(v.balance) AS amount FROM (${invoiceMoneySql(Prisma.sql`i."status" = 'ISSUED' AND i."dueDate" < ${sqlDate(today)}`, today, "all", { names: false })}) v WHERE v.overdue`,
  );
  return { count: toNumber(row?.count), amount: toNumber(row?.amount) };
}

export interface InvoiceMoney {
  id: string;
  refNo: string;
  status: string;
  createdAt: Date;
  dueDate: Date | null;
  total: number;
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  booking_ref: string;
  credited: bigint;
  net: bigint;
  paid: bigint;
  balance: bigint;
  state: string;
  overdue: boolean;
}
