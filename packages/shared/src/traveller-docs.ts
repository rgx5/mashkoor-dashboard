import { z } from "zod";

/**
 * Traveller documents: a file belongs to a person and is reused across trips. A booking has a checklist of what is needed
 * from each traveller; an item is filled by a document already on file or a new upload.
 */
export const TRAVELLER_DOCUMENT_KINDS = ["PASSPORT", "PHOTO", "PAN", "VACCINATION", "RELATIONSHIP_PROOF", "VISA", "OTHER"] as const;
export type TravellerDocumentKind = (typeof TRAVELLER_DOCUMENT_KINDS)[number];

export const TRAVELLER_DOCUMENT_KIND_LABELS: Record<TravellerDocumentKind, string> = {
  PASSPORT: "Passport",
  PHOTO: "Photograph",
  PAN: "PAN card",
  VACCINATION: "Vaccination certificate",
  RELATIONSHIP_PROOF: "Relationship proof",
  VISA: "Visa",
  OTHER: "Other document",
};

/** Kinds that stay useful for the next trip. A visa or a one-off paper is asked for again each time. */
export const REUSABLE_DOCUMENT_KINDS: readonly TravellerDocumentKind[] = ["PASSPORT", "PHOTO", "PAN", "VACCINATION", "RELATIONSHIP_PROOF"];

export const MAX_TRAVELLER_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const TRAVELLER_DOCUMENT_ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";

/** A passport must run this long past the departure date. */
export const PASSPORT_VALIDITY_MONTHS = 6;

export type ChecklistItemStatus = "REQUESTED" | "UPLOADED" | "APPROVED" | "REJECTED" | "EXPIRED";
export const CHECKLIST_STATUS_LABELS: Record<ChecklistItemStatus, string> = {
  REQUESTED: "Missing",
  UPLOADED: "To review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  EXPIRED: "Expires too soon",
};

const optionalDate = z
  .string()
  .optional()
  .nullable()
  .transform((v) => v || null)
  .pipe(z.iso.date("Enter a valid date").nullable());

export const documentTemplateItemSchema = z.object({
  kind: z.enum(TRAVELLER_DOCUMENT_KINDS),
  label: z.string().trim().min(2, "Name the document").max(80),
  required: z.boolean().default(true),
});
export type DocumentTemplateItem = z.output<typeof documentTemplateItemSchema>;

export const documentTemplateSchema = z.object({
  name: z.string().trim().min(2, "Name the list").max(60),
  items: z.array(documentTemplateItemSchema).min(1, "Add at least one document").max(20),
});
export type DocumentTemplate = z.output<typeof documentTemplateSchema>;

export const documentTemplatesSchema = z.object({
  templates: z
    .array(documentTemplateSchema)
    .max(20)
    .refine((list) => new Set(list.map((t) => t.name.toLowerCase())).size === list.length, "Two lists have the same name"),
});

export const DEFAULT_DOCUMENT_TEMPLATES: DocumentTemplate[] = [
  {
    name: "Umrah",
    items: [
      { kind: "PASSPORT", label: "Passport", required: true },
      { kind: "PHOTO", label: "Photograph (white background)", required: true },
      { kind: "VACCINATION", label: "Meningitis vaccination certificate", required: true },
      { kind: "RELATIONSHIP_PROOF", label: "Mahram relationship proof", required: false },
    ],
  },
  {
    name: "Dubai visa",
    items: [
      { kind: "PASSPORT", label: "Passport", required: true },
      { kind: "PHOTO", label: "Photograph", required: true },
    ],
  },
  {
    name: "Schengen visa",
    items: [
      { kind: "PASSPORT", label: "Passport", required: true },
      { kind: "PHOTO", label: "Photograph", required: true },
      { kind: "OTHER", label: "Bank statement (3 months)", required: true },
      { kind: "OTHER", label: "Cover letter", required: true },
    ],
  },
];

