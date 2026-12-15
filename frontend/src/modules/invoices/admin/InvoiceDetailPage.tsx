import { amountInWords, INVOICE_PAYMENT_STATE_LABELS, lineTotal, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS, type InvoiceDetail, type InvoicePaymentEntry } from "@mashkoor/shared";
import { AlertTriangle, Check, FileMinus, Mail, Pencil, Plus, X } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { errorMessage, withToast } from "@/core/api/errors";
import { formatDate, formatDateTime, formatINR } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button, buttonClass } from "@/core/ui/Button";
import { PdfDownloadMenu } from "@/core/ui/PdfDownloadMenu";
import { cn } from "@/core/ui/cn";
import { Badge, Card, EmptyState } from "@/core/ui/layout";
import { BackLink, DetailList } from "@/core/ui/misc";
import { FullPageSpinner } from "@/core/ui/Spinner";
import { RecordPaymentDialog, useRejectPayment, useVerifyPayment } from "@/modules/payments";
import { downloadInvoice, useCancelInvoice, useInvoice, useSendInvoice } from "../api";
import { CreditNoteDialog } from "./CreditNoteDialog";
import { creditNoteTone } from "./CreditNotesPage";
import { InvoiceRemindersCard } from "./InvoiceRemindersCard";
import { invoiceTone } from "./InvoicesPage";
import { askText, confirmAction } from "@/core/ui/ask";

