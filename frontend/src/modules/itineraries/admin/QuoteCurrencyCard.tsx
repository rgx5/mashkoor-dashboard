import { BASE_CURRENCY, formatMoney, isForeignQuote, quoteFinalAmount, round2, type CurrencyRow, type QuoteCurrencyFields } from "@mashkoor/shared";
import { formatINR } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { inputClass } from "@/core/ui/form";
import { Card } from "@/core/ui/layout";

/**
 * The currency the customer is quoted the final amount in. The lines above stay in rupees; the PDF and the shared link
 * show every figure converted. The amount is the rupee total divided by the rate, unless a figure is typed by hand.
 */
export function QuoteCurrencyCard({ value, total, currencies, canEdit, onChange }: { value: QuoteCurrencyFields; total: number; currencies: CurrencyRow[]; canEdit: boolean; onChange: (changes: Partial<QuoteCurrencyFields>) => void }) {
  const foreign = value.quoteCurrency !== BASE_CURRENCY;
  const options = currencies.filter((c) => c.code !== BASE_CURRENCY && (c.active || c.code === value.quoteCurrency));
  const converted = foreign && value.quoteFxRate ? round2(total / value.quoteFxRate) : null;
  const typed = value.quoteAmount;
  const final = isForeignQuote(value) ? quoteFinalAmount(total, value) : null;

  const pick = (code: string) => {
    const rate = currencies.find((c) => c.code === code)?.rateToInr ?? null;
    onChange({ quoteCurrency: code, quoteFxRate: code === BASE_CURRENCY ? null : rate, quoteAmount: null });
  };

  return (
    <Card className="grid gap-4 p-5 sm:grid-cols-3">
      <div className="sm:col-span-3">
        <h2 className="text-base font-semibold">Final amount currency</h2>
        <p className="text-xs text-ink-500">What the customer sees on the PDF and the shared link. Your books, bookings and invoices stay in rupees.</p>
      </div>
      <label className="text-sm text-ink-700">
        Currency
        <select aria-label="Quotation currency" className={`${inputClass} mt-1`} disabled={!canEdit} value={value.quoteCurrency} onChange={(e) => pick(e.target.value)}>
          <option value={BASE_CURRENCY}>INR · Indian rupee</option>
          {options.map((c) => (
            <option key={c.code} value={c.code}>
              {c.code} · {c.name}
            </option>
          ))}
        </select>
      </label>
      {foreign && (
        <>
          <label className="text-sm text-ink-700">
            Rate (₹ per 1 {value.quoteCurrency})
            <input aria-label="Exchange rate" type="number" min="0" step="0.0001" className={`${inputClass} mt-1`} disabled={!canEdit} value={value.quoteFxRate ?? ""} onChange={(e) => onChange({ quoteFxRate: e.target.value ? Number(e.target.value) : null })} />
          </label>
          <label className="text-sm text-ink-700">
            Final amount ({value.quoteCurrency})
            <input aria-label="Final amount" type="number" min="0" step="0.01" className={`${inputClass} mt-1`} disabled={!canEdit} placeholder={converted === null ? "" : converted.toFixed(2)} value={typed ?? ""} onChange={(e) => onChange({ quoteAmount: e.target.value ? Number(e.target.value) : null })} />
          </label>
          <div className="rounded-xl border border-line bg-surface/60 p-4 text-sm sm:col-span-3">
            <p className="flex justify-between text-lg font-semibold text-ink-900">
              <span>Customer is quoted</span>
              <span>{final === null ? "Enter the rate" : formatMoney(final, value.quoteCurrency)}</span>
            </p>
            <p className="mt-1 text-xs text-ink-500">
              Rupee total {formatINR(total)}.{" "}
              {typed !== null && typed > 0
                ? `Typed by hand, which works out to ₹${(total / typed).toFixed(4)} per ${value.quoteCurrency}. It stays at this figure if the lines change.`
                : "Converted at the rate above; it follows the lines."}
            </p>
            {typed !== null && canEdit && (
              <Button size="sm" variant="secondary" className="mt-2" onClick={() => onChange({ quoteAmount: null })}>
                Use the converted amount
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
