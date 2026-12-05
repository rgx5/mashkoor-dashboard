import { VISA_STATUS_LABELS, type VisaCase, type VisaStatus } from "@mashkoor/shared";
import { Stamp } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Link } from "react-router";
import { formatDate } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { inputClass } from "@/core/ui/form";
import { Badge, Card, EmptyState, PageHeader } from "@/core/ui/layout";
import { Tabs } from "@/core/ui/misc";
import { FullPageSpinner } from "@/core/ui/Spinner";
import { useStaffOptions } from "@/modules/users";
import { useVisaCases } from "../api";
import { VisaCaseDialog } from "../VisaCaseDialog";

type Tab = VisaStatus | "open" | "all";

const tone = (status: VisaStatus) => (status === "APPROVED" ? "green" : status === "REJECTED" || status === "EXPIRED" ? "red" : status === "NOT_STARTED" ? "neutral" : "plum");

export function VisasPage() {
  const [params, setParams] = useSearchParams();
  const ability = useAbility("admin");
  const { data: staff = [] } = useStaffOptions();
  const [editing, setEditing] = useState<VisaCase | null>(null);

  const tab = (params.get("status") as Tab) ?? "open";
  const assignee = params.get("assignee") ?? "all";

  const { data, isLoading } = useVisaCases({ status: tab, assignee });

  const set = (key: string, value: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set(key, value);
      return next;
    });

  return (
    <>
      <PageHeader title="Visa & document tracking" description="Visa checklists and application progress per traveller. Start a case from the traveller's booking." />
      <Card>
        <div className="flex flex-col gap-3 px-4 pt-3 sm:flex-row sm:items-end sm:justify-between">
          <Tabs<Tab>
            value={tab}
            onChange={(v) => set("status", v)}
            className="border-b-0"
            tabs={[
              { value: "open", label: "Open" },
              { value: "SUBMITTED", label: "Submitted" },
              { value: "APPROVED", label: "Approved" },
              { value: "REJECTED", label: "Rejected" },
              { value: "all", label: "All" },
            ]}
          />
          {ability.can("manage", "VisaCase") && (
            <select aria-label="Assignee" value={assignee} onChange={(e) => set("assignee", e.target.value)} className={`${inputClass} mb-2 sm:mb-0 sm:w-56`}>
              <option value="all">Everyone</option>
              <option value="me">Assigned to me</option>
              {staff.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="border-t border-line">
          {isLoading ? (
            <FullPageSpinner />
          ) : !data || data.data.length === 0 ? (
            <EmptyState icon={Stamp} title="No visa cases here" description="Open a booking's traveller list to start one." />
          ) : (
            <ul className="divide-y divide-line">
              {data.data.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <button type="button" onClick={() => setEditing(v)} className="min-w-0 flex-1 text-left">
                    <span className="font-medium text-ink-900">
                      {v.traveler.firstName} {v.traveler.lastName}
                    </span>
                    <span className="ml-2 text-ink-500">
                      {v.country}
                      {v.visaType && ` · ${v.visaType}`} · booking{" "}
                      <Link to={`/admin/bookings/${v.booking.id}`} className="text-plum-700 hover:underline" onClick={(e) => e.stopPropagation()}>
                        {v.booking.refNo}
                      </Link>
                    </span>
                  </button>
                  <span className="hidden text-ink-500 sm:inline">{v.assignedTo?.name ?? "Unassigned"}</span>
                  <span className="hidden text-ink-500 md:inline">{v.expiryDate ? `Expires ${formatDate(v.expiryDate)}` : ""}</span>
                  <Badge tone={tone(v.status)}>{VISA_STATUS_LABELS[v.status]}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
      <VisaCaseDialog open={Boolean(editing)} onClose={() => setEditing(null)} editing={editing} />
    </>
  );
}
