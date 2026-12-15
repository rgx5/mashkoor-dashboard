import type { TravellerDocumentRow } from "@mashkoor/shared";
import { Check, Download, Trash2, X } from "lucide-react";
import { useState } from "react";
import { errorMessage, withToast } from "@/core/api/errors";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { TextareaField } from "@/core/ui/form";
import { toast } from "sonner";
import { openTravellerDocument, useDeleteDocument, useReviewDocument } from "./api";
import { confirmAction } from "@/core/ui/ask";

/** Open, approve, reject and delete — each shown only to someone allowed to do it. */
export function DocumentActions({ doc }: { doc: TravellerDocumentRow }) {
  const ability = useAbility("admin");
  const review = useReviewDocument();
  const remove = useDeleteDocument();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  return (
    <>
      {ability.can("reveal", "TravellerDocument") && (
        <Button variant="ghost" size="sm" aria-label={`Download ${doc.label} of ${doc.travellerName}`} onClick={() => void openTravellerDocument(doc.id, doc.fileName).catch((e) => toast.error(errorMessage(e)))}>
          <Download className="h-4 w-4" aria-hidden />
        </Button>
      )}
      {ability.can("update", "TravellerDocument") && doc.status === "UPLOADED" && (
        <>
          <Button variant="ghost" size="sm" aria-label={`Approve ${doc.label}`} onClick={() => void withToast(review.mutateAsync({ id: doc.id, input: { decision: "APPROVED" } }), "Approved")}>
            <Check className="h-4 w-4 text-emerald-600" aria-hidden />
          </Button>
          <Button variant="ghost" size="sm" aria-label={`Reject ${doc.label}`} onClick={() => setRejecting(true)}>
            <X className="h-4 w-4 text-red-600" aria-hidden />
          </Button>
        </>
      )}
      {ability.can("delete", "TravellerDocument") && (
        <Button variant="ghost" size="sm" aria-label={`Delete ${doc.label} of ${doc.travellerName}`} onClick={async () => (await confirmAction(`Delete ${doc.label} of ${doc.travellerName}? It is removed from every booking that uses it.`)) && void withToast(remove.mutateAsync(doc.id), "Document deleted")}>
          <Trash2 className="h-4 w-4 text-red-600" aria-hidden />
        </Button>
      )}
      <Dialog open={rejecting} onClose={() => setRejecting(false)} title={`Reject ${doc.label}`} description="Say what is wrong so it can be sent again.">
        <div className="space-y-4">
          <TextareaField label="Reason" required rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={reason.trim().length < 3}
              loading={review.isPending}
              onClick={() => void withToast(review.mutateAsync({ id: doc.id, input: { decision: "REJECTED", reason } }), "Rejected").then(() => setRejecting(false))}
            >
              Reject
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
