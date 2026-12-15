import { amountInWords, lineTotal } from "@mashkoor/shared";
import { AlertTriangle, Mail } from "lucide-react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { errorMessage, withToast } from "@/core/api/errors";
import { formatDate, formatINR } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button, buttonClass } from "@/core/ui/Button";
import { Badge, Card, EmptyState } from "@/core/ui/layout";
import { BackLink } from "@/core/ui/misc";
import { FullPageSpinner } from "@/core/ui/Spinner";
import { downloadCreditNote, useCancelCreditNote, useCreditNote, useSendCreditNote } from "../creditApi";
import { creditNoteTone } from "./CreditNotesPage";
import { confirmAction } from "@/core/ui/ask";

export function CreditNoteDetailPage() {
  const { id = "" } = useParams();
  const { data: note, isLoading, error } = useCreditNote(id);
  const ability = useAbility("admin");
  const send = useSendCreditNote();
  const cancel = useCancelCreditNote();

  if (isLoading) return <FullPageSpinner />;
  if (error || !note)
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Credit note not available"
        description={errorMessage(error, "It may have been removed.")}
        action={
          <Link to="/admin/credit-notes" className={buttonClass("secondary")}>
            Back to credit notes
          </Link>
        }
      />
    );

  const cancelled = note.status === "CANCELLED";
  const canCredit = ability.can("credit", "Invoice");
  const s = note.gst?.summary;
  const taxed = Boolean(s && s.mode !== "NONE");

  const sendNote = async () => {
    try {
      const result = await send.mutateAsync(note.id);
      if (result.sent) toast.success(`Credit note emailed to ${note.customerEmail}`);
      else toast.error(result.reason ?? "Could not send the credit note");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <BackLink to="/admin/credit-notes">Credit notes</BackLink>
      <Card className="mb-6 p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold">{note.refNo}</h1>
              <Badge tone={creditNoteTone(note.status)}>{cancelled ? "Cancelled" : "Issued"}</Badge>
              {note.sentAt && <Badge tone="neutral">Sent {formatDate(note.sentAt)}</Badge>}
            </div>
            <p className="mt-1 text-sm text-ink-500">
              <Link to={`/admin/customers/${note.customer.id}`} className="font-medium text-plum-700 hover:underline">
                {note.customer.fullName}
              </Link>{" "}
              · against{" "}
              <Link to={`/admin/invoices/${note.invoice.id}`} className="hover:underline">
                {note.invoice.refNo}
              </Link>{" "}
              · {formatDate(note.issueDate)}
            </p>
            <p className="mt-2 text-sm text-ink-700">
              <span className="text-ink-500">Reason: </span>
              {note.reason}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => void withToast(downloadCreditNote(note.id, `${note.refNo.replace(/\//g, "-")}.pdf`), "Credit note downloaded")}>
              Download PDF
            </Button>
            {canCredit && !cancelled && (
              <Button variant="secondary" size="sm" loading={send.isPending} onClick={sendNote}>
                <Mail className="h-4 w-4" aria-hidden /> {note.sentAt ? "Send again" : "Email to customer"}
              </Button>
            )}
            {canCredit && !cancelled && (
              <Button
                variant="danger"
                size="sm"
                onClick={async () => {
                  if (await confirmAction(`Cancel credit note ${note.refNo}? Its amount goes back on the invoice.`, { confirmLabel: "Cancel credit note" })) void withToast(cancel.mutateAsync(note.id), "Credit note cancelled");
                }}
              >
                Cancel credit note
              </Button>
            )}
          </div>
        </div>
        <dl className="mt-5 rounded-lg bg-surface p-4 text-sm">
          <dt className="text-xs text-ink-500">Credited</dt>
          <dd className="text-lg font-semibold">{formatINR(note.total)}</dd>
          <dd className="text-xs text-ink-500">{amountInWords(note.total)}</dd>
        </dl>
        {!cancelled && note.refundDue > 0 && (
          <p className="mt-4 rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">
            The customer has paid {formatINR(note.refundDue)} more than they now owe on this invoice. Give it back from the{" "}
            <Link to={`/admin/bookings/${note.booking.id}`} className="font-semibold underline">
              booking {note.booking.refNo}
            </Link>{" "}
            (Payments → Refund). The credit note itself does not move any money.
          </p>
        )}
      </Card>

      <Card className="mb-6 overflow-hidden">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-surface/60 text-xs tracking-wide text-ink-500 uppercase">
            <tr>
              <th className="px-4 py-3 font-semibold">Credited line</th>
              <th className="px-4 py-3 text-right font-semibold">Before tax</th>
              <th className="px-4 py-3 text-right font-semibold">Tax</th>
              <th className="px-4 py-3 text-right font-semibold">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line tabular-nums">
            {note.lines.map((l) => (
              <tr key={l.lineIndex}>
                <td className="px-4 py-2.5">
                  <p className="font-medium">{l.description}</p>
                  {l.sac && <p className="text-xs text-ink-500">SAC {l.sac}</p>}
                </td>
                <td className="px-4 py-2.5 text-right">{formatINR(l.unitPrice)}</td>
                <td className="px-4 py-2.5 text-right">
                  {formatINR(lineTotal(l) - l.unitPrice)}
                  {l.taxPercent > 0 && <span className="block text-xs text-ink-500">{l.taxPercent}%</span>}
                </td>
                <td className="px-4 py-2.5 text-right">{formatINR(lineTotal(l))}</td>
              </tr>
            ))}
            {note.adjustment !== 0 && (
              <tr className="text-ink-500">
                <td className="px-4 py-2.5" colSpan={3}>
                  Adjustment
                </td>
                <td className="px-4 py-2.5 text-right">{formatINR(note.adjustment)}</td>
              </tr>
            )}
            <tr className="bg-plum-50/50 font-semibold">
              <td className="px-4 py-3" colSpan={3}>
                Total credited
              </td>
              <td className="px-4 py-3 text-right">{formatINR(note.total)}</td>
            </tr>
          </tbody>
        </table>
      </Card>

      {s && taxed && (
        <Card className="p-5">
          <h2 className="mb-3 text-base font-semibold">GST reversed</h2>
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm sm:max-w-sm">
            <dt className="text-ink-500">Taxable value</dt>
            <dd className="text-right tabular-nums">{formatINR(s.taxable)}</dd>
            {s.mode === "INTRA" && (
              <>
                <dt className="text-ink-500">CGST</dt>
                <dd className="text-right tabular-nums">{formatINR(s.cgst)}</dd>
                <dt className="text-ink-500">SGST</dt>
                <dd className="text-right tabular-nums">{formatINR(s.sgst)}</dd>
              </>
            )}
            {s.mode === "INTER" && (
              <>
                <dt className="text-ink-500">IGST</dt>
                <dd className="text-right tabular-nums">{formatINR(s.igst)}</dd>
              </>
            )}
          </dl>
        </Card>
      )}
    </>
  );
}
