import { VISA_STATUS_LABELS, type VisaCasePublic, type VisaStatus } from "@mashkoor/shared";
import { Stamp } from "lucide-react";
import { formatDate } from "@/core/format";
import { Badge, Card } from "@/core/ui/layout";

const tone = (status: VisaStatus) => (status === "APPROVED" ? "green" : status === "REJECTED" || status === "EXPIRED" ? "red" : status === "NOT_STARTED" ? "neutral" : "plum");

/** A read-only view of visa progress on a booking — no internal notes, for the B2C and B2B portals. */
export function VisaStatusCard({ cases }: { cases: VisaCasePublic[] }) {
  if (cases.length === 0) return null;

  return (
    <Card className="mb-4 p-5">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
        <Stamp className="h-4 w-4 text-plum-600" aria-hidden /> Visa status
      </h2>
      <ul className="divide-y divide-line text-sm">
        {cases.map((v) => {
          const done = v.checklist.filter((c) => c.received).length;
          return (
            <li key={v.id} className="py-3 first:pt-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink-900">
                  {v.traveler.firstName} {v.traveler.lastName} · {v.country}
                  {v.visaType ? ` (${v.visaType})` : ""}
                </span>
                <Badge tone={tone(v.status)}>{VISA_STATUS_LABELS[v.status]}</Badge>
              </div>
              <p className="mt-1 text-xs text-ink-500">
                {v.checklist.length > 0 && `${done}/${v.checklist.length} documents ready`}
                {v.referenceNumber && ` · Ref ${v.referenceNumber}`}
                {v.submittedAt && ` · Submitted ${formatDate(v.submittedAt)}`}
                {v.decisionAt && ` · Decided ${formatDate(v.decisionAt)}`}
                {v.expiryDate && ` · Valid until ${formatDate(v.expiryDate)}`}
              </p>
              {v.status === "REJECTED" && v.rejectionReason && <p className="mt-1 text-xs text-red-600">{v.rejectionReason}</p>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
