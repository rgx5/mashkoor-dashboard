import { BASE_CURRENCY, ITINERARY_LINE_KIND_LABELS, ITINERARY_LINE_KINDS, itineraryTotal, quoteCost, type CurrencyRow, type FlightImageRow, type ItineraryLineKind, type ProductType, type QuoteLine } from "@mashkoor/shared";
import { ChevronsDownUp, ChevronsUpDown, Package, Plus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { formatINR } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { inputClass } from "@/core/ui/form";
import { KIND_ICON, KIND_TONE, LineItem } from "./LineItem";

/**
 * The priced lines of a quotation or an invoice: collapsible line cards (type, details, quantity, price, currency, discount, tax),
 * a bar to add a line of any type, and the subtotal, adjustment and grand total. Both documents are edited with this one component.
 */
export function PricingCard({
  lines,
  adjustment,
  canEdit,
  productType,
  currencies,
  itineraryId,
  flightImages,
  badLines,
  onClearBad,
  onChange,
  emptyHint = "Each line becomes a booking item if the customer accepts.",
  showCost = false,
  table = false,
}: {
  /** The invoice-style table used by the quotation editor, which shows the totals in its own side panel. */
  table?: boolean;
  /** Show and edit what each line costs us. Quotations only, and only for people who may see cost. */
  showCost?: boolean;
  lines: QuoteLine[];
  adjustment: number;
  canEdit: boolean;
  productType: ProductType;
  currencies: CurrencyRow[];
  itineraryId?: string;
  flightImages?: FlightImageRow[];
  badLines: Set<number>;
  onClearBad: () => void;
  onChange: (changes: { lines?: QuoteLine[]; adjustment?: number }) => void;
  emptyHint?: string;
}) {
  /** Which lines are open for editing, by position. Saved documents start with every line collapsed. */
  const [openLines, setOpenLines] = useState<Set<number>>(new Set());
  const subtotal = itineraryTotal(lines, 0);
  const Shell = "section";

  // A save that failed on certain lines opens them, so the problem is in front of you.
  useEffect(() => {
    if (badLines.size > 0) setOpenLines((prev) => new Set([...prev, ...badLines]));
  }, [badLines]);

  const setLine = (i: number, changes: Partial<QuoteLine>) => onChange({ lines: lines.map((l, n) => (n === i ? { ...l, ...changes } : l)) });

  /** Rebuilds the line list from old positions, keeping each line's open state with it; `extra` lines are appended. */
  const reorderLines = (order: number[], extra: QuoteLine[] = [], openNew = false) => {
    const next = [...order.map((o) => lines[o]!), ...extra];
    const open = new Set<number>(order.flatMap((o, n) => (openLines.has(o) ? [n] : [])));
    if (openNew) extra.forEach((_, k) => open.add(order.length + k));
    onChange({ lines: next });
    setOpenLines(open);
    onClearBad();
  };
  const addLine = (kind: ItineraryLineKind) =>
    reorderLines(lines.map((_, n) => n), [{ kind, description: "", detail: null, quantity: 1, unitPrice: 0, currency: BASE_CURRENCY, foreignAmount: null, fxRate: null, discount: 0, taxPercent: 0 }], true);
  const duplicateLine = (i: number) => {
    const order = lines.map((_, n) => n);
    order.splice(i + 1, 0, i);
    reorderLines(order);
    setOpenLines((prev) => new Set([...prev, i + 1]));
  };
  const moveLine = (i: number, by: -1 | 1) => {
    const order = lines.map((_, n) => n);
    [order[i], order[i + by]] = [order[i + by]!, order[i]!];
    reorderLines(order);
  };

  return (
  <Shell className="rounded-xl border border-line bg-white p-5">
    <div className={`flex flex-wrap justify-between gap-3 ${table ? "items-center" : "items-start"}`}>
      <div className={table ? "flex items-center gap-4" : ""}>
        {table && (
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-plum-50 text-plum-700">
            <Package className="h-5 w-5" aria-hidden />
          </span>
        )}
        <h2 className={table ? "text-lg font-bold text-ink-900" : "text-base font-semibold"}>{table ? "Items" : "Pricing"}</h2>
        <p className={table && lines.length > 0 ? "hidden" : "text-xs text-ink-500"}>
          {lines.length === 0 ? emptyHint : `${lines.length} line${lines.length > 1 ? "s" : ""} · ${formatINR(subtotal)}`}
        </p>
      </div>
      {table && lines.length > 1 && (
        <div className="flex gap-4 text-xs font-semibold text-plum-700">
          <button type="button" className="hover:underline" onClick={() => setOpenLines(new Set(lines.map((_, n) => n)))}>
            Expand all
          </button>
          <button type="button" className="hover:underline" onClick={() => setOpenLines(new Set())}>
            Collapse all
          </button>
        </div>
      )}
      {!table && lines.length > 1 && (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpenLines(new Set(lines.map((_, n) => n)))}>
            <ChevronsUpDown className="h-4 w-4" aria-hidden /> Expand all
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setOpenLines(new Set())}>
            <ChevronsDownUp className="h-4 w-4" aria-hidden /> Collapse all
          </Button>
        </div>
      )}
    </div>
    <datalist id="line-presets">
      <option value="Laundry" />
      <option value="Zamzam" />
      <option value="Travel insurance" />
      <option value="Ziyarat" />
    </datalist>
    {table && lines.length > 0 && (
      <div className="mt-3 grid grid-cols-[minmax(0,1fr)_40px_96px_104px_84px] gap-3 px-2 pb-2 text-xs text-ink-500">
        <span>Item</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Price</span>
        <span className="text-right">Amount</span>
      </div>
    )}
    {lines.length === 0 && !table && <p className="mt-4 rounded-xl border border-dashed border-line px-4 py-8 text-center text-sm text-ink-500">No lines yet. Add a flight, hotel or anything else below.</p>}
    <ul className={table ? "divide-y divide-line border-t border-line empty:hidden" : "mt-4 space-y-3"}>
      {lines.map((l, i) => (
        <LineItem
          key={i}
          table={table}
          index={i}
          count={lines.length}
          line={l}
          open={openLines.has(i)}
          bad={badLines.has(i)}
          canEdit={canEdit}
          showCost={showCost}
          productType={productType}
          currencies={currencies}
          itineraryId={itineraryId}
          flightImages={flightImages}
          onToggle={() => setOpenLines((prev) => { const next = new Set(prev); if (next.has(i)) next.delete(i); else next.add(i); return next; })}
          onChange={(changes) => setLine(i, changes)}
          onRemove={() => reorderLines(lines.map((_, n) => n).filter((n) => n !== i))}
          onDuplicate={() => duplicateLine(i)}
          onMove={(by) => moveLine(i, by)}
        />
      ))}
    </ul>
    {canEdit && table && (
      <div className="mt-3 border-t border-line pt-4">
        <p className="flex items-center gap-1.5 text-sm font-semibold text-ink-900">
          <Plus className="h-4 w-4 text-plum-700" aria-hidden /> Add a service
        </p>
        <div className="mt-2.5 grid grid-cols-3 gap-2 sm:grid-cols-6">
          {ITINERARY_LINE_KINDS.map((k) => {
            const Icon = KIND_ICON[k];
            return (
              <button key={k} type="button" onClick={() => addLine(k)} className="flex flex-col items-center gap-1.5 rounded-xl border border-line bg-white px-2 py-2.5 text-xs font-semibold text-ink-700 transition hover:border-plum-300 hover:bg-plum-50 hover:text-plum-700">
                <Icon className="h-5 w-5 text-plum-700" aria-hidden />
                {ITINERARY_LINE_KIND_LABELS[k]}
              </button>
            );
          })}
        </div>
      </div>
    )}
    {canEdit && !table && (
      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-plum-300 bg-plum-50/40 p-3">
        <span className="mr-1 text-sm font-semibold text-ink-700">Add a line</span>
        {ITINERARY_LINE_KINDS.map((k) => {
          const Icon = KIND_ICON[k];
          return (
            <button key={k} type="button" onClick={() => addLine(k)} className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-semibold transition hover:shadow-sm ${KIND_TONE[k]}`}>
              <Icon className="h-4 w-4" aria-hidden /> {ITINERARY_LINE_KIND_LABELS[k]}
            </button>
          );
        })}
      </div>
    )}
    {!table && (
      <div className="mt-4 ml-auto max-w-sm rounded-xl border border-line bg-surface/60 p-4">
        <PricingTotals lines={lines} adjustment={adjustment} canEdit={canEdit} showCost={showCost} onChange={onChange} />
      </div>
    )}
  </Shell>
  );
}

/** Subtotal, adjustment, grand total and (for people who may see it) cost. `children` sits directly under the grand total. */
export function PricingTotals({ lines, adjustment, canEdit, showCost = false, onChange, children }: { lines: QuoteLine[]; adjustment: number; canEdit: boolean; showCost?: boolean; onChange: (changes: { adjustment: number }) => void; children?: ReactNode }) {
  const subtotal = itineraryTotal(lines, 0);
  const total = itineraryTotal(lines, adjustment);
  const { cost, missing } = quoteCost(lines);
  return (
    <div className="space-y-3 text-sm">
      <p className="flex justify-between text-ink-500">
        <span>Subtotal</span>
        <span className="text-ink-900">{formatINR(subtotal)}</span>
      </p>
      <label className="flex items-center justify-between gap-3 text-ink-500">
        <span>
          Adjustment (₹)
          <span className="block text-xs">Negative for a discount</span>
        </span>
        <input aria-label="Adjustment" type="number" className={`${inputClass} w-28 text-right`} disabled={!canEdit} value={adjustment} onChange={(e) => onChange({ adjustment: Number(e.target.value) })} />
      </label>
      <div className="border-t border-line pt-3">
        <p className="text-ink-500">Total</p>
        <p className="text-3xl font-semibold text-ink-900">{formatINR(total)}</p>
        {children}
      </div>
      {showCost && lines.length > 0 && (
        <div className="border-t border-line pt-3 text-ink-700">
          <p className="text-xs font-semibold text-ink-900">Cost and margin</p>
          {missing > 0 && <p className="mt-0.5 text-xs text-amber-700">{missing === 1 ? "1 line has" : `${missing} lines have`} no cost yet</p>}
          <div className="mt-2 space-y-1">
            <p className="flex justify-between">
              <span>Supplier cost</span>
              <span className="font-semibold">{formatINR(cost)}</span>
            </p>
            <p className="flex justify-between">
              <span>Total less cost</span>
              <span className="font-semibold">{missing > 0 ? "—" : formatINR(total - cost)}</span>
            </p>
            <p className="text-xs text-ink-500">Includes any tax. Not shown to the customer.</p>
          </div>
        </div>
      )}
    </div>
  );
}
