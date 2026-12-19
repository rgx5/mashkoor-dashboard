import { FINANCE_CATEGORY_LABELS, type FinanceRange } from "@mashkoor/shared";
import { Prisma } from "@prisma/client";
import { sqlAnd, sqlDate, sqlIstDay, sqlMoment } from "../../../core/prisma/raw-sql";

/**
 * The two money views every total is worked out from, so the accounts screens, the reports and the dashboard can't
 * disagree: the ledger of money movements, and each booking's collected and paid-out position.
 */

const startOf = (day: string) => new Date(`${day}T00:00:00.000+05:30`);
const endOf = (day: string) => new Date(`${day}T23:59:59.999+05:30`);

/**
 * Cash movements by India day. `from` and `to` are inclusive; either may be left open. The columns that are only searched
 * (names, references, descriptions) are left empty unless `text` is asked for: adding up and ordering need none of them,
 * and fetching them means reading the customer, booking and invoice behind every movement.
 */
export function ledgerSql({ from, to }: FinanceRange = {}, { text = false } = {}): Prisma.Sql {
  const only = (joins: Prisma.Sql) => (text ? joins : Prisma.empty);
  const searched = (columns: Prisma.Sql) =>
    text ? columns : Prisma.sql`NULL::text AS party, NULL::text AS entry_no, NULL::text AS reference, NULL::text AS booking_ref, NULL::text AS invoice_ref, NULL::text AS description, NULL::text AS notes`;
  const moments = (column: Prisma.Sql) => [from && Prisma.sql`${column} >= ${sqlMoment(startOf(from))}`, to && Prisma.sql`${column} <= ${sqlMoment(endOf(to))}`];
  const dates = (column: Prisma.Sql) => [from && Prisma.sql`${column} >= ${sqlDate(from)}`, to && Prisma.sql`${column} <= ${sqlDate(to)}`];

  const paidAt = Prisma.sql`COALESCE(p."verifiedAt", p."createdAt")`;
  const categoryLabel = Prisma.sql`CASE m."category"::text ${Prisma.join(
    Object.entries(FINANCE_CATEGORY_LABELS).map(([key, label]) => Prisma.sql`WHEN ${key} THEN ${label}`),
    " ",
  )} END`;
  /** "Sold 1,25,000 USD at ₹83.25", with Indian digit grouping, so searching finds what the screen shows. */
  const forexText = (verb: Prisma.Sql, table: Prisma.Sql) => {
    const amount = Prisma.sql`round(${table}."foreignAmount"::numeric, 3)`;
    const whole = Prisma.sql`regexp_replace(trunc(${amount})::text, '(\\d)(?=(\\d\\d)*\\d{3}$)', '\\1,', 'g')`;
    const fraction = Prisma.sql`rtrim(split_part(${amount}::text, '.', 2), '0')`;
    return Prisma.sql`${verb} || ' ' || ${whole} || CASE WHEN ${fraction} <> '' THEN '.' || ${fraction} ELSE '' END || ' ' || ${table}."currency" || ' at ₹' || ${table}."rate"::text`;
  };

  // `tag` and `id` say which record a row is, so a page of rows can be loaded in full afterwards.
  return Prisma.sql`
    SELECT 'PAYMENT' AS tag, p."id", ${sqlIstDay(paidAt)} AS day, ${paidAt} AS at,
      CASE WHEN p."direction" = 'REFUND' THEN 'OUT' ELSE 'IN' END AS direction, p."amount", p."method"::text AS method,
      CASE WHEN p."direction" = 'REFUND' THEN 'CUSTOMER_REFUND' ELSE 'CUSTOMER_PAYMENT' END AS kind, p."bookingId" AS booking_id,
      ${searched(Prisma.sql`c."fullName" AS party, p."receiptNo" AS entry_no, COALESCE(p."reference", p."gatewayRef") AS reference, b."refNo" AS booking_ref, i."refNo" AS invoice_ref,
        CASE WHEN p."direction" = 'REFUND' THEN 'Refund' ELSE 'Payment' END || ' for ' || b."refNo" || COALESCE(' (' || i."refNo" || ')', '') AS description, p."notes"`)}
    FROM "Payment" p
    ${only(Prisma.sql`JOIN "Booking" b ON b."id" = p."bookingId" JOIN "Customer" c ON c."id" = b."customerId" LEFT JOIN "Invoice" i ON i."id" = p."invoiceId"`)}
    WHERE ${sqlAnd([Prisma.sql`p."status" = 'VERIFIED'`, ...moments(paidAt)])}

    UNION ALL
    SELECT 'WALLET', t."id", ${sqlIstDay(Prisma.sql`t."createdAt"`)}, t."createdAt", 'IN', t."amount", NULL, 'WALLET_TOPUP', NULL,
      ${searched(Prisma.sql`pr."companyName", NULL, NULL, NULL, NULL, 'Wallet top-up for ' || pr."companyName", t."note"`)}
    FROM "WalletLedgerEntry" t
    ${only(Prisma.sql`JOIN "WalletAccount" w ON w."id" = t."walletAccountId" JOIN "Partner" pr ON pr."id" = w."partnerId"`)}
    WHERE ${sqlAnd([Prisma.sql`t."type" = 'TOPUP'`, ...moments(Prisma.sql`t."createdAt"`)])}

    UNION ALL
    SELECT 'MANUAL', m."id", m."entryDate", m."createdAt", m."direction"::text, m."amount", m."method"::text, m."category"::text, m."bookingId",
      ${searched(Prisma.sql`m."party", m."entryNo", m."reference", b."refNo", NULL, ${categoryLabel} || COALESCE(' — cancels ' || o."entryNo", ''), m."notes"`)}
    FROM "FinanceEntry" m
    ${only(Prisma.sql`LEFT JOIN "Booking" b ON b."id" = m."bookingId" LEFT JOIN "FinanceEntry" o ON o."id" = m."reversalOfId"`)}
    WHERE ${sqlAnd(dates(Prisma.sql`m."entryDate"`))}

    UNION ALL
    SELECT 'FOREX', f."id", ${sqlIstDay(Prisma.sql`f."createdAt"`)}, f."createdAt", CASE WHEN f."type" = 'SELL' THEN 'IN' ELSE 'OUT' END, f."inrAmount", f."paymentMethod"::text,
      CASE WHEN f."type" = 'SELL' THEN 'FOREX_SALE' ELSE 'FOREX_BUYBACK' END, NULL,
      ${searched(Prisma.sql`f."customerName", f."refNo", f."reference", NULL, NULL, ${forexText(Prisma.sql`CASE WHEN f."type" = 'SELL' THEN 'Sold' ELSE 'Bought' END`, Prisma.sql`f`)}, f."notes"`)}
    FROM "ForexTransaction" f
    WHERE ${sqlAnd([Prisma.sql`f."cancelledAt" IS NULL`, ...moments(Prisma.sql`f."createdAt"`)])}

    UNION ALL
    SELECT 'FOREXBUY', x."id", x."purchaseDate", x."createdAt", 'OUT', x."inrAmount", x."paymentMethod"::text, 'FOREX_PURCHASE', NULL,
      ${searched(Prisma.sql`x."supplier", NULL, x."reference", NULL, NULL, ${forexText(Prisma.sql`'Bought'`, Prisma.sql`x`)}, x."notes"`)}
    FROM "ForexPurchase" x
    WHERE ${sqlAnd([Prisma.sql`x."cancelledAt" IS NULL`, ...dates(Prisma.sql`x."purchaseDate"`)])}
  `;
}

