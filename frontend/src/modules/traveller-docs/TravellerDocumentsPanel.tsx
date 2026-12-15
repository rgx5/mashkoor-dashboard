import { CHECKLIST_STATUS_LABELS, TRAVELLER_DOCUMENT_ACCEPT, type ChecklistItemRow, type ChecklistItemStatus, type DocumentTemplateItem } from "@mashkoor/shared";
import { FileText, Plus, Upload, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage, withToast } from "@/core/api/errors";
import { formatDate } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { inputClass, TextField } from "@/core/ui/form";
import { Badge, Card } from "@/core/ui/layout";
import { useBookingChecklist, useDocumentTemplates, useRemoveChecklistItem, useRequestDocuments, useUploadTravellerDocument } from "./api";
import { DocumentActions } from "./DocumentActions";
import { UploadLinkSection } from "./UploadLinkSection";

const TONE: Record<ChecklistItemStatus, "neutral" | "amber" | "green" | "red"> = { REQUESTED: "neutral", UPLOADED: "amber", APPROVED: "green", REJECTED: "red", EXPIRED: "red" };

type Traveller = { id: string; firstName: string; lastName?: string | null };
type Target = { travelerId: string; travellerName: string; item: ChecklistItemRow };

/** What this booking still needs from each traveller, and the files that fill it. */
export function TravellerDocumentsPanel({ bookingId, travelers }: { bookingId: string; travelers: Traveller[] }) {
  const ability = useAbility("admin");
  const { data, error } = useBookingChecklist(bookingId);
  const removeItem = useRemoveChecklistItem();
  const [requesting, setRequesting] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const canAdd = ability.can("create", "TravellerDocument");

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <FileText className="h-4 w-4 text-plum-600" aria-hidden /> Traveller documents
          </h2>
          {data && data.travellers.length > 0 && (
            <p className="mt-1 text-sm text-ink-500">
              {data.summary.approved} of {data.summary.total} required approved
              {data.summary.toReview > 0 && ` · ${data.summary.toReview} to review`}
              {data.summary.missing > 0 && ` · ${data.summary.missing} missing`}
              {data.dueDate && ` · due ${formatDate(data.dueDate)}`}
            </p>
          )}
        </div>
        {canAdd && (
          <Button size="sm" variant="secondary" onClick={() => setRequesting(true)} disabled={travelers.length === 0}>
            <Plus className="h-4 w-4" aria-hidden /> Request documents
          </Button>
        )}
      </div>

      {error && <p className="mt-3 text-sm text-red-600">{errorMessage(error)}</p>}
      {travelers.length === 0 && <p className="mt-3 text-sm text-ink-500">Add travellers to this booking first.</p>}
      {travelers.length > 0 && data?.travellers.length === 0 && <p className="mt-3 text-sm text-ink-500">Nothing requested yet.</p>}

      {data?.travellers.map((t) => (
        <div key={t.id} className="mt-4">
          <h3 className="text-sm font-semibold text-ink-900">{t.name}</h3>
          <ul className="mt-1 divide-y divide-line">
            {t.items.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{item.label}</span>
                  {!item.required && <span className="text-xs text-ink-500"> (optional)</span>}
                  {item.document && (
                    <span className="block truncate text-xs text-ink-500">
                      {item.document.fileName}
                      {item.document.expiresOn && ` · expires ${formatDate(item.document.expiresOn)}`}
                      {item.status === "REJECTED" && item.document.rejectReason && ` · ${item.document.rejectReason}`}
                    </span>
                  )}
                </span>
                <span className="flex items-center gap-1">
                  <Badge tone={TONE[item.status]}>{CHECKLIST_STATUS_LABELS[item.status]}</Badge>
                  {item.document && <DocumentActions doc={item.document} />}
                  {canAdd && item.status !== "APPROVED" && (
                    <Button variant="ghost" size="sm" aria-label={`Upload ${item.label} for ${t.name}`} onClick={() => setTarget({ travelerId: t.id, travellerName: t.name, item })}>
                      <Upload className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                  {canAdd && !item.document && (
                    <Button variant="ghost" size="sm" aria-label={`Remove ${item.label} from ${t.name}'s list`} onClick={() => void withToast(removeItem.mutateAsync(item.id), "Removed from the list")}>
                      <X className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {canAdd && <UploadLinkSection bookingId={bookingId} hasList={(data?.travellers.length ?? 0) > 0} />}

      {requesting && <RequestDialog bookingId={bookingId} travelers={travelers} onClose={() => setRequesting(false)} />}
      {target && <UploadDialog target={target} onClose={() => setTarget(null)} />}
    </Card>
  );
}

function RequestDialog({ bookingId, travelers, onClose }: { bookingId: string; travelers: Traveller[]; onClose: () => void }) {
  const { data: templates } = useDocumentTemplates();
  const request = useRequestDocuments();
  const [templateName, setTemplateName] = useState("");
  const [items, setItems] = useState<(DocumentTemplateItem & { on: boolean })[]>([]);
  const [who, setWho] = useState<Set<string>>(new Set(travelers.map((t) => t.id)));
  const [dueDate, setDueDate] = useState("");
  const chosen = items.filter((i) => i.on);

  const pick = (name: string) => {
    setTemplateName(name);
    setItems((templates?.find((t) => t.name === name)?.items ?? []).map((i) => ({ ...i, on: true })));
  };

  const submit = async () => {
    try {
      await request.mutateAsync({ bookingId, input: { templateName, dueDate: dueDate || null, travelerIds: [...who], items: chosen.map(({ on: _on, ...item }) => item) } });
      toast.success("Added to the checklist");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Dialog open onClose={onClose} title="Request documents" description="Choose a list, then who it is for. Anything already on file and still valid is ticked off.">
      <div className="space-y-4">
        <label className="block text-sm font-semibold text-ink-700">
          List
          <select aria-label="Document list" className={`${inputClass} mt-1`} value={templateName} onChange={(e) => pick(e.target.value)}>
            <option value="">Choose a list…</option>
            {templates?.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        {items.length > 0 && (
          <fieldset className="space-y-1">
            <legend className="text-sm font-semibold text-ink-700">Documents</legend>
            {items.map((item, i) => (
              <label key={`${item.kind}-${item.label}`} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={item.on} onChange={(e) => setItems(items.map((x, n) => (n === i ? { ...x, on: e.target.checked } : x)))} />
                {item.label}
                {!item.required && <span className="text-xs text-ink-500">(optional)</span>}
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="space-y-1">
          <legend className="text-sm font-semibold text-ink-700">Travellers</legend>
          {travelers.map((t) => (
            <label key={t.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4 accent-plum-600"
                checked={who.has(t.id)}
                onChange={(e) => setWho((s) => { const next = new Set(s); if (e.target.checked) next.add(t.id); else next.delete(t.id); return next; })}
              />
              {t.firstName} {t.lastName ?? ""}
            </label>
          ))}
        </fieldset>
        <TextField label="Needed by" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={request.isPending} disabled={chosen.length === 0 || who.size === 0}>
            Add to checklist
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function UploadDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const upload = useUploadTravellerDocument();
  const [file, setFile] = useState<File | null>(null);
  const [expiresOn, setExpiresOn] = useState("");
  const { item } = target;
  const needsExpiry = item.kind === "PASSPORT" || item.kind === "VISA";

  const submit = async () => {
    if (!file) return;
    try {
      await upload.mutateAsync({ travelerId: target.travelerId, itemId: item.id, kind: item.kind, label: item.label, expiresOn, file });
      toast.success("Uploaded");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Dialog open onClose={onClose} title={`${item.label} — ${target.travellerName}`} description="PDF or photo (JPEG, PNG, WebP, HEIC), up to 10 MB.">
      <div className="space-y-4">
        <input aria-label="File" type="file" accept={TRAVELLER_DOCUMENT_ACCEPT} className={inputClass} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {(needsExpiry || item.kind === "VACCINATION") && <TextField label="Valid until" type="date" required={needsExpiry} value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={upload.isPending} disabled={!file || (needsExpiry && !expiresOn)}>
            Upload
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
