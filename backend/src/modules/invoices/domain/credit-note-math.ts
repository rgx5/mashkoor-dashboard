import { toDateOnly, toIso } from "../../../common/serialize";
import { buildInvoiceGst, itineraryTotal, type CreditableLine, type CreditNoteData, type CreditNoteLine, type CreditNoteRow, type InvoiceCreditSummary, type InvoiceGst, type ItineraryLine } from "@mashkoor/shared";

interface NoteLike {
  status: string;
  total: number;
  lines: unknown;
}

/** What the invoice's issued credit notes have taken off it, tax included. Cancelled ones count for nothing. */
export const creditedOf = (notes: { status: string; total: number }[] | undefined) => (notes ?? []).filter((n) => n.status === "ISSUED").reduce((sum, n) => sum + n.total, 0);

/** The value of an invoice line before tax: quantity × price, less its discount. */
const lineNet = (l: { quantity: number; unitPrice: number; discount?: number }) => Math.max(0, l.quantity * l.unitPrice - (l.discount ?? 0));

/** How much of each invoice line is still open to credit, and how much one more credit note could take off the whole invoice. */
export function creditSummary(invoice: { total: number; status: string }, invoiceLines: ItineraryLine[], notes: NoteLike[]): InvoiceCreditSummary {
  const issued = notes.filter((n) => n.status === "ISSUED");
  const taken = new Map<number, number>();
  for (const n of issued) for (const l of (n.lines as CreditNoteLine[]) ?? []) taken.set(l.lineIndex, (taken.get(l.lineIndex) ?? 0) + l.unitPrice);
  const lines: CreditableLine[] = invoiceLines.map((l, lineIndex) => ({ lineIndex, remaining: Math.max(0, lineNet(l) - (taken.get(lineIndex) ?? 0)) }));
  const credited = creditedOf(issued);
  const net = Math.max(0, invoice.total - credited);
  return { credited, net, creditable: invoice.status === "ISSUED" ? net : 0, lines };
}

/** The list-row form of a stored credit note. */
export const toCreditNoteRow = (
  n: { id: string; refNo: string; status: string; issueDate: Date; reason: string; total: number; sentAt: Date | null; createdAt: Date },
  invoice: { id: string; refNo: string },
  customer: { id: string; refNo: string; fullName: string },
): CreditNoteRow => ({
  id: n.id,
  refNo: n.refNo,
  status: n.status as CreditNoteRow["status"],
  invoice: { id: invoice.id, refNo: invoice.refNo },
  customer: { id: customer.id, refNo: customer.refNo, fullName: customer.fullName },
  issueDate: toDateOnly(n.issueDate)!,
  reason: n.reason,
  total: n.total,
  sentAt: toIso(n.sentAt),
  createdAt: toIso(n.createdAt)!,
});

export class CreditError extends Error {}

/**
 * Turns the lines chosen on the credit note form into stored credit lines, taking the description, tax rate and SAC from the invoice,
 * and checks that no line is credited for more than it still has left. Throws a CreditError the caller turns into a 409.
 */
export function buildCreditLines(input: CreditNoteData["lines"], invoiceLines: ItineraryLine[], summary: InvoiceCreditSummary): CreditNoteLine[] {
  const seen = new Set<number>();
  return input.map((entry) => {
    const original = invoiceLines[entry.lineIndex];
    if (!original) throw new CreditError("One of the lines you chose isn't on this invoice");
    if (seen.has(entry.lineIndex)) throw new CreditError(`"${original.description}" is listed twice`);
    seen.add(entry.lineIndex);
    const remaining = summary.lines[entry.lineIndex]?.remaining ?? 0;
    if (entry.amount > remaining) {
      throw new CreditError(remaining === 0 ? `"${original.description}" has already been credited in full` : `"${original.description}" has only ₹${remaining.toLocaleString("en-IN")} left to credit`);
    }
    return { lineIndex: entry.lineIndex, description: original.description, detail: original.detail ?? null, quantity: 1 as const, unitPrice: entry.amount, taxPercent: original.taxPercent ?? 0, sac: original.sac ?? null, discount: 0 as const };
  });
}

/** The credit note's own GST: the same seller, buyer, place of supply and so the same CGST/SGST/IGST split as the invoice, on the credited amounts. Null for an invoice raised before GST support. */
export function creditGst(invoiceGst: InvoiceGst | null, lines: CreditNoteLine[]): InvoiceGst | null {
  if (!invoiceGst) return null;
  const built = buildInvoiceGst({ seller: { name: invoiceGst.seller.name, gstin: invoiceGst.seller.gstin }, buyer: { name: invoiceGst.buyer.name }, placeOfSupply: invoiceGst.placeOfSupply?.code ?? null, lines });
  // Names and numbers stay exactly as printed on the invoice.
  return { ...built, seller: invoiceGst.seller, buyer: invoiceGst.buyer, placeOfSupply: invoiceGst.placeOfSupply };
}

/** What the credit note takes off the invoice: the credited lines with their tax, plus the adjustment, never below zero. */
export const creditTotal = (lines: CreditNoteLine[], adjustment: number) => itineraryTotal(lines, adjustment);
