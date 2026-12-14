import { SUPPLIER_TYPE_LABELS, SUPPLIER_TYPES, type SupplierRow, type SupplierType } from "@mashkoor/shared";
import { Plus, Truck } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { errorMessage } from "@/core/api/errors";
import { useAbility } from "@/core/rbac/ability";
import { Button } from "@/core/ui/Button";
import { DataTable, type Column } from "@/core/ui/DataTable";
import { inputClass } from "@/core/ui/form";
import { Badge, PageHeader } from "@/core/ui/layout";
import { useSuppliers } from "../api";
import { SupplierDialog } from "./SupplierDialog";
import { UnmatchedNames } from "./UnmatchedNames";

export function SuppliersPage() {
  const [params, setParams] = useSearchParams();
  const ability = useAbility("admin");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<SupplierRow | null>(null);
  const page = Number(params.get("page") ?? 1);
  const q = params.get("q") ?? "";
  const type = (params.get("type") ?? "") as SupplierType | "";
  const archived = params.get("archived") === "true";
  const { data, isLoading, error } = useSuppliers({ page, q: q || undefined, type: type || undefined, archived });

  const set = (key: string, value: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      if (key !== "page") next.delete("page");
      return next;
    });

  const columns: Column<SupplierRow>[] = [
    {
      key: "name",
      header: "Supplier",
      cell: (s) => (
        <button type="button" className="text-left font-semibold text-plum-700 hover:underline" onClick={() => setOpen(s)}>
          {s.name}
          <span className="block text-xs font-normal text-ink-500">{s.refNo}</span>
        </button>
      ),
    },
    { key: "type", header: "Type", cell: (s) => <Badge tone="plum">{SUPPLIER_TYPE_LABELS[s.type]}</Badge> },
    {
      key: "contact",
      header: "Contact",
      cell: (s) => (
        <span className="text-ink-700">
          {s.contactName && <span className="block">{s.contactName}</span>}
          <span className="block text-xs text-ink-500">{[s.phone, s.email].filter(Boolean).join(" · ") || "—"}</span>
        </span>
      ),
    },
    { key: "city", header: "City", className: "hidden md:table-cell", cell: (s) => s.city ?? "—" },
    { key: "terms", header: "Days to pay", className: "hidden md:table-cell", cell: (s) => s.paymentTermsDays ?? "—" },
  ];

  return (
    <>
      <PageHeader
        title="Suppliers"
        description="Who your trips are bought from. Never shown to agencies or customers."
        actions={
          ability.can("create", "Supplier") && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" aria-hidden /> Add supplier
            </Button>
          )
        }
      >
        <input type="search" aria-label="Search suppliers" placeholder="Search name, number, city, phone…" defaultValue={q} onChange={(e) => set("q", e.target.value)} className={`${inputClass} w-72`} />
        <select aria-label="Type" value={type} onChange={(e) => set("type", e.target.value)} className={`${inputClass} w-auto`}>
          <option value="">All types</option>
          {SUPPLIER_TYPES.map((t) => (
            <option key={t} value={t}>
              {SUPPLIER_TYPE_LABELS[t]}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm text-ink-700">
          <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={archived} onChange={(e) => set("archived", e.target.checked ? "true" : "")} />
          Archived
        </label>
      </PageHeader>
      {/* Matching reads money from the accounts, so it needs both permissions, as the server does. */}
      {!archived && ability.can("update", "Supplier") && ability.can("read", "FinanceEntry") && <UnmatchedNames />}
      <DataTable
        columns={columns}
        rows={data?.data}
        rowKey={(s) => s.id}
        loading={isLoading}
        error={error ? errorMessage(error) : null}
        empty={{ icon: Truck, title: archived ? "No archived suppliers" : "No suppliers yet", description: archived ? "Suppliers you archive appear here." : "Add the hotels, airlines and agents you buy from." }}
        page={page}
        pageSize={data?.meta.pageSize ?? 25}
        total={data?.meta.total ?? 0}
        onPageChange={(p) => set("page", String(p))}
      />
      {creating && <SupplierDialog onClose={() => setCreating(false)} />}
      {open && <SupplierDialog supplier={open} onClose={() => setOpen(null)} />}
    </>
  );
}
