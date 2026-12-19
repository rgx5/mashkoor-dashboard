import { Injectable } from "@nestjs/common";
import type { ReconciliationCheck, ReconciliationReport } from "@mashkoor/shared";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { toNumber } from "../../../core/prisma/raw-sql";

/** How many disagreeing records each check lists; the count is always complete. */
const EXAMPLES = 20;

interface Found {
  id: string;
  ref: string;
  expected: bigint | number | null;
  actual: bigint | number | null;
  total: bigint;
}

interface Definition extends Pick<ReconciliationCheck, "id" | "title" | "severity"> {
  /** Rows of `(id, ref, expected, actual)`, one per record that disagrees. */
  query: Prisma.Sql;
  path: (id: string) => string;
  detail: (expected: number, actual: number) => string;
}

const rupees = (value: number) => `₹${value.toLocaleString("en-IN")}`;
/** What is wrong with an invoice link; the query puts the number in its `actual` column. */
const LINK_PROBLEMS = ["", "A payment is attached to an invoice of another booking", "The invoice is made out to a different customer from the booking", "The booking has more than one live invoice"];
const booking = (id: string) => `/admin/bookings/${id}`;

const signedWallet = Prisma.sql`CASE WHEN e."type" IN ('TOPUP', 'REFUND', 'ADJUSTMENT_CREDIT', 'COMMISSION') THEN e."amount" ELSE -e."amount" END`;
const issuedCredits = Prisma.sql`SELECT "invoiceId", SUM("total") AS total, SUM("bookingReduced") AS reduced FROM "CreditNote" WHERE "status" = 'ISSUED' GROUP BY "invoiceId"`;

