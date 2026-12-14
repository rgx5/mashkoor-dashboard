import { z } from "zod";
import type { InvoiceGst } from "./gst";
import { listQuerySchema } from "./pagination";

const uuid = z.uuid();

export const CREDIT_NOTE_STATUSES = ["ISSUED", "CANCELLED"] as const;
export type CreditNoteStatus = (typeof CREDIT_NOTE_STATUSES)[number];

/** One invoice line being credited: how much of its value, before tax. The tax rate and SAC come from the invoice line. */
export const creditLineInputSchema = z.object({
  /** Position of the line on the invoice. */
  lineIndex: z.coerce.number().int().min(0),
  /** Value credited, in whole rupees, before tax. */
  amount: z.coerce.number().int("Enter whole rupees, without paise").min(1, "Enter an amount above zero"),
});

export const creditNoteInputSchema = z.object({
  invoiceId: uuid,
  /** Why the credit note is being issued. Printed on it. */
  reason: z.string().trim().min(3, "Say why this credit note is being issued").max(500),
  issueDate: z
    .string()
    .optional()
    .nullable()
    .transform((v) => v || null)
    .pipe(z.iso.date("Enter a valid date").nullable()),
  lines: z.array(creditLineInputSchema).min(1, "Choose at least one line to credit").max(60),
  /** Taken off the credit as the invoice's own adjustment was (a discount given on the invoice is a negative figure). */
  adjustment: z.coerce.number().int().default(0),
});
export type CreditNoteInput = z.input<typeof creditNoteInputSchema>;
export type CreditNoteData = z.output<typeof creditNoteInputSchema>;

export const creditNoteListQuerySchema = listQuerySchema.extend({
  invoiceId: uuid.optional(),
  customerId: uuid.optional(),
  status: z.enum(CREDIT_NOTE_STATUSES).optional(),
});
export type CreditNoteListQuery = z.output<typeof creditNoteListQuerySchema>;

/** A credited line as stored: the invoice line's description, tax rate and SAC, with the amount credited as one unit price. */
export interface CreditNoteLine {
  lineIndex: number;
  description: string;
  detail: string | null;
  /** Always 1: the amount credited is the unit price. */
  quantity: 1;
  unitPrice: number;
  taxPercent: number;
  sac: string | null;
  discount: 0;
}

export interface CreditNoteRow {
  id: string;
  refNo: string;
  status: CreditNoteStatus;
  invoice: { id: string; refNo: string };
  customer: { id: string; refNo: string; fullName: string };
  issueDate: string;
  reason: string;
  /** Taken off the invoice, tax included. */
  total: number;
  sentAt: string | null;
  createdAt: string;
}

export interface CreditNoteDetail extends CreditNoteRow {
  lines: CreditNoteLine[];
  adjustment: number;
  gst: InvoiceGst | null;
  customerEmail: string | null;
  /** What the customer has paid beyond what they now owe on the invoice: money to give back, through a refund. */
  refundDue: number;
  booking: { id: string; refNo: string };
}

/** How much of one invoice line can still be credited. */
export interface CreditableLine {
  lineIndex: number;
  /** The line's value before tax (quantity × price − discount) less what earlier credit notes took off it. */
  remaining: number;
}

/** What is left of an invoice to credit, for the credit note form. */
export interface InvoiceCreditSummary {
  credited: number;
  /** The total of the invoice less credit notes. */
  net: number;
  /** Most that one more credit note can take off, tax included. */
  creditable: number;
  lines: CreditableLine[];
}
