import { buildInvoiceGst, itineraryTotal, type InvoiceDetail, istYmd } from "@mashkoor/shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatINR } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { FormError, inputClass, TextField } from "@/core/ui/form";
import { useCreateCreditNote } from "../creditApi";

const today = () => istYmd();

/**
 * Issue a credit note: pick how much of each invoice line to take back (up to what is still left on it), say why, and see the tax that comes
 * off with it. The invoice, the booking and the customer's balance follow once it is issued.
 */
export function CreditNoteDialog({ invoice, open, onClose }: { invoice: InvoiceDetail; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const create = useCreateCreditNote();
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [adjustment, setAdjustment] = useState("");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(today());
  const [error, setError] = useState<string | null>(null);

  const remaining = (i: number) => invoice.creditSummary.lines[i]?.remaining ?? 0;
  const entries = invoice.lines.map((l, lineIndex) => ({ lineIndex, line: l, amount: Math.max(0, Math.round(Number(amounts[lineIndex]) || 0)) })).filter((e) => e.amount > 0);
  const adj = Math.round(Number(adjustment) || 0);
  const creditLines = entries.map((e) => ({ quantity: 1, unitPrice: e.amount, discount: 0, taxPercent: e.line.taxPercent ?? 0 }));
  const total = itineraryTotal(creditLines, adj);
  const over = entries.some((e) => e.amount > remaining(e.lineIndex)) || total > invoice.creditSummary.net;
  const gst = invoice.gst && invoice.gst.summary.mode !== "NONE" && creditLines.length > 0 ? buildInvoiceGst({ seller: { name: invoice.gst.seller.name, gstin: invoice.gst.seller.gstin }, buyer: { name: invoice.gst.buyer.name }, placeOfSupply: invoice.gst.placeOfSupply?.code ?? null, lines: creditLines }).summary : null;

  // Everything still open, plus the invoice's own adjustment the first time, so a full credit reverses the invoice exactly.
  const creditEverything = () => {
    setAmounts(Object.fromEntries(invoice.creditSummary.lines.filter((l) => l.remaining > 0).map((l) => [l.lineIndex, String(l.remaining)])));
    setAdjustment(invoice.creditSummary.credited === 0 && invoice.adjustment !== 0 ? String(invoice.adjustment) : "");
  };

  const submit = async () => {
    setError(null);
    try {
      const note = await create.mutateAsync({ invoiceId: invoice.id, reason, issueDate: date || null, adjustment: adj, lines: entries.map((e) => ({ lineIndex: e.lineIndex, amount: e.amount })) });
      toast.success(`Credit note ${note.refNo} issued`);
      onClose();
      navigate(`/admin/credit-notes/${note.id}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={`Credit note for ${invoice.refNo}`} size="lg">
      <div className="space-y-4">
        <FormError message={error} />
        <p className="text-sm text-ink-700">
          Take back part or all of this invoice, for a price cut, a cancelled service or a correction. The tax is reversed at the invoice's own rates. It does not refund any money: if the customer has already paid, the credit note shows what is owed back.
        </p>
        <div className="overflow-hidden rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <thead className="bg-surface/60 text-xs tracking-wide text-ink-500 uppercase">
              <tr>
                <th className="px-3 py-2 font-semibold">Line</th>
                <th className="px-3 py-2 text-right font-semibold">Left to credit</th>
                <th className="w-36 px-3 py-2 text-right font-semibold">Credit (before tax)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {invoice.lines.map((l, i) => (
                <tr key={i}>
                  <td className="px-3 py-2">
                    <span className="font-medium">{l.description}</span>
                    {(l.taxPercent ?? 0) > 0 && <span className="block text-xs text-ink-500">Tax {l.taxPercent}%</span>}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{formatINR(remaining(i))}</td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={`Amount to credit for ${l.description}`}
                      type="number"
                      min={0}
                      max={remaining(i)}
                      disabled={remaining(i) === 0}
                      className={`${inputClass} text-right`}
                      value={amounts[i] ?? ""}
                      onChange={(e) => setAmounts((a) => ({ ...a, [i]: e.target.value }))}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="secondary" size="sm" onClick={creditEverything}>
            Credit everything that is left
          </Button>
          <TextField label="Adjustment" hint="Optional. A discount given on the invoice is negative" type="number" className="w-48" value={adjustment} onChange={(e) => setAdjustment(e.target.value)} />
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
          <TextField label="Reason" required hint="Printed on the credit note" value={reason} onChange={(e) => setReason(e.target.value)} />
          <TextField label="Date" type="date" max={today()} min={invoice.issueDate} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="rounded-lg bg-surface p-3.5 text-sm">
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            {gst && gst.mode === "INTRA" && (
              <>
                <dt className="text-ink-500">CGST reversed</dt>
                <dd className="text-right whitespace-nowrap">{formatINR(gst.cgst)}</dd>
                <dt className="text-ink-500">SGST reversed</dt>
                <dd className="text-right whitespace-nowrap">{formatINR(gst.sgst)}</dd>
              </>
            )}
            {gst && gst.mode === "INTER" && (
              <>
                <dt className="text-ink-500">IGST reversed</dt>
                <dd className="text-right whitespace-nowrap">{formatINR(gst.igst)}</dd>
              </>
            )}
            <dt className="font-semibold">Credit note total</dt>
            <dd className="text-right font-semibold whitespace-nowrap">{formatINR(total)}</dd>
            <dt className="text-ink-500">Invoice after this credit note</dt>
            <dd className="text-right whitespace-nowrap">{formatINR(Math.max(0, invoice.creditSummary.net - total))}</dd>
          </dl>
          {over && <p className="mt-2 text-xs text-red-600">That is more than is left to credit on this invoice.</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={create.isPending} disabled={entries.length === 0 || total <= 0 || over || reason.trim().length < 3} onClick={() => void submit()}>
            Issue credit note
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
