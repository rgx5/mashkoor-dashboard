import { Prisma } from "@prisma/client";
import { AppError } from "../http/app-error";

/**
 * Month-end locking: one date, "the books are closed up to". Nothing dated on or before it may be recorded, changed or
 * cancelled. See docs/design/month-end-locking.md.
 *
 * Whatever writes a money record and whatever closes the books take the same database lock: records share it, closing takes it
 * alone. So a record can't slip in between the check and the closing. Take it first in the transaction, before any row lock.
 */
export const PERIOD_LOCK_KEY = "accounts.period-lock";

export interface StoredPeriodLock {
  /** `yyyy-mm-dd`, or null while nothing is closed. */
  lockedThrough: string | null;
  changedAt: string | null;
  changedById: string | null;
}

export async function readPeriodLock(db: Pick<Prisma.TransactionClient, "setting">): Promise<StoredPeriodLock> {
  const row = await db.setting.findUnique({ where: { key: PERIOD_LOCK_KEY } });
  const value = (row?.value ?? null) as Partial<StoredPeriodLock> | null;
  return { lockedThrough: value?.lockedThrough ?? null, changedAt: value?.changedAt ?? null, changedById: value?.changedById ?? null };
}

/** For closing or reopening the books: waits for every record being written, and holds new ones back until the change is saved. */
export const holdPeriodLock = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${PERIOD_LOCK_KEY}))`;

/** The closing date, when any of `days` falls on or before it; otherwise null. Call inside the transaction that makes the change. */
export async function closedThroughFor(tx: Prisma.TransactionClient, days: (string | null | undefined)[]): Promise<string | null> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${PERIOD_LOCK_KEY}))`;
  const { lockedThrough } = await readPeriodLock(tx);
  // ISO dates compare correctly as text.
  return lockedThrough && days.some((day) => day && day <= lockedThrough) ? lockedThrough : null;
}

const readable = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export const booksClosedError = (lockedThrough: string, consequence: string) => AppError.conflict(`The books are closed up to ${readable(lockedThrough)}, so ${consequence}.`);

/** Refuses a change dated in a closed period. `consequence` finishes the sentence "The books are closed up to …, so …". */
export async function assertBooksOpen(tx: Prisma.TransactionClient, days: (string | null | undefined)[], consequence: string): Promise<void> {
  const lockedThrough = await closedThroughFor(tx, days);
  if (lockedThrough) throw booksClosedError(lockedThrough, consequence);
}
