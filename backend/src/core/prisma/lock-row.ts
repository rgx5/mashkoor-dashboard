import { Prisma } from "@prisma/client";

/** Tables that have a "check, then write" rule needing one writer at a time. */
type LockableTable = "Booking" | "Invoice" | "Itinerary" | "Payment" | "User";

/**
 * Holds one row until the transaction ends. Take it before checking anything that depends on the row ("has this booking
 * an invoice yet?", "how much is left to refund?"): a second request then waits here and checks again after the first
 * has saved, instead of both passing the same check.
 */
export async function lockRow(tx: Prisma.TransactionClient, table: LockableTable, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id}::uuid FOR UPDATE`);
}
