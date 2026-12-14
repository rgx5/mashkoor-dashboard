import { AlertTriangle, CheckCircle2, ShieldCheck } from "lucide-react";
import { Link } from "react-router";
import { errorMessage } from "@/core/api/errors";
import { Button } from "@/core/ui/Button";
import { Badge, Card } from "@/core/ui/layout";
import { useBooksCheck } from "../api";

const checkedAt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** Do wallets, bookings, invoices and payments agree? Asked for with a button, since it reads every money record. */
export function BooksCheckCard() {
  const { data, error, isFetching, refetch } = useBooksCheck();
  const found = data?.checks.filter((c) => c.count > 0) ?? [];

  return (
    // The result is announced to screen readers when it arrives.
    <div aria-live="polite">
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${!data ? "bg-plum-50 text-plum-700" : data.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600"}`}>
              {!data ? <ShieldCheck className="h-5 w-5" aria-hidden /> : data.ok ? <CheckCircle2 className="h-5 w-5" aria-hidden /> : <AlertTriangle className="h-5 w-5" aria-hidden />}
            </span>
            <div>
              <h2 className="text-base font-semibold">{!data ? "Do the records agree?" : data.ok ? "The money records agree" : "Some money records don't agree"}</h2>
              <p className="mt-0.5 text-sm text-ink-500">
                {data ? `Checked at ${checkedAt.format(new Date(data.checkedAt))}. ${data.checks.length} checks across all records.` : "Compares agency wallets, bookings, invoices, payments and entries. It changes nothing."}
              </p>
            </div>
          </div>
          <Button size="sm" variant="secondary" loading={isFetching} onClick={() => void refetch()}>
            {data ? "Check again" : "Check the books"}
          </Button>
        </div>

        {error && <p className="mt-3 text-sm text-red-600">{errorMessage(error, "Unable to check the books")}</p>}

        {found.length > 0 && (
          <ul className="mt-4 divide-y divide-line border-t border-line">
            {found.map((check) => (
              <li key={check.id} className="py-3">
                <details>
                  <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-sm font-semibold text-ink-900">
                    <Badge tone={check.severity === "error" ? "red" : "amber"}>{check.severity === "error" ? "Not right" : "Worth a look"}</Badge>
                    {check.title}
                    <span className="font-normal text-ink-500">
                      · {check.count.toLocaleString("en-IN")} record{check.count === 1 ? "" : "s"}
                    </span>
                  </summary>
                  <ul className="mt-2 space-y-1 text-sm">
                    {check.examples.map((issue, i) => (
                      <li key={`${issue.refNo}-${i}`} className="flex flex-wrap gap-x-2">
                        <Link to={issue.path} className="font-semibold text-plum-700 hover:underline">
                          {issue.refNo}
                        </Link>
                        <span className="text-ink-700">{issue.detail}</span>
                      </li>
                    ))}
                    {check.count > check.examples.length && <li className="text-ink-500">The first {check.examples.length} are listed. The rest appear as these are put right.</li>}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
