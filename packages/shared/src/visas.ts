import { z } from "zod";
import { optionalText } from "./crm";
import { listQuerySchema } from "./pagination";
import { patchOf } from "./patch";

const uuid = z.uuid();

// ─── Enums & labels ─────────────────────────────────────────────────────────

export const VISA_STATUSES = ["NOT_STARTED", "DOCS_PENDING", "SUBMITTED", "APPROVED", "REJECTED", "EXPIRED"] as const;
export type VisaStatus = (typeof VISA_STATUSES)[number];

export const VISA_STATUS_LABELS: Record<VisaStatus, string> = {
  NOT_STARTED: "Not started",
  DOCS_PENDING: "Documents pending",
  SUBMITTED: "Submitted",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  EXPIRED: "Expired",
};

/** Statuses where the case still needs attention, for the "open" tab. */
export const OPEN_VISA_STATUSES = ["NOT_STARTED", "DOCS_PENDING", "SUBMITTED"] as const satisfies readonly VisaStatus[];

/** A fresh case starts with the usual tourist-visa paperwork; staff add or remove rows as needed. */
export const DEFAULT_VISA_CHECKLIST = ["Passport (6 months validity)", "Passport photo", "Visa application form", "Flight itinerary", "Hotel booking", "Bank statement"];

// ─── Requests ───────────────────────────────────────────────────────────────

export const visaChecklistItemSchema = z.object({
  label: z.string().trim().min(1).max(200),
  received: z.boolean().default(false),
});
export type VisaChecklistItem = z.output<typeof visaChecklistItemSchema>;

export const visaCaseInputSchema = z.object({
  bookingId: uuid,
  travelerId: uuid,
  country: z.string().trim().min(2, "Enter the destination country").max(80),
  visaType: optionalText(80),
  assignedToId: uuid.nullable().optional(),
  checklist: z.array(visaChecklistItemSchema).max(40).default(() => DEFAULT_VISA_CHECKLIST.map((label) => ({ label, received: false }))),
  notes: optionalText(2000),
});
export type VisaCaseInput = z.input<typeof visaCaseInputSchema>;
export type VisaCaseData = z.output<typeof visaCaseInputSchema>;

export const visaCaseUpdateSchema = patchOf(
  z.object({
    country: z.string().trim().min(2).max(80),
    visaType: optionalText(80),
    status: z.enum(VISA_STATUSES),
    checklist: z.array(visaChecklistItemSchema).max(40),
    referenceNumber: optionalText(80),
    submittedAt: z.iso.datetime({ offset: true }).nullable(),
    decisionAt: z.iso.datetime({ offset: true }).nullable(),
    expiryDate: z.iso.date().nullable(),
    rejectionReason: optionalText(500),
    notes: optionalText(2000),
    assignedToId: uuid.nullable(),
  }),
);
export type VisaCaseUpdateData = z.output<typeof visaCaseUpdateSchema>;

export const visaCaseListQuerySchema = listQuerySchema.extend({
  status: z.enum([...VISA_STATUSES, "open", "all"]).default("open"),
  assignee: z.string().max(40).default("all"),
  bookingId: uuid.optional(),
});
export type VisaCaseListQuery = z.output<typeof visaCaseListQuerySchema>;

// ─── Response shapes ────────────────────────────────────────────────────────

export interface VisaCase {
  id: string;
  booking: { id: string; refNo: string };
  customer: { id: string; refNo: string; fullName: string };
  traveler: { id: string; firstName: string; lastName: string | null };
  country: string;
  visaType: string | null;
  status: VisaStatus;
  checklist: VisaChecklistItem[];
  referenceNumber: string | null;
  submittedAt: string | null;
  decisionAt: string | null;
  expiryDate: string | null;
  rejectionReason: string | null;
  notes: string | null;
  assignedTo: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
}

/** What a customer or B2B partner sees on their own booking — no internal notes or who's assigned. */
export interface VisaCasePublic {
  id: string;
  traveler: { id: string; firstName: string; lastName: string | null };
  country: string;
  visaType: string | null;
  status: VisaStatus;
  checklist: VisaChecklistItem[];
  referenceNumber: string | null;
  submittedAt: string | null;
  decisionAt: string | null;
  expiryDate: string | null;
  rejectionReason: string | null;
}
