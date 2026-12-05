import { buildInvoiceGst, GST_STATE_OPTIONS, isValidGstin, normalizeGstin, type InvoiceGst, type ItineraryLine } from "@mashkoor/shared";
import { Link } from "react-router";
import { formatINR } from "@/core/format";
import { inputClass, Field, TextareaField, TextField } from "@/core/ui/form";
import { Card } from "@/core/ui/layout";

export interface GstFormValues {
  /** A GST state code, or "" to work it out from the buyer. */
  placeOfSupply: string;
  /** The buyer's GSTIN, or null to use the one held on the customer. */
  buyerGstin: string | null;
  buyerAddress: string | null;
}

export interface GstSeller {
  name: string;
  gstin: string | null;
}

export interface GstBuyerDefaults {
  gstin: string | null;
  address: string | null;
  state: string | null;
}

/** The tax as the invoice will carry it, worked out live from the lines with the same code the server uses. */
export function previewGst(seller: GstSeller, buyer: GstBuyerDefaults, values: GstFormValues, lines: ItineraryLine[]): InvoiceGst {
  return buildInvoiceGst({
    seller,
    buyer: { name: "", gstin: values.buyerGstin ?? buyer.gstin, address: values.buyerAddress ?? buyer.address, state: buyer.state },
    placeOfSupply: values.placeOfSupply || null,
    lines,
  });
}

/** Place of supply, the buyer's GSTIN and address, and what the tax comes to. Shown on the invoice editor. */
export function InvoiceGstCard({ seller, buyer, values, onChange, lines, canEdit }: { seller: GstSeller; buyer: GstBuyerDefaults; values: GstFormValues; onChange: (changes: Partial<GstFormValues>) => void; lines: ItineraryLine[]; canEdit: boolean }) {
  const gst = previewGst(seller, buyer, values, lines);
  const shownGstin = values.buyerGstin ?? buyer.gstin ?? "";
  const badGstin = shownGstin.trim() !== "" && !isValidGstin(shownGstin);
  const s = gst.summary;

  if (!seller.gstin) {
    return (
      <Card className="space-y-2 p-5">
        <h2 className="text-base font-semibold">GST</h2>
        <p className="text-sm text-ink-700">
          Your company profile has no GSTIN, so this is a plain invoice: the tax on each line is shown as one amount, with no CGST, SGST or IGST split. Add your GSTIN under{" "}
          <Link to="/admin/company-profile" className="font-medium text-plum-700 underline">
            Company profile
          </Link>{" "}
          to issue tax invoices.
        </p>
      </Card>
    );
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="text-base font-semibold">GST</h2>
        <p className="text-xs text-ink-500">Issued as a tax invoice from {seller.name} ({seller.gstin}). The tax rate and SAC on each line are for you and your accountant to confirm.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Place of supply" hint="Where the service is supplied. Decides CGST + SGST or IGST">
          <select className={inputClass} disabled={!canEdit} value={values.placeOfSupply} onChange={(e) => onChange({ placeOfSupply: e.target.value })}>
            <option value="">{gst.placeOfSupply ? `Automatic: ${gst.placeOfSupply.name}` : "Automatic"}</option>
            {GST_STATE_OPTIONS.map((o) => (
              <option key={o.code} value={o.code}>
                {o.name} ({o.code})
              </option>
            ))}
          </select>
        </Field>
        <TextField
          label="Customer's GSTIN"
          hint="Leave blank for a customer without one"
          disabled={!canEdit}
          error={badGstin ? "That doesn't look like a valid GSTIN. Check all 15 characters." : undefined}
          value={shownGstin}
          onChange={(e) => onChange({ buyerGstin: normalizeGstin(e.target.value) })}
        />
        <div className="sm:col-span-2">
          <TextareaField label="Billing address" rows={2} disabled={!canEdit} value={values.buyerAddress ?? buyer.address ?? ""} onChange={(e) => onChange({ buyerAddress: e.target.value })} />
        </div>
      </div>
      <div className="rounded-lg bg-surface p-3.5 text-sm">
        <p className="mb-2 font-medium">{s.mode === "INTRA" ? "Same state: CGST + SGST" : s.mode === "INTER" ? `Different state: IGST${gst.placeOfSupply ? ` (to ${gst.placeOfSupply.name})` : ""}` : "No split"}</p>
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1">
          <dt className="text-ink-500">Taxable value</dt>
          <dd className="text-right whitespace-nowrap">{formatINR(s.taxable)}</dd>
          {s.mode === "INTRA" && (
            <>
              <dt className="text-ink-500">CGST</dt>
              <dd className="text-right whitespace-nowrap">{formatINR(s.cgst)}</dd>
              <dt className="text-ink-500">SGST</dt>
              <dd className="text-right whitespace-nowrap">{formatINR(s.sgst)}</dd>
            </>
          )}
          {s.mode === "INTER" && (
            <>
              <dt className="text-ink-500">IGST</dt>
              <dd className="text-right whitespace-nowrap">{formatINR(s.igst)}</dd>
            </>
          )}
        </dl>
      </div>
    </Card>
  );
}
