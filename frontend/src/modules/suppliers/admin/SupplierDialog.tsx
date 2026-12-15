import { zodResolver } from "@hookform/resolvers/zod";
import { SUPPLIER_TYPE_LABELS, SUPPLIER_TYPES, supplierInputSchema, type SupplierRow } from "@mashkoor/shared";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { applyApiErrors, errorMessage, withToast } from "@/core/api/errors";
import { formatINR } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { FormError, SelectField, TextareaField, TextField } from "@/core/ui/form";
import { useArchiveSupplier, useCreateSupplier, useSupplier, useUnlinkSupplierName, useUpdateSupplier } from "../api";
import { confirmAction } from "@/core/ui/ask";

type FormIn = z.input<typeof supplierInputSchema>;
type FormOut = z.output<typeof supplierInputSchema>;

/** What the supplier has been used for, and the typed names linked to it. */
function Usage({ id }: { id: string }) {
  const { data, error } = useSupplier(id);
  const unlink = useUnlinkSupplierName();
  const ability = useAbility("admin");
  if (error) return <p className="text-sm text-red-600">{errorMessage(error)}</p>;
  if (!data) return null;
  return (
    <div className="rounded-lg bg-surface px-3 py-2.5 text-sm text-ink-700">
      <p>
        On {data.bookingItems} booking item{data.bookingItems === 1 ? "" : "s"}
        {data.accounts && ` · paid ${formatINR(data.accounts.paid)} across ${data.accounts.entries} accounts entr${data.accounts.entries === 1 ? "y" : "ies"}`}
      </p>
      {data.linkedNames.length > 0 && (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">
          {data.linkedNames.map((name) => (
            <li key={name} className="flex items-center gap-1.5 rounded-full border border-line bg-white px-2.5 py-0.5 text-xs">
              {name}
              {ability.can("update", "Supplier") && (
                <button
                  type="button"
                  className="font-semibold text-ink-500 hover:text-red-600"
                  aria-label={`Unlink payments typed as ${name}`}
                  onClick={async () => (await confirmAction(`Unlink the payments typed as "${name}" from this supplier? No amounts change.`)) && void withToast(unlink.mutateAsync({ supplierId: id, name }), "Unlinked")}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SupplierDialog({ supplier, name, onClose, onCreated }: { supplier?: SupplierRow; name?: string; onClose: () => void; onCreated?: (created: SupplierRow) => void }) {
  const ability = useAbility("admin");
  const create = useCreateSupplier();
  const update = useUpdateSupplier();
  const archive = useArchiveSupplier();
  const [formError, setFormError] = useState<string | null>(null);
  const canSave = ability.can(supplier ? "update" : "create", "Supplier");
  const { register, handleSubmit, setError, formState } = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(supplierInputSchema),
    defaultValues: supplier
      ? { name: supplier.name, type: supplier.type, contactName: supplier.contactName, phone: supplier.phone, email: supplier.email, city: supplier.city, gstin: supplier.gstin, pan: supplier.pan, paymentTermsDays: supplier.paymentTermsDays ?? "", notes: supplier.notes }
      : { name: name ?? "", type: "OTHER" },
  });

  const onSubmit = handleSubmit(async (values) => {
    setFormError(null);
    try {
      if (supplier) await update.mutateAsync({ id: supplier.id, input: values });
      else {
        // Save first: written as `onCreated?.(await …)`, the save is skipped when there is no callback.
        const created = await create.mutateAsync(values);
        onCreated?.(created);
      }
      toast.success(supplier ? "Supplier saved" : "Supplier added");
      onClose();
    } catch (error) {
      setFormError(applyApiErrors(error, setError));
    }
  });

  const toggleArchive = async () => {
    if (!supplier) return;
    const archiving = !supplier.archivedAt;
    if (archiving && !(await confirmAction(`Archive ${supplier.name}? Past bookings and entries keep it; it can't be chosen for new ones.`, { confirmLabel: "Archive" }))) return;
    if (await withToast(archive.mutateAsync({ id: supplier.id, archived: archiving }), archiving ? "Supplier archived" : "Supplier restored")) onClose();
  };

  return (
    <Dialog open onClose={onClose} size="lg" title={supplier ? `${supplier.name} · ${supplier.refNo}` : "Add supplier"}>
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <FormError message={formError} />
        {supplier && <Usage id={supplier.id} />}
        <fieldset disabled={!canSave} className="grid gap-4 sm:grid-cols-2">
          <TextField label="Name" required data-autofocus error={formState.errors.name?.message} {...register("name")} />
          <SelectField label="Type" {...register("type")}>
            {SUPPLIER_TYPES.map((t) => (
              <option key={t} value={t}>
                {SUPPLIER_TYPE_LABELS[t]}
              </option>
            ))}
          </SelectField>
          <TextField label="Contact person" error={formState.errors.contactName?.message} {...register("contactName")} />
          <TextField label="Phone" error={formState.errors.phone?.message} {...register("phone")} />
          <TextField label="Email" type="email" error={formState.errors.email?.message} {...register("email")} />
          <TextField label="City" error={formState.errors.city?.message} {...register("city")} />
          <TextField label="GSTIN" error={formState.errors.gstin?.message} {...register("gstin")} />
          <TextField label="PAN" error={formState.errors.pan?.message} {...register("pan")} />
          <TextField label="Days to pay" type="number" min={0} max={365} hint="Days they give to pay a bill" error={formState.errors.paymentTermsDays?.message} {...register("paymentTermsDays")} />
        </fieldset>
        <TextareaField label="Notes" rows={2} disabled={!canSave} error={formState.errors.notes?.message} {...register("notes")} />
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <span>
            {supplier && ability.can("delete", "Supplier") && (
              <Button variant={supplier.archivedAt ? "secondary" : "danger"} size="sm" loading={archive.isPending} onClick={() => void toggleArchive()}>
                {supplier.archivedAt ? "Restore" : "Archive"}
              </Button>
            )}
          </span>
          <span className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {canSave ? "Cancel" : "Close"}
            </Button>
            {canSave && (
              <Button type="submit" loading={formState.isSubmitting}>
                {supplier ? "Save" : "Add supplier"}
              </Button>
            )}
          </span>
        </div>
      </form>
    </Dialog>
  );
}
