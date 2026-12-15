import { creditedOf } from "./credit-note-math";

/** What has been paid against an invoice: verified collections, less verified refunds. Never stored, so it can't drift from the ledger. */
export const paidOf = (payments: { status: string; direction: string; amount: number }[]) =>
  payments.filter((p) => p.status === "VERIFIED").reduce((sum, p) => sum + (p.direction === "COLLECTION" ? p.amount : -p.amount), 0);

/** What an invoice is worth after its issued credit notes. Pass the invoice with its `creditNotes` loaded, or the credit is not counted. */
export const netOf = (invoice: { total: number; creditNotes?: { status: string; total: number }[] }) => Math.max(0, invoice.total - creditedOf(invoice.creditNotes));

export const balanceOf = (invoice: { status: string; total: number; creditNotes?: { status: string; total: number }[] }, paid: number) => (invoice.status === "CANCELLED" ? 0 : Math.max(0, netOf(invoice) - paid));

/** Paid beyond what is owed: money to give back to the customer (after a credit note, say). */
export const refundDueOf = (invoice: { status: string; total: number; creditNotes?: { status: string; total: number }[] }, paid: number) => (invoice.status === "CANCELLED" ? 0 : Math.max(0, paid - netOf(invoice)));