/** Collected from the customer on a booking: verified payments less verified refunds. */
const collected = Prisma.sql`SUM(CASE WHEN "direction" = 'COLLECTION' THEN "amount" ELSE -"amount" END) AS amount`;
/** Paid to suppliers for a booking, less anything they sent back (a cancelled payment is recorded as money in). */
const supplierPaid = Prisma.sql`SUM(CASE WHEN "direction" = 'OUT' THEN "amount" ELSE -"amount" END) AS amount`;
const supplierEntries = Prisma.sql`"FinanceEntry" WHERE "category" IN ('SUPPLIER_PAYMENT', 'SUPPLIER_REFUND')`;

/**
 * How the sums are fetched. `all`: worked out for every booking in one go, for totals across many of them. `each`:
 * looked up booking by booking, so a page or a short list only pays for the rows it returns.
 */
export type MoneyLookup = "all" | "each";

/**
 * One row per booking matching `where` (which may use the aliases `b` for the booking and `c` for its customer), with
 * what has been collected on it. Add `supplier: true` for the supplier side as well. Totals that need neither the
 * customer's name nor a condition on it pass `customer: false`, which saves reading every customer.
 */
export function bookingMoneySql(where: Prisma.Sql, options: { supplier?: boolean; lookup?: MoneyLookup; customer?: boolean } = {}): Prisma.Sql {
  const each = options.lookup === "each";
  const withCustomer = options.customer !== false;
  const supplier = options.supplier
    ? Prisma.sql`, COALESCE(sup.amount, 0) AS supplier_paid,
        EXISTS (SELECT 1 FROM "BookingItem" bi WHERE bi."bookingId" = b."id" AND bi."costPrice" = 0 AND bi."sellPrice" > 0 AND COALESCE(bi."meta"->>'noSupplierCost', 'false') <> 'true') AS missing_cost`
    : Prisma.empty;
  const supplierJoin = !options.supplier
    ? Prisma.empty
    : each
      ? Prisma.sql`LEFT JOIN LATERAL (SELECT ${supplierPaid} FROM ${supplierEntries} AND "bookingId" = b."id") sup ON TRUE`
      : Prisma.sql`LEFT JOIN (SELECT "bookingId", ${supplierPaid} FROM ${supplierEntries} AND "bookingId" IS NOT NULL GROUP BY "bookingId") sup ON sup."bookingId" = b."id"`;
  const paymentJoin = each
    ? Prisma.sql`LEFT JOIN LATERAL (SELECT ${collected} FROM "Payment" WHERE "bookingId" = b."id" AND "status" = 'VERIFIED') pay ON TRUE`
    : Prisma.sql`LEFT JOIN (SELECT "bookingId", ${collected} FROM "Payment" WHERE "status" = 'VERIFIED' GROUP BY "bookingId") pay ON pay."bookingId" = b."id"`;
  return Prisma.sql`
    SELECT b."id", b."refNo", b."status"::text AS status, b."productType"::text AS product_type, b."tripType"::text AS trip_type, b."destination",
      b."travelFrom", b."createdAt", b."ownerId", b."totalSell" AS sell, b."totalCost" AS cost, b."commission" AS commission,
      ${withCustomer ? Prisma.sql`c."id" AS customer_id, c."fullName" AS customer_name, c."phone" AS customer_phone,` : Prisma.empty}
      COALESCE(pay.amount, 0) AS collected ${supplier}
    FROM "Booking" b
    ${withCustomer ? Prisma.sql`JOIN "Customer" c ON c."id" = b."customerId"` : Prisma.empty}
    ${paymentJoin}
    ${supplierJoin}
    WHERE ${where}`;
}

export interface BookingMoney {
  id: string;
  refNo: string;
  status: string;
  product_type: string;
  trip_type: string;
  destination: string | null;
  travelFrom: Date | null;
  createdAt: Date;
  ownerId: string | null;
  sell: number;
  cost: number;
  commission: number;
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  collected: bigint;
}

export const sqlStatusIn = (statuses: readonly string[]) => Prisma.sql`b."status"::text IN (${Prisma.join([...statuses])})`;