/** The tax as it was issued: who billed whom, from where to where, and how the tax splits. */
function GstSummaryCard({ gst, total }: { gst: NonNullable<InvoiceDetail["gst"]>; total: number }) {
  const s = gst.summary;
  const taxInvoice = s.mode !== "NONE";
  return (
    <Card className="p-5">
      <h2 className="mb-3 text-base font-semibold">{taxInvoice ? "GST" : "Tax"}</h2>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-ink-500">Billed by</dt>
          <dd className="font-medium">{gst.seller.name}</dd>
          {gst.seller.gstin && <dd className="text-ink-500">GSTIN {gst.seller.gstin}</dd>}
        </div>
        <div>
          <dt className="text-xs text-ink-500">Billed to</dt>
          <dd className="font-medium">{gst.buyer.name}</dd>
          {gst.buyer.gstin && <dd className="text-ink-500">GSTIN {gst.buyer.gstin}</dd>}
          {gst.buyer.address && <dd className="whitespace-pre-line text-ink-500">{gst.buyer.address}</dd>}
        </div>
        {taxInvoice && gst.placeOfSupply && (
          <div>
            <dt className="text-xs text-ink-500">Place of supply</dt>
            <dd className="font-medium">
              {gst.placeOfSupply.name} ({gst.placeOfSupply.code})
            </dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-ink-500">Amount in words</dt>
          <dd className="font-medium">{amountInWords(total)}</dd>
        </div>
      </dl>
      <table className="mt-4 w-full text-left text-sm">
        <thead className="border-b border-line text-xs tracking-wide text-ink-500 uppercase">
          <tr>
            <th className="py-2 font-semibold">Rate</th>
            <th className="py-2 text-right font-semibold">Taxable value</th>
            {s.mode === "INTRA" && (
              <>
                <th className="py-2 text-right font-semibold">CGST</th>
                <th className="py-2 text-right font-semibold">SGST</th>
              </>
            )}
            {s.mode === "INTER" && <th className="py-2 text-right font-semibold">IGST</th>}
            <th className="py-2 text-right font-semibold">Tax</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line tabular-nums">
          {s.byRate.map((r) => (
            <tr key={r.rate}>
              <td className="py-2">{r.rate}%</td>
              <td className="py-2 text-right">{formatINR(r.taxable)}</td>
              {s.mode === "INTRA" && (
                <>
                  <td className="py-2 text-right">{formatINR(r.cgst)}</td>
                  <td className="py-2 text-right">{formatINR(r.sgst)}</td>
                </>
              )}
              {s.mode === "INTER" && <td className="py-2 text-right">{formatINR(r.igst)}</td>}
              <td className="py-2 text-right">{formatINR(r.tax)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="py-2">Total</td>
            <td className="py-2 text-right">{formatINR(s.taxable)}</td>
            {s.mode === "INTRA" && (
              <>
                <td className="py-2 text-right">{formatINR(s.cgst)}</td>
                <td className="py-2 text-right">{formatINR(s.sgst)}</td>
              </>
            )}
            {s.mode === "INTER" && <td className="py-2 text-right">{formatINR(s.igst)}</td>}
            <td className="py-2 text-right">{formatINR(s.tax)}</td>
          </tr>
        </tbody>
      </table>
    </Card>
  );
}

const paymentTone = (s: InvoicePaymentEntry["status"]) => (s === "VERIFIED" ? "green" : s === "REJECTED" ? "red" : "amber");

export function InvoiceDetailPage() {
  const { id = "" } = useParams();
  const { data: invoice, isLoading, error } = useInvoice(id);
  const ability = useAbility("admin");
  const send = useSendInvoice();
  const cancel = useCancelInvoice();
  const verify = useVerifyPayment();
  const reject = useRejectPayment();
  const [recording, setRecording] = useState(false);
  const [crediting, setCrediting] = useState(false);

  if (isLoading) return <FullPageSpinner />;
  if (error || !invoice)
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Invoice not available"
        description={errorMessage(error, "It may have been removed.")}
        action={
          <Link to="/admin/invoices" className={buttonClass("secondary")}>
            Back to invoices
          </Link>
        }
      />
    );

  const cancelled = invoice.state === "CANCELLED";
  const canCollect = ability.can("collect", "Booking") && !cancelled;
  const canEdit = ability.can("update", "Invoice");
  const canCredit = ability.can("credit", "Invoice") && !cancelled && invoice.creditSummary.creditable > 0;

  const sendInvoice = async () => {
    try {
      const result = await send.mutateAsync(invoice.id);
      if (result.sent) toast.success(`Invoice emailed to ${invoice.customerEmail}${result.payLink ? " with a pay link" : ""}`);
      else toast.error(result.reason ?? "Could not send the invoice");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <>
      <BackLink to="/admin/invoices">Invoices</BackLink>

      <Card className="mb-6 p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold">{invoice.refNo}</h1>
              <Badge tone={invoiceTone(invoice.state)}>{INVOICE_PAYMENT_STATE_LABELS[invoice.state]}</Badge>
              {invoice.overdue && (
                <Badge tone="red">
                  Overdue · {invoice.daysOverdue} day{invoice.daysOverdue === 1 ? "" : "s"}
                </Badge>
              )}
              {invoice.sentAt && <Badge tone="neutral">Sent {formatDate(invoice.sentAt)}</Badge>}
            </div>
            {invoice.subject && <p className="mt-1 text-sm font-medium text-ink-700">{invoice.subject}</p>}
            <p className="mt-1 text-sm text-ink-500">
              <Link to={`/admin/customers/${invoice.customer.id}`} className="font-medium text-plum-700 hover:underline">
                {invoice.customer.fullName}
              </Link>{" "}
              ·{" "}
              <Link to={`/admin/bookings/${invoice.booking.id}`} className="hover:underline">
                {invoice.booking.refNo}
              </Link>
              {invoice.lead && (
                <>
                  {" "}
                  ·{" "}
                  <Link to={`/admin/leads/${invoice.lead.id}`} className="hover:underline">
                    {invoice.lead.refNo}
                  </Link>
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <PdfDownloadMenu
              withHint="Every item with its own price, discount and tax"
              withoutHint="The items, and one total for all of them"
              onDownload={(breakup) => void withToast(downloadInvoice(invoice.id, `${invoice.refNo.replace(/\//g, "-")}${breakup ? "" : "-total-only"}.pdf`, breakup), "Invoice downloaded")}
            />
            {canEdit && !cancelled && (
              <Link to={`/admin/invoices/${invoice.id}/edit`} className={buttonClass("secondary", "sm")}>
                <Pencil className="h-4 w-4" aria-hidden /> Edit
              </Link>
            )}
            {canEdit && !cancelled && (
              <Button variant="secondary" size="sm" loading={send.isPending} onClick={sendInvoice}>
                <Mail className="h-4 w-4" aria-hidden /> {invoice.sentAt ? "Send again" : "Email to customer"}
              </Button>
            )}
            {canCredit && (
              <Button variant="secondary" size="sm" onClick={() => setCrediting(true)}>
                <FileMinus className="h-4 w-4" aria-hidden /> Issue credit note
              </Button>
            )}
            {canCollect && invoice.balance > 0 && (
              <Button size="sm" onClick={() => setRecording(true)}>
                <Plus className="h-4 w-4" aria-hidden /> Record payment
              </Button>
            )}
            {canEdit && !cancelled && invoice.paid === 0 && invoice.credited === 0 && (
              <Button
                variant="danger"
                size="sm"
                onClick={async () => {
                  if (await confirmAction(`Cancel invoice ${invoice.refNo}? You can raise a new one afterwards.`, { confirmLabel: "Cancel invoice" })) void withToast(cancel.mutateAsync(invoice.id), "Invoice cancelled");
                }}
              >
                Cancel invoice
              </Button>
            )}
          </div>
        </div>

        <dl className={cn("mt-5 grid gap-3 rounded-lg bg-surface p-4 text-sm", invoice.credited > 0 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")}>
          <div>
            <dt className="text-xs text-ink-500">Total</dt>
            <dd className="text-lg font-semibold">{formatINR(invoice.total)}</dd>
          </div>
          {invoice.credited > 0 && (
            <div>
              <dt className="text-xs text-ink-500">Credited</dt>
              <dd className="text-lg font-semibold text-gold-700">− {formatINR(invoice.credited)}</dd>
            </div>
          )}
          <div>
            <dt className="text-xs text-ink-500">Paid</dt>
            <dd className="text-lg font-semibold text-emerald-700">{formatINR(invoice.paid)}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-500">Balance due</dt>
            <dd className={cn("text-lg font-semibold", invoice.balance > 0 ? "text-red-600" : "text-emerald-700")}>{formatINR(invoice.balance)}</dd>
          </div>
        </dl>
        {invoice.refundDue > 0 && invoice.state !== "CANCELLED" && (
          <p className="mt-4 rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">
            The customer has paid {formatINR(invoice.refundDue)} more than they now owe. Give it back from{" "}
            <Link to={`/admin/bookings/${invoice.booking.id}`} className="font-semibold underline">
              booking {invoice.booking.refNo}
            </Link>{" "}
            (Payments → Refund).
          </p>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Card className="overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface/60 text-xs tracking-wide text-ink-500 uppercase">
                <tr>
                  <th className="px-4 py-3 font-semibold">Description</th>
                  <th className="px-4 py-3 text-right font-semibold">Qty</th>
                  <th className="px-4 py-3 text-right font-semibold">Rate</th>
                  <th className="px-4 py-3 text-right font-semibold">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {invoice.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{l.description}</p>
                      {l.detail && <p className="text-xs whitespace-pre-line text-ink-500">{l.detail}</p>}
                      {((l.discount ?? 0) > 0 || (l.taxPercent ?? 0) > 0) && (
                        <p className="text-xs text-ink-500">
                          {(l.discount ?? 0) > 0 && `Less ${formatINR(l.discount ?? 0)}`}
                          {(l.discount ?? 0) > 0 && (l.taxPercent ?? 0) > 0 && " · "}
                          {(l.taxPercent ?? 0) > 0 && `Tax ${l.taxPercent}%`}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{l.quantity}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(l.unitPrice)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(lineTotal(l))}</td>
                  </tr>
                ))}
                {invoice.adjustment !== 0 && (
                  <tr className="text-ink-500">
                    <td className="px-4 py-2.5" colSpan={3}>
                      {invoice.adjustment < 0 ? "Discount" : "Adjustment"}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatINR(invoice.adjustment)}</td>
                  </tr>
                )}
                <tr className="bg-plum-50/50 font-semibold">
                  <td className="px-4 py-3" colSpan={3}>
                    Total
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatINR(invoice.total)}</td>
                </tr>
              </tbody>
            </table>
          </Card>

          {invoice.gst && <GstSummaryCard gst={invoice.gst} total={invoice.total} />}

          {invoice.creditNotes.length > 0 && (
            <Card className="p-5">
              <h2 className="mb-3 text-base font-semibold">Credit notes</h2>
              <ul className="divide-y divide-line">
                {invoice.creditNotes.map((n) => (
                  <li key={n.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <span>
                      <Link to={`/admin/credit-notes/${n.id}`} className="font-semibold text-plum-700 hover:underline">
                        {n.refNo}
                      </Link>{" "}
                      <Badge tone={creditNoteTone(n.status)}>{n.status === "CANCELLED" ? "Cancelled" : "Issued"}</Badge>
                      <span className="block text-xs text-ink-500">
                        {formatDate(n.issueDate)} · {n.reason}
                      </span>
                    </span>
                    <span className={cn("font-semibold whitespace-nowrap", n.status === "CANCELLED" && "text-ink-500 line-through")}>{formatINR(n.total)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card className="p-5">
            <h2 className="mb-3 text-base font-semibold">Payment entries</h2>
            {invoice.payments.length === 0 && <p className="text-sm text-ink-500">No payments recorded against this invoice yet.</p>}
            <ul className="divide-y divide-line">
              {invoice.payments.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <span>
                    <span className="font-semibold">{p.direction === "REFUND" ? "Refund" : PAYMENT_METHOD_LABELS[p.method]}</span> <Badge tone={paymentTone(p.status)}>{PAYMENT_STATUS_LABELS[p.status]}</Badge>
                    <span className="block text-xs text-ink-500">
                      {p.receiptNo} · {formatDateTime(p.createdAt)}
                      {p.reference && ` · ${p.reference}`}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={cn("font-semibold", p.direction === "REFUND" && "text-red-600")}>
                      {p.direction === "REFUND" ? "−" : ""}
                      {formatINR(p.amount)}
                    </span>
                    {canCollect && p.status === "PENDING" && (
                      <>
                        <Button variant="ghost" size="sm" aria-label="Verify payment" onClick={() => withToast(verify.mutateAsync(p.id), "Payment verified")}>
                          <Check className="h-4 w-4 text-emerald-600" aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label="Reject payment"
                          onClick={async () => {
                            const reason = await askText({ title: "Reject payment", label: "Why is this payment being rejected?", confirmLabel: "Reject payment" });
                            if (reason) void withToast(reject.mutateAsync({ id: p.id, reason }), "Payment rejected");
                          }}
                        >
                          <X className="h-4 w-4 text-red-600" aria-hidden />
                        </Button>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-500">A payment counts towards the invoice once it is verified. When the invoice is paid in full, the lead is marked Won.</p>
          </Card>
        </div>

        <aside className="space-y-6">
          <InvoiceRemindersCard invoice={invoice} canEdit={canEdit} />
          <Card className="p-5">
            <h2 className="mb-3 text-base font-semibold">Details</h2>
            <DetailList
              items={[
                { label: "Issued", value: formatDate(invoice.issueDate) },
                { label: "Due by", value: invoice.dueDate ? formatDate(invoice.dueDate) : "— (reminders need a due date)" },
                { label: "Email", value: invoice.customerEmail ?? "No email on file" },
              ]}
            />
            {invoice.notes && <p className="mt-4 rounded-lg bg-surface p-3 text-sm whitespace-pre-line text-ink-700">{invoice.notes}</p>}
            {invoice.terms && (
              <div className="mt-4">
                <p className="mb-1 text-xs font-semibold text-ink-500">Terms</p>
                <p className="text-xs whitespace-pre-line text-ink-700">{invoice.terms}</p>
              </div>
            )}
          </Card>
        </aside>
      </div>

      {crediting && <CreditNoteDialog invoice={invoice} open onClose={() => setCrediting(false)} />}
      <RecordPaymentDialog bookingId={invoice.booking.id} invoiceId={invoice.id} open={recording} onClose={() => setRecording(false)} />
    </>
  );
}
