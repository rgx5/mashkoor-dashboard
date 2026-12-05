import { lineTotal } from "./itineraries";

/** India GST helpers shared by the dashboard (live preview) and the backend (what is actually issued). Not tax advice: rates and rules are the agency's accountant's call. */

/** GST state and union territory codes, as they appear in the first two digits of a GSTIN. */
export const GST_STATES: Record<string, string> = {
  "01": "Jammu & Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman & Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
  "97": "Other Territory",
  "99": "Centre Jurisdiction",
};

export const GST_STATE_OPTIONS = Object.entries(GST_STATES).map(([code, name]) => ({ code, name }));

/** The rates the GST council uses for most services. The invoice editor offers these; any 0–100 value is still accepted. */
export const COMMON_GST_RATES = [0, 5, 12, 18, 28] as const;

export const gstStateName = (code: string | null | undefined) => (code ? (GST_STATES[code] ?? null) : null);

/** "maharashtra" → "27". Matches the state names above, ignoring case, spacing and "&"/"and". */
export function stateCodeFromName(name: string | null | undefined): string | null {
  if (!name) return null;
  const norm = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
  const wanted = norm(name);
  if (!wanted) return null;
  return Object.entries(GST_STATES).find(([, n]) => norm(n) === wanted)?.[0] ?? null;
}

export const normalizeGstin = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, "").toUpperCase();

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_SHAPE = /^(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** The 15th character of a GSTIN is a check digit over the first 14 (base-36, weights 1 and 2, as published). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARS.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(value / 36) + (value % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36]!;
}

/** True for a GSTIN with the right shape, a real state code and a correct check character. */
export function isValidGstin(value: string | null | undefined): boolean {
  const gstin = normalizeGstin(value);
  const match = GSTIN_SHAPE.exec(gstin);
  return Boolean(match && GST_STATES[match[1]!] && gstinCheckChar(gstin.slice(0, 14)) === gstin[14]);
}

export const stateCodeFromGstin = (value: string | null | undefined): string | null => {
  const gstin = normalizeGstin(value);
  return GSTIN_SHAPE.test(gstin) && GST_STATES[gstin.slice(0, 2)] ? gstin.slice(0, 2) : null;
};

// ─── Tax on an invoice ──────────────────────────────────────────────────────

export type GstMode = "NONE" | "INTRA" | "INTER";

export interface GstRateRow {
  rate: number;
  taxable: number;
  /** All the tax at this rate, whatever the mode. */
  tax: number;
  cgst: number;
  sgst: number;
  igst: number;
}

/** The tax of one invoice: what was taxed, and how it splits. Whole rupees throughout, and it always adds up to the invoice's own total. */
export interface GstSummary {
  /** NONE: the seller isn't GST-registered, so tax is shown as a single figure. INTRA: CGST + SGST. INTER: IGST. */
  mode: GstMode;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** All tax together, whatever the mode. */
  tax: number;
  byRate: GstRateRow[];
}

export interface GstLine {
  quantity: number;
  unitPrice: number;
  discount?: number;
  taxPercent?: number;
}

/**
 * Splits the tax on each line. The tax amount is whatever the line's own total (as the quotation and invoice already compute it) says, so
 * the figures printed always reconcile with the total the customer pays. Within the same state it is shared between CGST and SGST (the odd
 * rupee goes to SGST); between states it is all IGST. A seller that isn't GST-registered gets no split, just the tax figure.
 */
export function computeGst(lines: GstLine[], options: { sellerStateCode: string | null; sellerRegistered: boolean; placeOfSupplyCode: string | null }): GstSummary {
  const place = options.placeOfSupplyCode ?? options.sellerStateCode;
  const mode: GstMode = !options.sellerRegistered ? "NONE" : place && options.sellerStateCode && place !== options.sellerStateCode ? "INTER" : "INTRA";
  const rows = new Map<number, GstRateRow>();
  for (const line of lines) {
    const net = Math.max(0, line.quantity * line.unitPrice - (line.discount ?? 0));
    const tax = lineTotal(line) - net;
    const rate = line.taxPercent ?? 0;
    const row = rows.get(rate) ?? { rate, taxable: 0, tax: 0, cgst: 0, sgst: 0, igst: 0 };
    row.taxable += net;
    row.tax += tax;
    if (mode === "INTRA") {
      const half = Math.floor(tax / 2);
      row.cgst += half;
      row.sgst += tax - half;
    } else if (mode === "INTER") row.igst += tax;
    rows.set(rate, row);
  }
  const byRate = [...rows.values()].sort((a, b) => a.rate - b.rate);
  const sum = (key: "taxable" | "tax" | "cgst" | "sgst" | "igst") => byRate.reduce((total, row) => total + row[key], 0);
  return { mode, taxable: sum("taxable"), cgst: sum("cgst"), sgst: sum("sgst"), igst: sum("igst"), tax: sum("tax"), byRate };
}

