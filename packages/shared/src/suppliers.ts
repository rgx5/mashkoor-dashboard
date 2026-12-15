import { z } from "zod";
import { optionalEmailField as optionalEmail, optionalText } from "./crm";
import { isValidGstin } from "./gst";
import { listQuerySchema } from "./pagination";
import { patchOf } from "./patch";

/**
 * Suppliers: who trips are bought from. A supplier is archived, never deleted, so old bookings and accounts entries
 * keep saying who they were with. Agencies and customers never see them.
 */
export const SUPPLIER_TYPES = ["HOTEL", "AIRLINE", "DMC", "TRANSPORT", "VISA", "INSURANCE", "OTHER"] as const;
export type SupplierType = (typeof SUPPLIER_TYPES)[number];
export const SUPPLIER_TYPE_LABELS: Record<SupplierType, string> = {
  HOTEL: "Hotel",
  AIRLINE: "Airline or consolidator",
  DMC: "Destination company",
  TRANSPORT: "Transport",
  VISA: "Visa agent",
  INSURANCE: "Insurance",
  OTHER: "Other",
};

/** How two spellings of a name are compared: case and extra spaces don't make a different supplier. */
export const supplierNameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

const uuid = z.uuid();
const optionalCode = (pattern: RegExp, message: string) =>
  z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .nullable()
    .transform((v) => v || null)
    .pipe(z.string().regex(pattern, message).nullable());

const supplierBase = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Enter the supplier's name")
    .max(160)
    .transform((v) => v.replace(/\s+/g, " ")),
  type: z.enum(SUPPLIER_TYPES).default("OTHER"),
  contactName: optionalText(120),
  phone: z
    .string()
    .trim()
    .max(20)
    .optional()
    .nullable()
    .transform((v) => v || null),
  email: optionalEmail,
  city: optionalText(80),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .optional()
    .nullable()
    .transform((v) => v || null)
    .pipe(z.string().refine(isValidGstin, "Enter a valid GSTIN").nullable()),
  pan: optionalCode(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "Enter a valid PAN"),
  /** Days the supplier gives to pay a bill. Null: not agreed. */
  paymentTermsDays: z
    .union([z.literal(""), z.null(), z.coerce.number().int("Enter whole days").min(0).max(365)])
    .optional()
    .transform((v) => (v === "" || v === undefined ? null : v)),
  notes: optionalText(2000),
});

export const supplierInputSchema = supplierBase;
export type SupplierInput = z.input<typeof supplierInputSchema>;
export type SupplierData = z.output<typeof supplierInputSchema>;

export const supplierUpdateSchema = patchOf(supplierBase);
export type SupplierUpdateData = z.output<typeof supplierUpdateSchema>;

export const supplierListQuerySchema = listQuerySchema.extend({
  type: z.enum(SUPPLIER_TYPES).optional(),
  /** `true` lists the archived ones instead of those in use. */
  archived: z.enum(["true", "false"]).optional().transform((v) => v === "true"),
});
export type SupplierListQuery = z.output<typeof supplierListQuerySchema>;

/** Linking, or unlinking, every supplier payment typed with this name. */
export const supplierMatchSchema = z.object({ name: z.string().trim().min(1).max(160), supplierId: uuid });
export type SupplierMatchData = z.output<typeof supplierMatchSchema>;

export interface SupplierRow {
  id: string;
  refNo: string;
  name: string;
  type: SupplierType;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  gstin: string | null;
  pan: string | null;
  paymentTermsDays: number | null;
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
}

export interface SupplierDetail extends SupplierRow {
  /** Booking items bought from this supplier. */
  bookingItems: number;
  /** Money paid to the supplier, less refunds. Only for those who see the accounts; otherwise null. */
  accounts: { entries: number; paid: number } | null;
  /** Names on accounts entries that are linked to this supplier. Empty unless the accounts are visible. */
  linkedNames: string[];
}

/** A name typed on supplier payments that isn't linked to a supplier record yet. */
export interface UnmatchedSupplierName {
  name: string;
  entries: number;
  /** Paid less refunded, in rupees. */
  paid: number;
  /** The latest day money moved, `YYYY-MM-DD`. */
  lastDate: string;
  /** A supplier whose name matches, if there is one. */
  suggestion: { id: string; name: string } | null;
}
