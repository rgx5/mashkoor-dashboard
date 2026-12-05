import type { UnmatchedSupplierName } from "@mashkoor/shared";
import { useState } from "react";
import { errorMessage, withToast } from "@/core/api/errors";
import { formatDate, formatINR } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { Card } from "@/core/ui/layout";
import { useLinkSupplierName, useUnmatchedNames } from "../api";
import { SupplierPicker, type ChosenSupplier } from "../SupplierPicker";
import { SupplierDialog } from "./SupplierDialog";

/** Names typed on past supplier payments, waiting to be tied to a supplier record. */
export function UnmatchedNames() {
  const { data, error } = useUnmatchedNames(true);
  const link = useLinkSupplierName();
  const [choosing, setChoosing] = useState<UnmatchedSupplierName | null>(null);
  const [adding, setAdding] = useState<UnmatchedSupplierName | null>(null);
  const [chosen, setChosen] = useState<ChosenSupplier | null>(null);

  const linkTo = (name: string, supplier: ChosenSupplier) => withToast(link.mutateAsync({ name, supplierId: supplier.id }), `Linked "${name}" to ${supplier.name}`);

  if (error) return <p className="mb-5 text-sm text-red-600">{errorMessage(error)}</p>;
  if (!data || data.length === 0) return null;

  return (
    <Card className="mb-5 p-5">
      <h2 className="text-base font-semibold">Payments not yet linked to a supplier</h2>
      <p className="mt-0.5 text-sm text-ink-500">
        {data.length} name{data.length === 1 ? "" : "s"} typed on supplier payments. Linking changes no amounts and can be undone.
      </p>
      <ul className="mt-3 max-h-80 divide-y divide-line overflow-y-auto border-t border-line">
        {data.map((row) => (
          <li key={row.name} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
            <span>
              <span className="font-semibold text-ink-900">{row.name}</span>
              <span className="block text-xs text-ink-500">
                {row.entries} entr{row.entries === 1 ? "y" : "ies"} · {formatINR(row.paid)} · last on {formatDate(row.lastDate)}
              </span>
            </span>
            <span className="flex flex-wrap gap-2">
              {row.suggestion && (
                <Button size="sm" onClick={() => void linkTo(row.name, row.suggestion!)}>
                  Link to {row.suggestion.name}
                </Button>
              )}
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Choose a supplier for ${row.name}`}
                onClick={() => {
                  setChosen(null);
                  setChoosing(row);
                }}
              >
                Choose
              </Button>
              {!row.suggestion && (
                <Button size="sm" variant="secondary" aria-label={`Add ${row.name} as a supplier`} onClick={() => setAdding(row)}>
                  Add as supplier
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>

      {choosing && (
        <Dialog open onClose={() => setChoosing(null)} title={`Link "${choosing.name}"`}>
          <div className="space-y-4">
            <SupplierPicker value={chosen} onChange={setChosen} />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setChoosing(null)}>
                Cancel
              </Button>
              <Button
                disabled={!chosen}
                loading={link.isPending}
                onClick={async () => {
                  if (chosen && (await linkTo(choosing.name, chosen))) setChoosing(null);
                }}
              >
                Link payments
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {/* Adding a supplier from a name links its payments straight away. */}
      {adding && <SupplierDialog name={adding.name} onClose={() => setAdding(null)} onCreated={(created) => void linkTo(adding.name, created)} />}
    </Card>
  );
}
