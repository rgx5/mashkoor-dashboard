import { SUPPLIER_TYPE_LABELS } from "@mashkoor/shared";
import { Search } from "lucide-react";
import { useState } from "react";
import { Field, inputClass } from "@/core/ui/form";
import { useSuppliers } from "./api";

export interface ChosenSupplier {
  id: string;
  name: string;
}

/** Search the suppliers in use and choose one. Archived suppliers aren't offered. */
export function SupplierPicker({ label = "Supplier", hint, value, onChange }: { label?: string; hint?: string; value: ChosenSupplier | null; onChange: (supplier: ChosenSupplier | null) => void }) {
  const [query, setQuery] = useState("");
  const searching = !value && query.trim().length >= 2;
  const { data } = useSuppliers({ q: query.trim(), pageSize: 8 }, searching);

  return (
    <Field label={label} hint={hint}>
      {value ? (
        <div className="flex items-center justify-between gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <strong className="truncate">{value.name}</strong>
          <button type="button" className="shrink-0 text-xs font-semibold underline" onClick={() => onChange(null)}>
            Change
          </button>
        </div>
      ) : (
        <div className="relative">
          <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-ink-300" aria-hidden />
          <input className={`${inputClass} pl-9`} aria-label={`Search ${label.toLowerCase()}`} placeholder="Type two letters of the name" value={query} onChange={(e) => setQuery(e.target.value)} />
          {searching && data && (
            <div className="mt-1 max-h-44 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-white shadow-md">
              {data.data.length === 0 && <p className="px-3 py-2 text-sm text-ink-500">No supplier matches. Add it under Suppliers.</p>}
              {data.data.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="block w-full px-3 py-2 text-left text-sm hover:bg-plum-50"
                  onClick={() => {
                    onChange({ id: s.id, name: s.name });
                    setQuery("");
                  }}
                >
                  <strong>{s.name}</strong>{" "}
                  <span className="text-ink-500">
                    · {SUPPLIER_TYPE_LABELS[s.type]}
                    {s.city ? `, ${s.city}` : ""}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Field>
  );
}