export const checklistRequestSchema = z.object({
  items: z.array(documentTemplateItemSchema).min(1, "Choose at least one document").max(20),
  travelerIds: z.array(z.uuid()).min(1, "Choose at least one traveller").max(60),
  templateName: z.string().trim().max(60).optional().nullable(),
  dueDate: optionalDate,
});
export type ChecklistRequestInput = z.input<typeof checklistRequestSchema>;
export type ChecklistRequestData = z.output<typeof checklistRequestSchema>;

export const travellerDocumentUploadSchema = z
  .object({
    travelerId: z.uuid(),
    /** The checklist line this fills, when uploading from a booking. */
    itemId: z.uuid().optional(),
    kind: z.enum(TRAVELLER_DOCUMENT_KINDS),
    label: z.string().trim().min(1).max(80),
    fileName: z.string().trim().min(1).max(200),
    expiresOn: optionalDate,
  });
export type TravellerDocumentUpload = z.output<typeof travellerDocumentUploadSchema>;

export const documentReviewSchema = z
  .object({ decision: z.enum(["APPROVED", "REJECTED"]), reason: z.string().trim().max(300).optional().nullable() })
  .refine((v) => v.decision === "APPROVED" || (v.reason?.length ?? 0) >= 3, { path: ["reason"], message: "Say what is wrong, so the customer can fix it" });
export type DocumentReviewInput = z.output<typeof documentReviewSchema>;

export interface TravellerDocumentRow {
  id: string;
  travelerId: string;
  travellerName: string;
  kind: TravellerDocumentKind;
  label: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  expiresOn: string | null;
  status: "UPLOADED" | "APPROVED" | "REJECTED";
  rejectReason: string | null;
  uploadedBy: string | null;
  createdAt: string;
}

export interface ChecklistItemRow {
  id: string;
  kind: TravellerDocumentKind;
  label: string;
  required: boolean;
  status: ChecklistItemStatus;
  document: TravellerDocumentRow | null;
}

export interface BookingDocumentChecklist {
  dueDate: string | null;
  templateName: string | null;
  travellers: { id: string; name: string; items: ChecklistItemRow[] }[];
  /** Required items only. */
  summary: { total: number; approved: number; toReview: number; missing: number };
}

// ─── The customer's upload link ──────────────────────────────────────────────

export const UPLOAD_LINK_VALID_DAYS = [3, 7, 14, 30] as const;
/** How the person opening the link proves it is them: a code emailed to the address on file, or a PIN staff pass on separately. */
export const UPLOAD_VERIFY_MODES = ["EMAIL", "PIN"] as const;
export type UploadVerifyMode = (typeof UPLOAD_VERIFY_MODES)[number];

export const uploadLinkCreateSchema = z.object({
  validForDays: z.coerce
    .number()
    .int()
    .refine((v) => (UPLOAD_LINK_VALID_DAYS as readonly number[]).includes(v), "Choose 3, 7, 14 or 30 days")
    .default(7),
  verifyMode: z.enum(UPLOAD_VERIFY_MODES).default("EMAIL"),
});
export type UploadLinkCreateInput = z.input<typeof uploadLinkCreateSchema>;
export type UploadLinkCreateData = z.output<typeof uploadLinkCreateSchema>;

export interface UploadLinkInfo {
  exists: boolean;
  url: string | null;
  verifyMode: UploadVerifyMode | null;
  expiresAt: string | null;
  revoked: boolean;
  expired: boolean;
  lastUsedAt: string | null;
  /** Shown once, when the link is made. */
  pin?: string;
  customerEmail: string | null;
}

export const uploadCodeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6 digits") });

/** What a person sees on the link before proving who they are: nothing about the trip. */
export interface PublicUploadLink {
  available: boolean;
  reason?: "expired" | "revoked";
  verifyMode: UploadVerifyMode;
  maskedEmail: string | null;
  companyName: string;
}

export interface PublicUploadChecklist {
  companyName: string;
  dueDate: string | null;
  travellers: { id: string; name: string; items: { id: string; label: string; required: boolean; status: ChecklistItemStatus; rejectReason: string | null; canUpload: boolean }[] }[];
}
