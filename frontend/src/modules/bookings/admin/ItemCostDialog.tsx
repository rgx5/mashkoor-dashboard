import type { BookingItemRow, BookingItemUpdateData } from "@mashkoor/shared";
import { useState } from "react";
import { withToast } from "@/core/api/errors";
import { formatINR } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { TextField } from "@/core/ui/form";
import { SupplierPicker, type ChosenSupplier } from "@/modules/suppliers";
import { useUpdateBookingItem } from "../api";

/**
 * The supplier's side of one item: who it was bought from, their confirmation number and what they charge. None of it
 * changes what the customer pays.
 */
export function ItemCostDialog({ bookingId, item, onClose }: { bookingId: string; item: BookingItemRow; onClose: () => void }) {
  const update = useUpdateBookingItem();
  const canSeeSupplier = useAbility("admin").can("read", "Supplier");
  // Rooms and seats take their cost from the inventory record.
  const fixedCost = Boolean(item.ratePeriod || item.flightSeatBlock);
  const [cost, setCost] = useState(item.costPrice || item.noSupplierCost ? String(item.costPrice ?? 0) : "");
  const [supplier, setSupplier] = useState<ChosenSupplier | null>(item.supplier);
  const [confirmation, setConfirmation] = useState(item.confirmationNo ?? "");
  const value = Number(cost);
  const costGiven = !fixedCost && cost.trim() !== "";
  const costValid = !costGiven || (Number.isInteger(value) && value >= 0);

  // Only what was changed is sent, so saving a confirmation number doesn't also rewrite the cost.
  const changes: BookingItemUpdateData = {
    ...(costGiven && (value !== item.costPrice || (value === 0 && !item.noSupplierCost)) ? { costPrice: value } : {}),
    ...(canSeeSupplier && (supplier?.id ?? null) !== (item.supplier?.id ?? null) ? { supplierId: supplier?.id ?? null } : {}),
    ...(canSeeSupplier && confirmation.trim() !== (item.confirmationNo ?? "") ? { confirmationNo: confirmation.trim() || null } : {}),
  };
  const changed = Object.keys(changes).length > 0;

  const save = async () => {
    if (!costValid || !changed) return;
    if (await withToast(update.mutateAsync({ id: bookingId, itemId: item.id, input: changes }), "Saved")) onClose();
  };

  return (
    <Dialog open onClose={onClose} title="Supplier and cost" description={item.description}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {!fixedCost && <TextField label="Cost per unit (₹)" hint="Enter 0 if nothing is owed to a supplier" type="number" min={0} step={1} data-autofocus value={cost} onChange={(e) => setCost(e.target.value)} />}
        <p className="text-sm text-ink-500">
          {item.quantity} × sold at {formatINR(item.sellPrice)}
          {costGiven && costValid && ` · total cost ${formatINR(value * item.quantity)} · difference ${formatINR((item.sellPrice - value) * item.quantity)}`}
          {fixedCost && item.costPrice != null && ` · cost ${formatINR(item.costPrice * item.quantity)}, from the inventory record`}
        </p>
        {canSeeSupplier && (
          <>
            <SupplierPicker hint="Who this was bought from" value={supplier} onChange={setSupplier} />
            <TextField label="Confirmation number" hint="The supplier's booking or ticket number" maxLength={80} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!costValid || !changed} loading={update.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
