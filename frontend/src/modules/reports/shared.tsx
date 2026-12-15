import { addDaysYmd, CSV_BOM, csvRow, istYmd, monthStartYmd } from "@mashkoor/shared";
import type { ReportResult, ReportValueKind } from "@mashkoor/shared";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { saveFile } from "@/core/api/client";
import { withToast } from "@/core/api/errors";
import { formatDate, formatINR } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { cn } from "@/core/ui/cn";
import { DateInput } from "@/core/ui/form";
import { Card, PageHeader } from "@/core/ui/layout";
import { Spinner } from "@/core/ui/Spinner";
import { fetchWholeReport } from "./api";

export const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: "Today", range: () => [istYmd(), istYmd()] },
  { label: "This month", range: () => [monthStartYmd(), istYmd()] },
  { label: "Last 30 days", range: () => [addDaysYmd(istYmd(), -29), istYmd()] },
  { label: "This year", range: () => [`${istYmd().slice(0, 4)}-01-01`, istYmd()] },
];

export function formatValue(value: string | number | null, kind: ReportValueKind): string {
  if (value === null || value === "") return "—";
  switch (kind) {
    case "money":
      return formatINR(Number(value));
    case "date":
      return formatDate(String(value));
    case "percent":
      return `${value}%`;
    case "number":
      return Number(value).toLocaleString("en-IN");
    default:
      return String(value);
  }
}

/** The CSV is built here from the same API as the screen (and so the same access checks), with every row of the report. */
async function downloadCsv(shown: ReportResult) {
  const report = await fetchWholeReport(shown.name, shown.period.from, shown.period.to);
  const lines = [csvRow(report.columns.map((c) => c.label)), ...report.rows.map((row) => csvRow(report.columns.map((c) => row[c.key] ?? null)))];
  saveFile(new Blob([CSV_BOM + lines.join("\n")], { type: "text/csv;charset=utf-8" }), `${report.name}-${report.period.from}-to-${report.period.to}.csv`);
}

/** Which page of the report is open, kept in the address so it survives a refresh. Changing the dates starts at page one. */
export function useReportPageNumber() {
  const [params] = useSearchParams();
  return Math.max(1, Math.floor(Number(params.get("page")) || 1));
}

/** Header + date range + summary tiles shared by every report page; the body (chart, table) is the report-specific part. */
export function ReportShell({
  title,
  description,
  pointInTime,
  from,
  to,
  onRangeChange,
  data,
  isLoading,
  error,
  children,
}: {
  title: string;
  description: string;
  pointInTime: boolean;
  from?: string;
  to?: string;
  onRangeChange: (from: string, to: string) => void;
  data?: ReportResult;
  isLoading: boolean;
  error: string | null;
  children: ReactNode;
}) {
  const [exporting, setExporting] = useState(false);
  const exportCsv = async (report: ReportResult) => {
    setExporting(true);
    await withToast(downloadCsv(report), "Report downloaded");
    setExporting(false);
  };

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={
          data && (
            <Button variant="secondary" loading={exporting} onClick={() => void exportCsv(data)} disabled={data.meta.total === 0}>
              <Download className="h-4 w-4" aria-hidden /> Export CSV
            </Button>
          )
        }
      />

      {!pointInTime && (
        <div className="mb-5 flex flex-wrap items-end gap-3">
          <label className="text-xs font-semibold text-ink-500">
            From
            <DateInput value={data?.period.from ?? from ?? ""} max={data?.period.to} onChange={(e) => onRangeChange(e.target.value, data?.period.to ?? e.target.value)} className="mt-1 w-40" />
          </label>
          <label className="text-xs font-semibold text-ink-500">
            To
            <DateInput value={data?.period.to ?? to ?? ""} min={data?.period.from} onChange={(e) => onRangeChange(data?.period.from ?? e.target.value, e.target.value)} className="mt-1 w-40" />
          </label>
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p.label} type="button" onClick={() => onRangeChange(...p.range())} className="rounded-full border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink-700 hover:border-plum-300 hover:text-plum-700">
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {isLoading && (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      )}
      {error && <p className="py-10 text-center text-sm text-red-600">{error}</p>}

      {data && (
        <>
          <ReportSummaryTiles data={data} />
          {children}
        </>
      )}
    </>
  );
}

export function ReportSummaryTiles({ data }: { data: ReportResult }) {
  return (
    <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {data.summary.map((s) => (
        <Card key={s.label} className="p-4">
          <p className="text-xs font-semibold text-ink-500 capitalize">{s.label}</p>
          <p className="mt-1 text-xl font-bold text-ink-900">{formatValue(s.value, s.kind)}</p>
        </Card>
      ))}
    </div>
  );
}

/** "101–200 of 4,210 bookings", with previous and next when there is more than one page. */
export function ReportPager({ data, noun = "row" }: { data: ReportResult; noun?: string }) {
  const [, setParams] = useSearchParams();
  const { page, pageSize, total } = data.meta;
  if (total === 0) return null;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const count = `${total.toLocaleString("en-IN")} ${noun}${total === 1 ? "" : "s"}`;
  const go = (next: number) =>
    setParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set("page", String(next));
      return params;
    });

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-xs text-ink-500">
      <span>{pages === 1 ? count : `${((page - 1) * pageSize + 1).toLocaleString("en-IN")}–${Math.min(page * pageSize, total).toLocaleString("en-IN")} of ${count}`}</span>
      {pages > 1 && (
        <span className="flex items-center gap-2">
          <Button variant="secondary" size="sm" aria-label="Previous page" disabled={page <= 1} onClick={() => go(page - 1)}>
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </Button>
          Page {page} of {pages}
          <Button variant="secondary" size="sm" aria-label="Next page" disabled={page >= pages} onClick={() => go(page + 1)}>
            <ChevronRight className="h-4 w-4" aria-hidden />
          </Button>
        </span>
      )}
    </div>
  );
}

/** The plain data table, for reports that still want the row-level detail below their chart. */
export function ReportTable({ data, emptyLabel = "Nothing to report for this period" }: { data: ReportResult; emptyLabel?: string }) {
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-surface/60 text-xs tracking-wide text-ink-500 uppercase">
            <tr>
              {data.columns.map((c) => (
                <th key={c.key} scope="col" className={cn("px-4 py-3 font-semibold whitespace-nowrap", (c.kind === "money" || c.kind === "number" || c.kind === "percent") && "text-right")}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.rows.map((row, i) => (
              <tr key={i} className="hover:bg-plum-50/40">
                {data.columns.map((c) => {
                  const value = row[c.key] ?? null;
                  return (
                    <td key={c.key} className={cn("px-4 py-2.5 whitespace-nowrap", (c.kind === "money" || c.kind === "number" || c.kind === "percent") && "text-right tabular-nums", c.kind === "money" && Number(value) < 0 && "text-red-600")}>
                      {formatValue(value, c.kind)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-ink-500">{emptyLabel}</p>}
      <ReportPager data={data} />
    </Card>
  );
}

/** `useSearchParams`-backed from/to, shared by every non-point-in-time report page. */
export function rangeFromParams(params: URLSearchParams) {
  return { from: params.get("from") ?? undefined, to: params.get("to") ?? undefined };
}

const dayLabelFmt = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });

/** The report's daily series, labelled for a trend chart. */
export function dayPoints(chart: ReportResult["chart"]): { date: string; value: number; label: string }[] {
  return (chart ?? []).map(({ key, value }) => {
    const label = dayLabelFmt.format(new Date(`${key}T00:00:00+05:30`));
    return { date: label, value, label };
  });
}
