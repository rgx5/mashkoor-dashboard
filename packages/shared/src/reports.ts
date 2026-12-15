import { z } from "zod";

export const REPORT_NAMES = ["sales", "ageing", "daybook", "lead-sources", "staff-performance", "leads-funnel", "partner-activity", "upcoming-travel", "overdue-invoices"] as const;
export type ReportName = (typeof REPORT_NAMES)[number];

export const REPORT_INFO: Record<ReportName, { title: string; description: string }> = {
  sales: { title: "Sales register", description: "Every booking sold in the period, with what's been collected and what's still due." },
  ageing: { title: "Receivables ageing", description: "Money still owed by customers, grouped by how long the booking has been open." },
  daybook: { title: "Daybook", description: "All payments and refunds recorded in the period, by day and method." },
  "lead-sources": { title: "Lead sources", description: "Where enquiries come from and how many turn into bookings." },
  "staff-performance": { title: "Staff performance", description: "Leads, wins, bookings and sales value per team member." },
  "leads-funnel": { title: "Leads funnel", description: "How far leads created in the period got, stage by stage." },
  "partner-activity": { title: "Partner activity", description: "Leads, bookings and wallet position per B2B agency." },
  "upcoming-travel": { title: "Upcoming travel", description: "Who's travelling in the next 30 days, and what they still owe." },
  "overdue-invoices": { title: "Overdue invoices", description: "Invoices past their due date with money still owing, grouped by how many days late." },
};

/** The most rows one request returns. A CSV export asks for the pages one after another. */
export const REPORT_MAX_PAGE_SIZE = 5000;

export const reportQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(REPORT_MAX_PAGE_SIZE).default(100),
});
export type ReportQuery = z.output<typeof reportQuerySchema>;

export type ReportValueKind = "text" | "number" | "money" | "date" | "percent";

export interface ReportResult {
  name: ReportName;
  title: string;
  /** `YYYY-MM-DD`. For point-in-time reports (ageing) both are today. */
  period: { from: string; to: string };
  /** Over the whole report, not only the rows returned. */
  summary: { label: string; value: number | string; kind: ReportValueKind }[];
  columns: { key: string; label: string; kind: ReportValueKind }[];
  /** One page of rows. */
  rows: Record<string, string | number | null>[];
  meta: { page: number; pageSize: number; total: number };
  /** The series the report's chart draws, over the whole report: a day (`YYYY-MM-DD`) or a bucket, and its amount. */
  chart?: { key: string; value: number }[];
}
