import { CHECKLIST_STATUS_LABELS, type TravellerDocumentRow } from "@mashkoor/shared";
import { errorMessage } from "@/core/api/errors";
import { formatDate } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Badge, Card } from "@/core/ui/layout";
import { useCustomerVault } from "./api";
import { DocumentActions } from "./DocumentActions";

/** Passports, photos and other papers kept for this customer's travellers, across all their trips. */
export function CustomerVault({ customerId }: { customerId: string }) {
  const ability = useAbility("admin");
  if (!ability.can("read", "TravellerDocument")) return null;
  return <Vault customerId={customerId} />;
}

function Vault({ customerId }: { customerId: string }) {
  const { data, error } = useCustomerVault(customerId);
  const tone = (s: TravellerDocumentRow["status"]) => (s === "APPROVED" ? "green" : s === "REJECTED" ? "red" : "amber");
  return (
    <Card className="mb-4 p-5">
      <h2 className="text-base font-semibold">Traveller documents</h2>
      <p className="mb-3 text-sm text-ink-500">Kept for the traveller and reused on later trips. Every download is recorded.</p>
      {error && <p className="text-sm text-red-600">{errorMessage(error)}</p>}
      {data?.length === 0 && <p className="text-sm text-ink-500">Nothing on file. Request documents from a booking.</p>}
      <ul className="divide-y divide-line">
        {data?.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0">
              <span className="font-medium">
                {d.travellerName} · {d.label}
              </span>
              <span className="block truncate text-xs text-ink-500">
                {d.fileName} · added {formatDate(d.createdAt)}
                {d.uploadedBy && ` by ${d.uploadedBy}`}
                {d.expiresOn && ` · expires ${formatDate(d.expiresOn)}`}
              </span>
            </span>
            <span className="flex items-center gap-1">
              <Badge tone={tone(d.status)}>{CHECKLIST_STATUS_LABELS[d.status]}</Badge>
              <DocumentActions doc={d} />
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