const CHECKS: Definition[] = [
  {
    id: "wallet-balance",
    title: "Agency wallet balances match their ledgers",
    severity: "error",
    path: (id) => `/admin/partners/${id}`,
    detail: (expected, actual) => `Balance is ${rupees(actual)}, but the entries add up to ${rupees(expected)}`,
    query: Prisma.sql`
      SELECT pr."id", pr."refNo" AS ref, COALESCE(SUM(${signedWallet}), 0) AS expected, w."balance" AS actual
      FROM "WalletAccount" w
      JOIN "Partner" pr ON pr."id" = w."partnerId"
      LEFT JOIN "WalletLedgerEntry" e ON e."walletAccountId" = w."id"
      GROUP BY pr."id", pr."refNo", w."balance"
      HAVING COALESCE(SUM(${signedWallet}), 0) <> w."balance"`,
  },
  {
    id: "wallet-bookings",
    title: "Agency bookings have taken the right amount from the wallet",
    severity: "error",
    path: booking,
    detail: (expected, actual) => `The wallet should have paid ${rupees(expected)} for this booking, and has paid ${rupees(actual)}`,
    // Confirmed: the booking's value. Cancelled after confirming: the fee kept. Anything else: nothing.
    query: Prisma.sql`
      SELECT x."id", x."refNo" AS ref, x.expected, x.actual FROM (
        SELECT b."id", b."refNo", COALESCE(m.net, 0) AS actual,
          CASE WHEN b."status" IN ('CONFIRMED', 'COMPLETED') THEN b."totalSell"
               WHEN b."status" = 'CANCELLED' AND COALESCE(m.debited, 0) > 0 THEN b."cancellationFee"
               ELSE 0 END AS expected
        FROM "Booking" b
        LEFT JOIN (
          SELECT "referenceId", SUM(CASE "type" WHEN 'DEBIT' THEN "amount" WHEN 'REFUND' THEN -"amount" ELSE 0 END) AS net, SUM("amount") FILTER (WHERE "type" = 'DEBIT') AS debited
          FROM "WalletLedgerEntry" WHERE "referenceType" = 'Booking' GROUP BY "referenceId"
        ) m ON m."referenceId" = b."id"::text
        WHERE b."partnerId" IS NOT NULL
      ) x WHERE x.expected <> x.actual`,
  },
  {
    id: "booking-totals",
    title: "Booking totals match their items, discount and credit notes",
    severity: "error",
    path: booking,
    detail: (expected, actual) => `The items come to ${rupees(expected)}, but the booking says ${rupees(actual)}`,
    // A booking made only to carry a stand-alone invoice takes its total from that invoice (tax included), so it is left out.
    query: Prisma.sql`
      SELECT x."id", x."refNo" AS ref,
        CASE WHEN x.sell_expected <> x."totalSell" THEN x.sell_expected ELSE x.cost_expected END AS expected,
        CASE WHEN x.sell_expected <> x."totalSell" THEN x."totalSell" ELSE x."totalCost" END AS actual
      FROM (
        SELECT b."id", b."refNo", b."totalSell", b."totalCost", COALESCE(it.cost, 0) AS cost_expected,
          GREATEST(0, COALESCE(it.sell, 0) - b."discount") - COALESCE(cr.reduced, 0) AS sell_expected
        FROM "Booking" b
        LEFT JOIN (SELECT "bookingId", SUM("sellPrice" * "quantity") AS sell, SUM("costPrice" * "quantity") AS cost FROM "BookingItem" GROUP BY "bookingId") it ON it."bookingId" = b."id"
        LEFT JOIN (
          SELECT i."bookingId", SUM(c.reduced) AS reduced FROM "Invoice" i JOIN (${issuedCredits}) c ON c."invoiceId" = i."id" GROUP BY i."bookingId"
        ) cr ON cr."bookingId" = b."id"
        WHERE NOT EXISTS (SELECT 1 FROM "Invoice" o WHERE o."bookingId" = b."id" AND o."ownsBooking")
      ) x WHERE x.sell_expected <> x."totalSell" OR x.cost_expected <> x."totalCost"`,
  },
  {
    id: "refunds",
    title: "Nothing has been refunded beyond what was paid",
    severity: "error",
    path: booking,
    detail: (expected, actual) => `At most ${rupees(expected)} could be refunded, but ${rupees(actual)} has been`,
    query: Prisma.sql`
      SELECT b."id", b."refNo" AS ref,
        COALESCE(SUM(p."amount") FILTER (WHERE p."direction" = 'COLLECTION'), 0) AS expected,
        COALESCE(SUM(p."amount") FILTER (WHERE p."direction" = 'REFUND'), 0) AS actual
      FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId"
      WHERE p."status" = 'VERIFIED'
      GROUP BY b."id", b."refNo"
      HAVING COALESCE(SUM(p."amount") FILTER (WHERE p."direction" = 'REFUND'), 0) > COALESCE(SUM(p."amount") FILTER (WHERE p."direction" = 'COLLECTION'), 0)
      UNION ALL
      SELECT o."bookingId", o."receiptNo", o."amount", SUM(r."amount")
      FROM "Payment" r JOIN "Payment" o ON o."id" = r."refundOfId"
      WHERE r."status" <> 'REJECTED'
      GROUP BY o."id", o."bookingId", o."receiptNo", o."amount"
      HAVING SUM(r."amount") > o."amount"`,
  },
  {
    id: "invoice-links",
    title: "Invoices and their payments belong to the same booking",
    severity: "error",
    path: booking,
    detail: (_expected, problem) => LINK_PROBLEMS[problem]!,
    query: Prisma.sql`
      SELECT b."id", p."receiptNo" AS ref, 0 AS expected, 1 AS actual
      FROM "Payment" p JOIN "Invoice" i ON i."id" = p."invoiceId" JOIN "Booking" b ON b."id" = p."bookingId" WHERE i."bookingId" <> p."bookingId"
      UNION ALL
      SELECT b."id", i."refNo", 0, 2 FROM "Invoice" i JOIN "Booking" b ON b."id" = i."bookingId" WHERE i."status" = 'ISSUED' AND i."customerId" <> b."customerId"
      UNION ALL
      SELECT b."id", b."refNo", 0, 3 FROM "Invoice" i JOIN "Booking" b ON b."id" = i."bookingId" WHERE i."status" = 'ISSUED' GROUP BY b."id", b."refNo" HAVING COUNT(*) > 1`,
  },
  {
    id: "reversals",
    title: "Cancelled accounts entries are exactly undone",
    severity: "error",
    path: () => "/admin/accounts/ledger",
    detail: (expected, actual) => `The cancellation of ${rupees(expected)} does not mirror it (${rupees(actual)})`,
    query: Prisma.sql`
      SELECT r."id", r."entryNo" AS ref, o."amount" AS expected, r."amount" AS actual
      FROM "FinanceEntry" r JOIN "FinanceEntry" o ON o."id" = r."reversalOfId"
      WHERE r."amount" <> o."amount" OR r."direction" = o."direction" OR r."category" <> o."category" OR r."method" <> o."method"`,
  },
  {
    id: "invoice-totals",
    title: "Invoices are for the same amount as their bookings",
    severity: "review",
    path: (id) => `/admin/invoices/${id}`,
    detail: (expected, actual) => `The booking is ${rupees(expected)}; the invoice, after credit notes, is ${rupees(actual)}`,
    query: Prisma.sql`
      SELECT i."id", i."refNo" AS ref, b."totalSell" AS expected, GREATEST(0, i."total" - COALESCE(c.total, 0)) AS actual
      FROM "Invoice" i
      JOIN "Booking" b ON b."id" = i."bookingId"
      LEFT JOIN (${issuedCredits}) c ON c."invoiceId" = i."id"
      WHERE i."status" = 'ISSUED' AND GREATEST(0, i."total" - COALESCE(c.total, 0)) <> b."totalSell"`,
  },
];

/**
 * Checks that the places money is recorded still agree with one another: wallets and their ledgers, bookings and their
 * items, payments, refunds and invoices. It only reads; putting a disagreement right is a person's job, done with the
 * usual reversals and adjustments so the trail stays complete.
 */
@Injectable()
export class ReconciliationService {
  constructor(private readonly prisma: PrismaService) {}

  async run(): Promise<ReconciliationReport> {
    // One snapshot for all checks, so a payment recorded half-way through can't look like a disagreement.
    const results = await this.prisma.$transaction(
      CHECKS.map((check) => this.prisma.$queryRaw<Found[]>(Prisma.sql`SELECT x.*, COUNT(*) OVER () AS total FROM (${check.query}) x ORDER BY x.ref LIMIT ${EXAMPLES}`)),
      { isolationLevel: "RepeatableRead" },
    );
    const checks = CHECKS.map((check, i): ReconciliationCheck => {
      const rows = results[i]!;
      return {
        id: check.id,
        title: check.title,
        severity: check.severity,
        count: toNumber(rows[0]?.total),
        examples: rows.map((row) => ({ refNo: row.ref, path: check.path(row.id), detail: check.detail(toNumber(row.expected), toNumber(row.actual)) })),
      };
    });
    return { checkedAt: new Date().toISOString(), ok: checks.every((c) => c.severity !== "error" || c.count === 0), checks };
  }
}
