import { REMINDER_STAGE_LABELS, type InvoiceDetail } from "@mashkoor/shared";
import { BellRing, Pause, Play, Send } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatDate, formatDateTime } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { Badge, Card } from "@/core/ui/layout";
import { Spinner } from "@/core/ui/Spinner";
import { useInvoiceReminders, usePauseReminders, useRemindInvoice, useResumeReminders } from "../api";

/** What the customer has been reminded about and what is next, with buttons to nudge them now or pause the automatic ones. */
export function InvoiceRemindersCard({ invoice, canEdit }: { invoice: InvoiceDetail; canEdit: boolean }) {
  const { data, isLoading } = useInvoiceReminders(invoice.id);
  const remind = useRemindInvoice();
  const pause = usePauseReminders();
  const resume = useResumeReminders();
  const cancelled = invoice.state === "CANCELLED";
  const settled = invoice.balance <= 0;

  // Nothing to say about a cancelled or fully paid invoice that never had a reminder.
  if (!isLoading && data && data.sent.length === 0 && (cancelled || settled)) return null;

  const sendNow = async () => {
    try {
      const result = await remind.mutateAsync(invoice.id);
      toast.success(`Reminder emailed to ${invoice.customerEmail}${result.payLink ? " with a pay link" : ""}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const toggle = async () => {
    try {
      if (data?.paused) {
        await resume.mutateAsync(invoice.id);
        toast.success("Automatic reminders resumed");
      } else {
        await pause.mutateAsync(invoice.id);
        toast.success("Automatic reminders paused for this invoice");
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Card className="p-5">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
        <BellRing className="h-4 w-4 text-plum-600" aria-hidden /> Payment reminders
        {data?.paused && <Badge tone="amber">Paused</Badge>}
      </h2>

      {isLoading || !data ? (
        <Spinner />
      ) : (
        <>
          {data.blockedReason ? (
            <p className="text-sm text-ink-500">{data.blockedReason}</p>
          ) : data.paused ? (
            <p className="text-sm text-ink-500">Automatic reminders are paused for this invoice. Nothing will be sent until you resume them.</p>
          ) : data.next ? (
            <p className="text-sm text-ink-700">
              Next reminder: <span className="font-semibold">{formatDate(data.next.date)}</span> <span className="text-ink-500">({REMINDER_STAGE_LABELS[data.next.stage].toLowerCase()})</span>
            </p>
          ) : (
            <p className="text-sm text-ink-500">No more reminders are scheduled.</p>
          )}

          {data.sent.length > 0 && (
            <ul className="mt-3 divide-y divide-line rounded-lg border border-line text-sm">
              {[...data.sent].reverse().map((s) => (
                <li key={s.at} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span>{REMINDER_STAGE_LABELS[s.stage]}</span>
                  <span className="text-xs text-ink-500">{formatDateTime(s.at)}</span>
                </li>
              ))}
            </ul>
          )}

          {canEdit && !cancelled && !settled && (
            <div className="mt-4 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void sendNow()} loading={remind.isPending} disabled={!invoice.customerEmail || !invoice.dueDate}>
                <Send className="h-4 w-4" aria-hidden /> Send reminder now
              </Button>
              {data.enabled && (
                <Button size="sm" variant="ghost" onClick={() => void toggle()} loading={pause.isPending || resume.isPending}>
                  {data.paused ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />} {data.paused ? "Resume reminders" : "Pause reminders"}
                </Button>
              )}
            </div>
          )}
          {!data.enabled && (
            <p className="mt-3 text-xs text-ink-500">
              Automatic reminders are off.{" "}
              <Link to="/admin/company-profile" className="font-semibold text-plum-700 hover:underline">
                Change this in Company profile
              </Link>
              .
            </p>
          )}
        </>
      )}
    </Card>
  );
}