/** Everything GST about an issued invoice, frozen when it was raised so later edits to the company profile or customer never rewrite it. */
export interface InvoiceGst {
  seller: { name: string; gstin: string | null; stateCode: string | null };
  buyer: { name: string; gstin: string | null; address: string | null; stateCode: string | null };
  placeOfSupply: { code: string; name: string } | null;
  summary: GstSummary;
}

/** An explicit choice wins; otherwise the buyer's GSTIN, then their state, then the seller's own state (a sale in the home state). */
export function resolvePlaceOfSupply(args: { explicit?: string | null; buyerGstin?: string | null; buyerState?: string | null; sellerStateCode: string | null }): string | null {
  const explicit = args.explicit && GST_STATES[args.explicit] ? args.explicit : null;
  return explicit ?? stateCodeFromGstin(args.buyerGstin) ?? stateCodeFromName(args.buyerState) ?? args.sellerStateCode;
}

export function buildInvoiceGst(args: {
  seller: { name: string; gstin: string | null | undefined };
  buyer: { name: string; gstin?: string | null; address?: string | null; state?: string | null };
  placeOfSupply?: string | null;
  lines: GstLine[];
}): InvoiceGst {
  const sellerGstin = normalizeGstin(args.seller.gstin);
  const registered = isValidGstin(sellerGstin);
  const sellerStateCode = registered ? stateCodeFromGstin(sellerGstin) : null;
  const buyerGstin = normalizeGstin(args.buyer.gstin);
  const code = resolvePlaceOfSupply({ explicit: args.placeOfSupply, buyerGstin, buyerState: args.buyer.state, sellerStateCode });
  return {
    seller: { name: args.seller.name, gstin: registered ? sellerGstin : null, stateCode: sellerStateCode },
    buyer: { name: args.buyer.name, gstin: isValidGstin(buyerGstin) ? buyerGstin : null, address: args.buyer.address?.trim() || null, stateCode: stateCodeFromGstin(buyerGstin) ?? stateCodeFromName(args.buyer.state) },
    placeOfSupply: code ? { code, name: gstStateName(code)! } : null,
    summary: computeGst(args.lines, { sellerStateCode, sellerRegistered: registered, placeOfSupplyCode: code }),
  };
}

// ─── Words and financial years ──────────────────────────────────────────────

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

const below1000 = (n: number): string => {
  const parts: string[] = [];
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
  const rest = n % 100;
  if (rest) parts.push(rest < 20 ? ONES[rest]! : `${TENS[Math.floor(rest / 10)]}${rest % 10 ? ` ${ONES[rest % 10]}` : ""}`);
  return parts.join(" ");
};

/** 4,05,000 → "Rupees Four Lakh Five Thousand Only", in the Indian system (thousand, lakh, crore). */
export function amountInWords(amount: number): string {
  const n = Math.round(Math.abs(amount));
  if (n === 0) return "Rupees Zero Only";
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  const parts = [crore && `${below1000(crore)} Crore`, lakh && `${below1000(lakh)} Lakh`, thousand && `${below1000(thousand)} Thousand`, rest && below1000(rest)].filter(Boolean);
  return `${amount < 0 ? "Minus " : ""}Rupees ${parts.join(" ")} Only`;
}

/** The Indian financial year (1 April – 31 March) a `yyyy-mm-dd` date falls in: "26-27" for 1 Apr 2026 to 31 Mar 2027. */
export function financialYear(ymd: string): { label: string; startYear: number } {
  const year = Number(ymd.slice(0, 4));
  const month = Number(ymd.slice(5, 7));
  const startYear = month >= 4 ? year : year - 1;
  return { label: `${String(startYear).slice(2)}-${String(startYear + 1).slice(2)}`, startYear };
}
