import { addDaysYmd, istYmd } from "@mashkoor/shared";
import { Lock, LockOpen } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatDate } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { FormError, TextareaField, TextField } from "@/core/ui/form";
import { Card } from "@/core/ui/layout";
import { usePeriodLock, useSetPeriodLock } from "../api";

/** The last day of last month: where most accountants close the books. */
const lastMonthEnd = () => addDaysYmd(`${istYmd().slice(0, 8)}01`, -1);

/** Month-end locking: nothing dated on or before the closing date can be recorded, changed or cancelled. */
export function BooksClosedCard() {
  const ability = useAbility("admin");
  const { data } = usePeriodLock();
  const save = useSetPeriodLock();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const closedThrough = data?.lockedThrough ?? null;
  const isAdmin = ability.can("manage", "FinanceEntry");
  // Moving the date back lets old figures change again, so it needs an administrator and a reason.
  const reopening = closedThrough !== null && (date === "" || date < closedThrough);
  const canChange = ability.can("update", "FinanceEntry") && (!reopening || isAdmin);

  if (!data) return null;

  const show = () => {
    setDate(closedThrough ?? lastMonthEnd());
    setReason("");
    setError(null);
    setOpen(true);
  };
  const submit = async (lockedThrough: string | null) => {
    setError(null);
    try {
      await save.mutateAsync({ lockedThrough, reason: reason || null });
      toast.success(lockedThrough ? `Books closed up to ${formatDate(lockedThrough)}` : "Books reopened");
      setOpen(false);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <>
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${closedThrough ? "bg-plum-50 text-plum-700" : "bg-surface text-ink-500"}`}>
              {closedThrough ? <Lock className="h-5 w-5" aria-hidden /> : <LockOpen className="h-5 w-5" aria-hidden />}
            </span>
            <div>
              <h2 className="text-base font-semibold">{closedThrough ? `Books closed up to ${formatDate(closedThrough)}` : "Books are open"}</h2>
              <p className="mt-0.5 text-sm text-ink-500">
                {closedThrough
                  ? `Nothing dated on or before then can be recorded, changed or cancelled. Corrections go in today's date.${data.changedBy ? ` Set by ${data.changedBy}.` : ""}`
                  : "Close a month once it is checked, so its figures can't change afterwards."}
              </p>
            </div>
          </div>
          {ability.can("update", "FinanceEntry") && (
            <Button size="sm" variant="secondary" onClick={show}>
              {closedThrough ? "Change" : "Close the books"}
            </Button>
          )}
        </div>
      </Card>

      <Dialog open={open} onClose={() => setOpen(false)} title={closedThrough ? "Change the closing date" : "Close the books"} description="Entries, invoices, credit notes and forex stock dated on or before this day are locked. Today always stays open.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(date || null);
          }}
        >
          <FormError message={error} />
          <TextField label="Closed up to and including" type="date" max={addDaysYmd(istYmd(), -1)} value={date} onChange={(e) => setDate(e.target.value)} hint={closedThrough ? "Leave empty to reopen everything" : undefined} />
          {reopening && (
            <>
              {!isAdmin && <p className="rounded-lg bg-gold-50 px-3 py-2 text-sm text-gold-700">Only an administrator can move the date back or reopen the books.</p>}
              <TextareaField label="Why are the books being reopened?" rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} hint="Kept in the audit log" />
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} disabled={!canChange || date === closedThrough || (reopening && reason.trim().length < 3)}>
              {reopening ? "Reopen" : "Close the books"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
