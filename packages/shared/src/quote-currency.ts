import { BASE_CURRENCY } from "./currency";

/**
 * A quotation can state its final amount in another currency. The books stay in rupees: lines, `totalPrice`, bookings and
 * invoices are unchanged. Only what the customer reads is converted.
 */
export interface QuoteCurrencyFields {
  /** ISO code the customer is quoted in; "INR" means no conversion. */
  quoteCurrency: string;
  /** INR per 1 unit of `quoteCurrency`, saved with the quotation so a later change to the Currencies page never moves it. */
  quoteFxRate: number | null;
  /** A final figure typed by hand. Null = the rupee total divided by the rate. */
  quoteAmount: number | null;
}

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const isForeignQuote = (q: QuoteCurrencyFields) => q.quoteCurrency !== BASE_CURRENCY && (q.quoteAmount != null || (q.quoteFxRate ?? 0) > 0);

/** The final amount the customer is quoted, in the quote currency (rupees when it isn't a foreign quote). */
export function quoteFinalAmount(totalPrice: number, q: QuoteCurrencyFields): number {
  if (!isForeignQuote(q)) return totalPrice;
  return q.quoteAmount ?? round2(totalPrice / q.quoteFxRate!);
}

/** How much one rupee on this quotation is worth in the quote currency. A typed final amount sets this, so every figure agrees with it. */
export function quoteFactor(totalPrice: number, q: QuoteCurrencyFields): number {
  if (!isForeignQuote(q)) return 1;
  if (totalPrice > 0) return quoteFinalAmount(totalPrice, q) / totalPrice;
  return q.quoteFxRate ? 1 / q.quoteFxRate : 0;
}

/** Rupee instalments in the quote currency. When they add up to the whole price, the last one absorbs the rounding. */
export function convertInstalments<T extends { amount: number }>(items: T[], totalPrice: number, q: QuoteCurrencyFields): T[] {
  if (!isForeignQuote(q)) return items;
  const factor = quoteFactor(totalPrice, q);
  const out = items.map((p) => ({ ...p, amount: round2(p.amount * factor) }));
  const last = out[out.length - 1];
  if (last && items.reduce((n, p) => n + p.amount, 0) === totalPrice) {
    last.amount = round2(quoteFinalAmount(totalPrice, q) - out.slice(0, -1).reduce((n, p) => n + p.amount, 0));
  }
  return out;
}

/** "SAR 4,500.00", or "₹1,02,000" for rupees. */
export function formatMoney(amount: number, currency: string): string {
  if (currency === BASE_CURRENCY) return `₹${Math.round(amount).toLocaleString("en-IN")}`;
  return `${currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
