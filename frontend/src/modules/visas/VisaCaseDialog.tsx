import { DEFAULT_VISA_CHECKLIST, VISA_STATUSES, VISA_STATUS_LABELS, type VisaCase, type VisaChecklistItem } from "@mashkoor/shared";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { CheckboxField, inputClass, SelectField, TextareaField, TextField } from "@/core/ui/form";
import { useStaffOptions } from "@/modules/users";
import { useCreateVisaCase, useUpdateVisaCase } from "./api";

interface Traveler {
  id: string;
  firstName: string;
  lastName: string | null;
}

/**
 * Starts a new visa case for a traveller on a booking, or edits one already underway. The checklist is a plain
 * add/remove/tick list until each item needs its own attached file.
 */
export function VisaCaseDialog({
  open,
  onClose,
  bookingId,
  travelers,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  /** Required when creating a fresh case. */
  bookingId?: string;
  travelers?: Traveler[];
  editing?: VisaCase | null;
}) {
  const ability = useAbility("admin");
  const { data: staff = [] } = useStaffOptions();
  const create = useCreateVisaCase();
  const update = useUpdateVisaCase();

  const [travelerId, setTravelerId] = useState("");
  const [country, setCountry] = useState("");
  const [visaType, setVisaType] = useState("");
  const [status, setStatus] = useState<VisaCase["status"]>("NOT_STARTED");
  const [assignedToId, setAssignedToId] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const [rejectionReason, setRejectionReason] = useState("");
  const [notes, setNotes] = useState("");
  const [checklist, setChecklist] = useState<VisaChecklistItem[]>([]);
  const [newItem, setNewItem] = useState("");

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setTravelerId(editing.traveler.id);
      setCountry(editing.country);
      setVisaType(editing.visaType ?? "");
      setStatus(editing.status);
      setAssignedToId(editing.assignedTo?.id ?? "");
      setReferenceNumber(editing.referenceNumber ?? "");
      setExpiryDate(editing.expiryDate ?? "");
      setRejectionReason(editing.rejectionReason ?? "");
      setNotes(editing.notes ?? "");
      setChecklist(editing.checklist);
    } else {
      setTravelerId(travelers?.[0]?.id ?? "");
      setCountry("");
      setVisaType("");
      setStatus("NOT_STARTED");
      setAssignedToId("");
      setReferenceNumber("");
      setExpiryDate("");
      setRejectionReason("");
      setNotes("");
      setChecklist(DEFAULT_VISA_CHECKLIST.map((label) => ({ label, received: false })));
    }
    setNewItem("");
  }, [open, editing, travelers]);

  const canManage = ability.can("manage", "VisaCase");
  const saving = create.isPending || update.isPending;

  const toggleItem = (index: number) => setChecklist((items) => items.map((it, i) => (i === index ? { ...it, received: !it.received } : it)));
  const removeItem = (index: number) => setChecklist((items) => items.filter((_, i) => i !== index));
  const addItem = () => {
    const label = newItem.trim();
    if (!label) return;
    setChecklist((items) => [...items, { label, received: false }]);
    setNewItem("");
  };

  const submit = async () => {
    try {
      if (editing) {
        await update.mutateAsync({
          id: editing.id,
          country,
          visaType: visaType || null,
          status,
          checklist,
          referenceNumber: referenceNumber || null,
          expiryDate: expiryDate || null,
          rejectionReason: rejectionReason || null,
          notes: notes || null,
          assignedToId: assignedToId || null,
        });
        toast.success("Visa case updated");
      } else {
        if (!bookingId || !travelerId) return;
        await create.mutateAsync({ bookingId, travelerId, country, visaType: visaType || undefined, checklist, notes: notes || undefined, assignedToId: assignedToId || undefined });
        toast.success("Visa case started");
      }
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={editing ? "Visa case" : "Start a visa case"} size="lg">
      <div className="space-y-4">
        {!editing && travelers && (
          <SelectField label="Traveller" value={travelerId} onChange={(e) => setTravelerId(e.target.value)} required>
            {travelers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.firstName} {t.lastName}
              </option>
            ))}
          </SelectField>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label="Destination country" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="e.g. Saudi Arabia" required />
          <TextField label="Visa type" value={visaType} onChange={(e) => setVisaType(e.target.value)} placeholder="e.g. Tourist, Umrah" />
        </div>
        {editing && (
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="Status" value={status} onChange={(e) => setStatus(e.target.value as VisaCase["status"])}>
              {VISA_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {VISA_STATUS_LABELS[s]}
                </option>
              ))}
            </SelectField>
            <TextField label="Reference number" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} />
          </div>
        )}
        {canManage && (
          <SelectField label="Assigned to" value={assignedToId} onChange={(e) => setAssignedToId(e.target.value)}>
            <option value="">Unassigned</option>
            {staff.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </SelectField>
        )}
        {editing && (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Expiry date" type="date" value={expiryDate ?? ""} onChange={(e) => setExpiryDate(e.target.value)} />
            {status === "REJECTED" && <TextField label="Rejection reason" value={rejectionReason} onChange={(e) => setRejectionReason(e.target.value)} />}
          </div>
        )}

        <div>
          <p className="mb-1.5 block text-sm font-semibold text-ink-700">Checklist</p>
          <ul className="space-y-1.5 rounded-lg border border-line p-3">
            {checklist.length === 0 && <li className="text-sm text-ink-500">No items yet.</li>}
            {checklist.map((item, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <CheckboxField label={item.label} checked={item.received} onChange={() => toggleItem(i)} />
                <button type="button" aria-label="Remove item" onClick={() => removeItem(i)}>
                  <Trash2 className="h-4 w-4 text-ink-400 hover:text-red-600" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <input
              value={newItem}
              onChange={(e) => setNewItem(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addItem())}
              placeholder="Add a document…"
              className={inputClass}
            />
            <Button type="button" variant="secondary" onClick={addItem}>
              <Plus className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </div>

        <TextareaField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={saving} disabled={!country.trim() || (!editing && !travelerId)} onClick={submit}>
            {editing ? "Save" : "Start case"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
