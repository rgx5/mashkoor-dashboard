import { REPORT_INFO, REPORT_NAMES, type ReportName } from "@mashkoor/shared";
import { AlertTriangle } from "lucide-react";
import { useParams, useSearchParams } from "react-router";
import { errorMessage } from "@/core/api/errors";
import { EmptyState } from "@/core/ui/layout";
import { useReport } from "./api";
import { rangeFromParams, ReportShell, ReportTable, useReportPageNumber } from "./shared";

const isReport = (name: string | undefined): name is ReportName => (REPORT_NAMES as readonly string[]).includes(name ?? "");

/** The reports without a screen of their own: summary tiles and the table. */
export function ReportPage() {
  const { name } = useParams();
  if (!isReport(name)) return <EmptyState icon={AlertTriangle} title="Unknown report" />;
  return <Report name={name} />;
}

function Report({ name }: { name: ReportName }) {
  const [params, setParams] = useSearchParams();
  const pointInTime = name === "ageing" || name === "upcoming-travel" || name === "overdue-invoices";
  const { from, to } = rangeFromParams(params);
  const { data, isLoading, error } = useReport(name, from, to, useReportPageNumber());
  const info = REPORT_INFO[name];

  return (
    <ReportShell title={info.title} description={info.description} pointInTime={pointInTime} from={from} to={to} onRangeChange={(f, t) => setParams({ from: f, to: t })} data={data} isLoading={isLoading} error={error ? errorMessage(error, "Unable to run this report") : null}>
      {data && <ReportTable data={data} />}
    </ReportShell>
  );
}
