import { REPORT_MAX_PAGE_SIZE, type ReportName, type ReportResult } from "@mashkoor/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "@/core/api/client";
import { fetchAllPages } from "@/core/api/pages";

/** Rows shown per page on screen. */
export const REPORT_PAGE_SIZE = 100;

const getReport = (name: ReportName, from: string | undefined, to: string | undefined, page: number, pageSize: number) => api("admin").get<ReportResult>(`/reports/${name}`, { from, to, page, pageSize });

export const useReport = (name: ReportName, from?: string, to?: string, page = 1) =>
  useQuery({
    queryKey: ["admin", "reports", name, from, to, page],
    queryFn: () => getReport(name, from, to, page, REPORT_PAGE_SIZE),
    // The old page stays up while the next one loads, but never another report's: its columns differ.
    placeholderData: (previous: ReportResult | undefined) => (previous?.name === name ? keepPreviousData(previous) : undefined),
  });

/** The report with every one of its rows, for the download. */
export async function fetchWholeReport(name: ReportName, from: string, to: string): Promise<ReportResult> {
  let first: ReportResult | undefined;
  const rows = await fetchAllPages(async (page) => {
    const result = await getReport(name, from, to, page, REPORT_MAX_PAGE_SIZE);
    first ??= result;
    return { rows: result.rows, total: result.meta.total };
  });
  return { ...first!, rows };
}
