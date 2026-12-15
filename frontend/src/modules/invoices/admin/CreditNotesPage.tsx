import { CREDIT_NOTE_STATUSES, type CreditNoteRow } from "@mashkoor/shared";
import { FileMinus } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { errorMessage } from "@/core/api/errors";
import { formatDate, formatINR } from "@/core/format";
import { DataTable, type Column } from "@/core/ui/DataTable";
import { inputClass } from "@/core/ui/form";
import { Badge, PageHeader } from "@/core/ui/layout";
import { useCreditNotes } from "../creditApi";

export const creditNoteTone = (status: CreditNoteRow["status"]) => (status === "CANCELLED" ? "red" : "plum");

/** Every credit note issued, newest first. They are issued from the invoice they credit. */
export function CreditNotesPage() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") ?? 1);
  const q = params.get("q") ?? "";
  const status = (params.get("status") ?? "") as CreditNoteRow["status"] | "";
  const { data, isLoading, error } = useCreditNotes({ page, q: q || undefined, status: status || undefined });

  const set = (key: string, value: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value);
      else next.delete(key);
      next.delete("page");
      return next;
    });

  const columns: Column<CreditNoteRow>[] = [
    {
      key: "credit-note",
      header: "Credit note",
      cell: (n) => (
        <Link to={`/admin/credit-notes/${n.id}`} className="font-semibold text-plum-700 hover:underline">
          {n.refNo}
        </Link>
      ),
    },
    {
      key: "invoice",
      header: "Against",
      cell: (n) => (
        <Link to={`/admin/invoices/${n.invoice.id}`} className="hover:underline">
          {n.invoice.refNo}
        </Link>
      ),
    },
    { key: "customer", header: "Customer", cell: (n) => <span className="font-medium">{n.customer.fullName}</span> },
    { key: "date", header: "Date", className: "hidden md:table-cell", cell: (n) => formatDate(n.issueDate) },
    { key: "reason", header: "Reason", className: "hidden lg:table-cell", cell: (n) => <span className="line-clamp-1 text-ink-700">{n.reason}</span> },
    { key: "total", header: "Credited", className: "text-right", cell: (n) => formatINR(n.total) },
    { key: "status", header: "Status", cell: (n) => <Badge tone={creditNoteTone(n.status)}>{n.status === "CANCELLED" ? "Cancelled" : "Issued"}</Badge> },
  ];

  return (
    <>
      <PageHeader title="Credit notes" description="Part or all of an invoice taken back, with the GST reversed. Issue one from the invoice it is for.">
        <input type="search" defaultValue={q} onChange={(e) => set("q", e.target.value)} placeholder="Credit note, invoice or customer" className={inputClass} />
        <select aria-label="Status" value={status} onChange={(e) => set("status", e.target.value)} className={inputClass}>
          <option value="">All statuses</option>
          {CREDIT_NOTE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === "CANCELLED" ? "Cancelled" : "Issued"}
            </option>
          ))}
        </select>
      </PageHeader>
      <DataTable
        columns={columns}
        rows={data?.data}
        rowKey={(n) => n.id}
        loading={isLoading}
        error={error ? errorMessage(error) : null}
        empty={{ icon: FileMinus, title: "No credit notes yet", description: "Open an invoice and choose Issue credit note when part or all of it has to be taken back." }}
        page={page}
        pageSize={data?.meta.pageSize ?? 25}
        total={data?.meta.total ?? 0}
        onPageChange={(p) => setParams((prev) => new URLSearchParams({ ...Object.fromEntries(prev), page: String(p) }))}
      />
    </>
  );
}
