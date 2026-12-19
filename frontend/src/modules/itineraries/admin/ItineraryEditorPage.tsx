import {
  ITINERARY_STATUS_LABELS,
  itineraryTotal,
  PRODUCT_TYPE_LABELS,
  PRODUCT_TYPES,
  TRIP_TYPE_LABELS,
  TRIP_TYPES,
  type ItineraryDay,
  type ItineraryDetail,
  type QuoteLine,
  type ProductType,
  type TripType,
  QUOTE_VALIDITY_DAYS,
  quoteValidityLabel,
  type FlightSegment,
  type HotelStay,
  type PaymentScheduleItem,
} from "@mashkoor/shared";
import { CalendarDays, ChevronDown, Copy, FileText, MapPin, MoreHorizontal, Wallet, ReceiptText, Download, ExternalLink, Eye, FileCheck2, Link2, Mail, MessageCircle, Plus, Save, Send, Trash2, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import { ApiError } from "@/core/api/client";
import { errorMessage } from "@/core/api/errors";
import { formatDate, formatDateTime, formatINR } from "@/core/format";
import { useAbility } from "@/core/rbac/ability";
import { Button, buttonClass } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { DateInput, Field, FormError, inputClass, SelectField, TextareaField, TextField } from "@/core/ui/form";
import { Badge, Card } from "@/core/ui/layout";
import { BackLink } from "@/core/ui/misc";
import { FullPageSpinner } from "@/core/ui/Spinner";
import { useCurrencies } from "@/modules/currencies";
import { CustomerPicker } from "@/modules/customers/CustomerPicker";
import { StaffSelect } from "@/modules/users";
import {
  useConvertItinerary,
  useCreateItinerary,
  useDeleteItinerary,
  useRestoreItinerary,
  useDuplicateItinerary,
  useItinerary,
  useSendItinerary,
  useCollectDeposit,
  useExtendItinerary,
  useShareItinerary,
  useUnshareItinerary,
  useUpdateItinerary,
  downloadQuotation,
} from "../api";
import { itineraryTone } from "./ItinerariesPage";
import { explainFieldErrors } from "./lineErrors";
import { FlightScreenshots } from "./FlightScreenshots";
import { PricingCard, PricingTotals } from "./PricingCard";
import { QuoteCurrencyCard } from "./QuoteCurrencyCard";
import { confirmAction, showCopyValue } from "@/core/ui/ask";

interface FormState {
  title: string;
  productType: ProductType;
  tripType: TripType;
  isTemplate: boolean;
  customerId: string;
  leadId: string;
  relationshipManagerId: string;
  destination: string;
  travelFrom: string;
  travelTo: string;
  adults: number;
  children: number;
  days: ItineraryDay[];
  lines: QuoteLine[];
  inclusions: string;
  exclusions: string;
  terms: string;
  paymentSchedule: PaymentScheduleItem[];
  subject: string;
  quoteDescription: string;
  quoteNotes: string;
  adjustment: number;
  fullPaymentDueDate: string;
  flights: FlightSegment[];
  hotels: HotelStay[];
  quoteCurrency: string;
  quoteFxRate: number | null;
  quoteAmount: number | null;
}

const emptyForm: FormState = { quoteCurrency: "INR", quoteFxRate: null, quoteAmount: null, title: "", productType: "HOLIDAY", tripType: "FIT", isTemplate: false, customerId: "", leadId: "", relationshipManagerId: "", destination: "", travelFrom: "", travelTo: "", adults: 2, children: 0, days: [], lines: [], inclusions: "", exclusions: "", terms: "", paymentSchedule: [], subject: "", quoteDescription: "", quoteNotes: "", adjustment: 0, fullPaymentDueDate: "", flights: [], hotels: [] };

const fromDetail = (d: ItineraryDetail): FormState => ({
  title: d.title,
  productType: d.productType,
  tripType: d.tripType,
  isTemplate: d.isTemplate,
  customerId: d.customer?.id ?? "",
  leadId: d.lead?.id ?? "",
  relationshipManagerId: d.relationshipManager?.id ?? "",
  destination: d.destination ?? "",
  travelFrom: d.travelFrom?.slice(0, 10) ?? "",
  travelTo: d.travelTo?.slice(0, 10) ?? "",
  adults: d.adults,
  children: d.children,
  days: d.days,
  lines: d.lines,
  inclusions: d.inclusions.join("\n"),
  exclusions: d.exclusions.join("\n"),
  terms: d.terms ?? "",
  paymentSchedule: d.paymentSchedule,
  subject: d.subject ?? "",
  quoteDescription: d.quoteDescription ?? "",
  quoteNotes: d.quoteNotes ?? "",
  adjustment: d.adjustment,
  fullPaymentDueDate: d.fullPaymentDueDate ?? "",
  flights: d.flights.map((f) => ({ ...f, flightNumber: f.flightNumber ?? "", stops: f.stops ?? "", layover: f.layover ?? "" })),
  hotels: d.hotels,
  quoteCurrency: d.quoteCurrency,
  quoteFxRate: d.quoteFxRate,
  quoteAmount: d.quoteAmount,
});

const splitLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

const toPayload = (f: FormState) => ({
  title: f.title,
  productType: f.productType,
  tripType: f.tripType,
  isTemplate: f.isTemplate,
  customerId: f.isTemplate ? null : f.customerId || null,
  leadId: f.isTemplate ? null : f.leadId || null,
  relationshipManagerId: f.isTemplate ? null : f.relationshipManagerId || null,
  destination: f.destination || null,
  travelFrom: f.travelFrom || null,
  travelTo: f.travelTo || null,
  adults: f.adults,
  children: f.children,
  days: f.days.map((d, i) => ({ ...d, day: i + 1 })),
  lines: f.lines,
  inclusions: splitLines(f.inclusions),
  exclusions: splitLines(f.exclusions),
  terms: f.terms || null,
  paymentSchedule: f.paymentSchedule,
  subject: f.subject || null,
  quoteDescription: f.quoteDescription || null,
  quoteNotes: f.quoteNotes || null,
  adjustment: f.adjustment,
  fullPaymentDueDate: f.fullPaymentDueDate || null,
  flights: f.flights,
  hotels: f.hotels,
  quoteCurrency: f.quoteCurrency,
  quoteFxRate: f.quoteCurrency === "INR" ? null : f.quoteFxRate,
  quoteAmount: f.quoteCurrency === "INR" ? null : f.quoteAmount,
});

/** Turns the server's `lines.2.description`-style paths into plain sentences, and says which pricing lines are at fault. */
/** Build or edit one itinerary. For a saved plan it also carries the share / email / convert actions. */
export function ItineraryEditorPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const ability = useAbility("admin");
  const { data: existing, isLoading } = useItinerary(id ?? "");
  const { data: currencies } = useCurrencies();
  const create = useCreateItinerary();
  const update = useUpdateItinerary();
  const restore = useRestoreItinerary();

  const [form, setForm] = useState<FormState>(() => ({
    ...emptyForm,
    isTemplate: params.get("template") === "1",
    customerId: params.get("customerId") ?? "",
    leadId: params.get("leadId") ?? "",
    title: params.get("title") ?? "",
    destination: params.get("destination") ?? "",
    travelFrom: params.get("travelFrom") ?? "",
    travelTo: params.get("travelTo") ?? "",
    productType: (PRODUCT_TYPES as readonly string[]).includes(params.get("productType") ?? "") ? (params.get("productType") as ProductType) : "HOLIDAY",
    tripType: (TRIP_TYPES as readonly string[]).includes(params.get("tripType") ?? "") ? (params.get("tripType") as TripType) : "FIT",
    adults: Number(params.get("adults") ?? 2) || 2,
    children: Number(params.get("children") ?? 0) || 0,
  }));
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [openSecs, setOpenSecs] = useState<Set<string>>(() => new Set(id ? [] : ["trip"]));
  const toggleSec = (key: string) => setOpenSecs((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [badLines, setBadLines] = useState<Set<number>>(new Set());

  /** The form as last loaded or saved. Anything different from it hasn't been saved yet. */
  const [baseline, setBaseline] = useState(() => JSON.stringify(toPayload(form)));
  useEffect(() => {
    if (existing && loadedId !== existing.id) {
      const loaded = fromDetail(existing);
      setForm(loaded);
      setBaseline(JSON.stringify(toPayload(loaded)));
      setLoadedId(existing.id);
    }
  }, [existing, loadedId]);
  const dirty = (!id || loadedId === id) && JSON.stringify(toPayload(form)) !== baseline;
  // Read by the leave warning, which has to see a finished save immediately, before React re-renders.
  const unsaved = useRef(false);
  unsaved.current = dirty;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved.current && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    void confirmAction("Your changes to this quotation haven't been saved. If you leave now they'll be lost.", { title: "Leave without saving?", confirmLabel: "Leave", danger: true }).then((leave) => (leave ? blocker.proceed() : blocker.reset()));
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (id && isLoading) return <FullPageSpinner />;

  const locked = existing ? existing.status === "ACCEPTED" || existing.status === "CONVERTED" : false;
  const archived = Boolean(existing?.archivedAt);
  const canEdit = !locked && !archived && ability.can(id ? "update" : "create", "Itinerary");
  const total = itineraryTotal(form.lines, form.adjustment);
  const patch = (changes: Partial<FormState>) => setForm((f) => ({ ...f, ...changes }));

  const save = async () => {
    setError(null);
    setProblems([]);
    setBadLines(new Set());
    try {
      if (id) {
        const saved = await update.mutateAsync({ id, input: toPayload(form) });
        const withSaved = (f: FormState): FormState => ({ ...f, lines: f.lines.map((l, i) => ({ ...l, id: saved.lines[i]?.id ?? l.id, unitCost: saved.lines[i]?.unitCost })) });
        setBaseline(JSON.stringify(toPayload(withSaved(form))));
        setForm(withSaved);
        toast.success("Quotation saved");
      } else {
        const created = await create.mutateAsync(toPayload(form));
        toast.success("Quotation created");
        unsaved.current = false;
        setBaseline(JSON.stringify(toPayload(form)));
        navigate(`/admin/itineraries/${created.id}`, { replace: true });
      }
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fieldErrors).length > 0) {
        const { messages, lines } = explainFieldErrors(e.fieldErrors);
        setProblems(messages);
        setBadLines(lines);
        setError("This quotation can't be saved yet. Fix the following:");
      } else {
        setError(errorMessage(e));
      }
    }
  };

  const setDay = (i: number, changes: Partial<ItineraryDay>) => patch({ days: form.days.map((d, n) => (n === i ? { ...d, ...changes } : d)) });

  return (
    <div className="mx-auto max-w-6xl">
      <BackLink to={form.isTemplate ? "/admin/itineraries?view=templates" : "/admin/itineraries"}>Quotations</BackLink>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{id ? existing?.title ?? "Quotation" : form.isTemplate ? "New template" : "New quotation"}</h1>
        {existing && (
          <>
            <span className="text-sm text-ink-500">{existing.refNo}</span>
            {existing.isTemplate ? <Badge tone="amber">Template</Badge> : <Badge tone={itineraryTone(existing.status)}>{ITINERARY_STATUS_LABELS[existing.status]}</Badge>}
          </>
        )}
      </div>

      {archived && existing && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">
          <span>This quotation is in the archive. Its share link is switched off and it can't be edited until you restore it.</span>
          {ability.can("delete", "Itinerary") && (
            <Button size="sm" variant="secondary" loading={restore.isPending} onClick={() => void restore.mutateAsync(existing.id).then(() => toast.success("Restored from the archive"), (e) => toast.error(errorMessage(e)))}>
              <Undo2 className="h-4 w-4" aria-hidden /> Restore
            </Button>
          )}
        </div>
      )}
      {locked && <p className="mb-4 rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">This plan has been accepted, so it's locked. Duplicate it to make a new version.</p>}

      <div className="grid max-w-6xl items-start gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-4">
          <div className="space-y-2">
            <FormError message={error} />
            {problems.length > 0 && (
              <ul className="list-disc space-y-0.5 rounded-lg bg-red-50 py-2 pr-3 pl-7 text-sm text-red-700">
                {problems.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}
          </div>
          {existing?.isTemplate && ability.can("create", "Itinerary") && <UseTemplate id={existing.id} />}
          <div className="space-y-4">
          <Section
            id="trip"
            icon={MapPin}
            title="Trip details"
            facts={[
              ["Customer", existing?.customer && existing.customer.id === form.customerId ? existing.customer.fullName : form.customerId ? "Selected" : ""],
              ["Destination", form.destination],
              ["Departure", form.travelFrom ? formatDate(form.travelFrom) : ""],
              ["Travellers", `${form.adults} adult${form.adults === 1 ? "" : "s"}${form.children ? `, ${form.children} child${form.children === 1 ? "" : "ren"}` : ""}`],
            ]}
            open={openSecs.has("trip")}
            onToggle={() => toggleSec("trip")}
            summary={[form.title || "Untitled", form.destination, form.travelFrom && formatDate(form.travelFrom), `${form.adults} adult${form.adults === 1 ? "" : "s"}${form.children ? ` · ${form.children} child${form.children === 1 ? "" : "ren"}` : ""}`].filter(Boolean).join(" · ")}
          >
            <div className="space-y-4">
            <TextField label="Title" required disabled={!canEdit} value={form.title} onChange={(e) => patch({ title: e.target.value })} placeholder="e.g. 7 nights Umrah with Madinah stay" />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Product" disabled={!canEdit} value={form.productType} onChange={(e) => patch({ productType: e.target.value as ProductType })}>
                {PRODUCT_TYPES.map((p) => (
                  <option key={p} value={p}>
                    {PRODUCT_TYPE_LABELS[p]}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Trip type" disabled={!canEdit} value={form.tripType} onChange={(e) => patch({ tripType: e.target.value as TripType })}>
                {TRIP_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TRIP_TYPE_LABELS[t]}
                  </option>
                ))}
              </SelectField>
              <TextField label="Destination" disabled={!canEdit} value={form.destination} onChange={(e) => patch({ destination: e.target.value })} />
              <TextField label="Departure" type="date" disabled={!canEdit} value={form.travelFrom} onChange={(e) => patch({ travelFrom: e.target.value })} />
              <TextField label="Return" type="date" disabled={!canEdit} min={form.travelFrom || undefined} value={form.travelTo} onChange={(e) => patch({ travelTo: e.target.value })} />
              <TextField label="Adults" type="number" min={0} disabled={!canEdit} value={form.adults} onChange={(e) => patch({ adults: Number(e.target.value) })} />
              <TextField label="Children" type="number" min={0} disabled={!canEdit} value={form.children} onChange={(e) => patch({ children: Number(e.target.value) })} />
            </div>
            {!form.isTemplate && (
              <div className={canEdit ? "" : "pointer-events-none opacity-70"}>
                <CustomerPicker
                  value={form.customerId}
                  onChange={(customerId) => patch({ customerId, ...(customerId ? {} : { leadId: "" }) })}
                  lead={{
                    value: form.leadId,
                    onPick: (lead) =>
                      patch({
                        leadId: lead.id,
                        customerId: lead.customer?.id ?? "",
                        destination: form.destination || lead.destination || "",
                        travelFrom: form.travelFrom || lead.travelFrom?.slice(0, 10) || "",
                        travelTo: form.travelTo || lead.travelTo?.slice(0, 10) || "",
                        adults: form.adults || lead.adults,
                        children: form.children || lead.children,
                      }),
                  }}
                  hint="Search customers or leads. A booking needs a customer, which is created when the lead reaches Awaiting payment."
                />
              </div>
            )}
            {!form.isTemplate && (
              <Field label="Relationship manager" hint="Named on the quotation as the customer's contact. Leave blank to use the person who owns it.">
                <StaffSelect aria-label="Relationship manager" emptyLabel="Same as the owner" disabled={!canEdit} value={form.relationshipManagerId} onChange={(e) => patch({ relationshipManagerId: e.target.value })} />
              </Field>
            )}
            {canEdit && !id && (
              <label className="flex items-center gap-2 text-sm text-ink-700">
                <input type="checkbox" checked={form.isTemplate} onChange={(e) => patch({ isTemplate: e.target.checked })} /> Save as a reusable template (no customer, can't be shared)
              </label>
            )}
            </div>
          </Section>



          <PricingCard
            table
            lines={form.lines}
            adjustment={form.adjustment}
            canEdit={canEdit}
            showCost={ability.can("manage", "Booking")}
            productType={form.productType}
            currencies={currencies ?? []}
            itineraryId={existing?.id}
            flightImages={existing?.flightImages}
            badLines={badLines}
            onClearBad={() => setBadLines(new Set())}
            onChange={(changes) => patch(changes)}
          />

          <Section
            id="itinerary"
            icon={CalendarDays}
            title="Itinerary"
            open={openSecs.has("itinerary")}
            onToggle={() => toggleSec("itinerary")}
            summary={`${form.days.length} day${form.days.length === 1 ? "" : "s"} · ${form.flights.length} flight${form.flights.length === 1 ? "" : "s"} · ${form.hotels.length} hotel${form.hotels.length === 1 ? "" : "s"}`}
          >
            <div className="divide-y divide-line [&>div]:py-5 [&>div:first-child]:pt-0 [&>div:last-child]:pb-0">
          <div>
            <h2 className="text-base font-semibold">Trip photos</h2>
            <p className="mt-0.5 mb-3 text-xs text-ink-500">Destination or package pictures, shown on the customer link and in the PDF. Optional.</p>
            <FlightScreenshots itineraryId={id} lineId="trip" images={(existing?.flightImages ?? []).filter((image) => !image.lineId)} canEdit={canEdit} />
          </div>
          <div className="">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold">Day by day</h2>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => patch({ days: [...form.days, { day: form.days.length + 1, title: "", description: "" }] })}>
                  <Plus className="h-4 w-4" aria-hidden /> Add day
                </Button>
              )}
            </div>
            {form.days.length === 0 && <p className="text-sm text-ink-500">No days yet. Add the first day of the plan.</p>}
            <ol className="space-y-3">
              {form.days.map((d, i) => (
                <li key={i} className="rounded-lg border border-line p-3">
                  <div className="flex items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-plum-50 text-xs font-semibold text-plum-700">{i + 1}</span>
                    <input aria-label={`Day ${i + 1} title`} className={inputClass} placeholder="Day title, e.g. Arrive Jeddah, transfer to Makkah" disabled={!canEdit} value={d.title} onChange={(e) => setDay(i, { title: e.target.value })} />
                    {canEdit && (
                      <Button variant="ghost" size="sm" aria-label={`Remove day ${i + 1}`} onClick={() => patch({ days: form.days.filter((_, n) => n !== i) })}>
                        <Trash2 className="h-4 w-4 text-red-600" aria-hidden />
                      </Button>
                    )}
                  </div>
                  <textarea aria-label={`Day ${i + 1} details`} rows={2} className={`${inputClass} mt-2`} placeholder="What happens on this day" disabled={!canEdit} value={d.description} onChange={(e) => setDay(i, { description: e.target.value })} />
                </li>
              ))}
            </ol>
          </div>
          <div className="">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Flights</h2>
                <p className="text-xs text-ink-500">Printed as the trip table on the quotation. Optional. To attach a photo of the flight details, use an Air ticket item above.</p>
              </div>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => patch({ flights: [...form.flights, { tripType: form.flights.length ? "Return" : "Onward", departureCity: "", departureAt: "", arrivalCity: "", arrivalAt: "", airline: "", flightNumber: "", stops: "", layover: "", handCarry: "", checkInBaggage: "", zamzam: "" }] })}>
                  <Plus className="h-4 w-4" aria-hidden /> Add flight
                </Button>
              )}
            </div>
            <ul className="space-y-2">
              {form.flights.map((f, i) => (
                <li key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-line p-2.5 sm:grid-cols-4">
                  {(
                    [
                      ["tripType", "Trip type"],
                      ["departureCity", "From"],
                      ["departureAt", "Departs"],
                      ["arrivalCity", "To"],
                      ["arrivalAt", "Arrives"],
                      ["airline", "Airline"],
                      ["flightNumber", "Flight no."],
                      ["stops", "Direct or via"],
                      ["layover", "Layover time"],
                      ["handCarry", "Hand carry"],
                      ["checkInBaggage", "Check-in baggage"],
                      ["zamzam", "Zamzam allowance"],
                    ] as const
                  ).map(([field, label]) => (
                    <input key={field} aria-label={label} placeholder={label} className={inputClass} disabled={!canEdit} value={f[field] ?? ""} onChange={(e) => patch({ flights: form.flights.map((x, n) => (n === i ? { ...x, [field]: e.target.value } : x)) })} />
                  ))}
                  {canEdit && (
                    <button type="button" aria-label="Remove flight" className="flex items-center justify-center text-red-600" onClick={() => patch({ flights: form.flights.filter((_, n) => n !== i) })}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
          <div className="">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Hotels</h2>
                <p className="text-xs text-ink-500">Printed as the hotel table on the quotation. Optional.</p>
              </div>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => patch({ hotels: [...form.hotels, { city: "", hotel: "", distanceFromHaram: "", checkIn: "", checkOut: "" }] })}>
                  <Plus className="h-4 w-4" aria-hidden /> Add hotel
                </Button>
              )}
            </div>
            <ul className="space-y-2">
              {form.hotels.map((h, i) => (
                <li key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1.4fr_1fr_1fr_1fr_32px]">
                  {(
                    [
                      ["city", "City"],
                      ["hotel", "Hotel"],
                      ["distanceFromHaram", "Distance from Haram"],
                      ["checkIn", "Check-in"],
                      ["checkOut", "Check-out"],
                    ] as const
                  ).map(([field, label]) => (
                    <input key={field} aria-label={label} placeholder={label} className={inputClass} disabled={!canEdit} value={h[field]} onChange={(e) => patch({ hotels: form.hotels.map((x, n) => (n === i ? { ...x, [field]: e.target.value } : x)) })} />
                  ))}
                  {canEdit && (
                    <button type="button" aria-label="Remove hotel" className="text-red-600" onClick={() => patch({ hotels: form.hotels.filter((_, n) => n !== i) })}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
            </div>
          </Section>

          <Section
            id="payment"
            icon={Wallet}
            title="Payment and price"
            open={openSecs.has("payment")}
            onToggle={() => toggleSec("payment")}
            summary={[form.quoteCurrency === "INR" ? "Quoted in rupees" : `Quoted in ${form.quoteCurrency}`, form.paymentSchedule.length ? `${form.paymentSchedule.length} instalment${form.paymentSchedule.length === 1 ? "" : "s"}` : "Full payment before departure", form.fullPaymentDueDate && `due ${formatDate(form.fullPaymentDueDate)}`].filter(Boolean).join(" · ")}
          >
            <div className="divide-y divide-line [&>div]:py-5 [&>div:first-child]:pt-0 [&>div:last-child]:pb-0">
              <div>
                <QuoteCurrencyCard value={form} total={total} currencies={currencies ?? []} canEdit={canEdit} onChange={(changes) => patch(changes)} />
              </div>
              <div>
                <h3 className="mb-3 text-sm font-semibold text-ink-900">Quotation details</h3>
          <div className="grid gap-4  sm:grid-cols-2">
            <TextField label="Subject" hint="Defaults to the customer's name" disabled={!canEdit} value={form.subject} onChange={(e) => patch({ subject: e.target.value })} />
            <TextField label="Full payment due date" type="date" disabled={!canEdit} value={form.fullPaymentDueDate} onChange={(e) => patch({ fullPaymentDueDate: e.target.value })} />
            <TextareaField label="Description" rows={2} disabled={!canEdit} value={form.quoteDescription} onChange={(e) => patch({ quoteDescription: e.target.value })} />
            <TextareaField label="Notes" rows={2} disabled={!canEdit} value={form.quoteNotes} onChange={(e) => patch({ quoteNotes: e.target.value })} />
          </div>
              </div>
              <div>
                <h3 className="mb-3 text-sm font-semibold text-ink-900">Payment schedule</h3>
          <div className="">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <p className="text-xs text-ink-500">Optional. Leave empty to ask for full payment before departure.</p>
              </div>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => patch({ paymentSchedule: [...form.paymentSchedule, { label: form.paymentSchedule.length === 0 ? "1st payment" : `${form.paymentSchedule.length + 1}${["th", "st", "nd", "rd"][form.paymentSchedule.length + 1] ?? "th"} payment`, dueDate: null, amount: 0 }] })}>
                  <Plus className="h-4 w-4" aria-hidden /> Add instalment
                </Button>
              )}
            </div>
            <ul className="space-y-2">
              {form.paymentSchedule.map((p, i) => (
                <li key={i} className="grid grid-cols-[1fr_150px_120px_32px] items-center gap-2">
                  <input aria-label="Instalment name" className={inputClass} disabled={!canEdit} value={p.label} onChange={(e) => patch({ paymentSchedule: form.paymentSchedule.map((x, n) => (n === i ? { ...x, label: e.target.value } : x)) })} />
                  <DateInput aria-label="Due date" disabled={!canEdit} value={p.dueDate ?? ""} onChange={(e) => patch({ paymentSchedule: form.paymentSchedule.map((x, n) => (n === i ? { ...x, dueDate: e.target.value || null } : x)) })} />
                  <input aria-label="Amount" type="number" min={0} className={inputClass} disabled={!canEdit} value={p.amount} onChange={(e) => patch({ paymentSchedule: form.paymentSchedule.map((x, n) => (n === i ? { ...x, amount: Number(e.target.value) } : x)) })} />
                  {canEdit && (
                    <button type="button" aria-label="Remove instalment" className="text-red-600" onClick={() => patch({ paymentSchedule: form.paymentSchedule.filter((_, n) => n !== i) })}>
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {form.paymentSchedule.length > 0 && (
              <p className={`mt-3 border-t border-line pt-3 text-sm ${form.paymentSchedule.reduce((n, p) => n + p.amount, 0) === total ? "text-emerald-700" : "text-gold-700"}`}>
                Scheduled {formatINR(form.paymentSchedule.reduce((n, p) => n + p.amount, 0))} of {formatINR(total)}
              </p>
            )}
          </div>
              </div>
            </div>
          </Section>

          <Section
            id="terms"
            icon={FileText}
            title="Included and terms"
            open={openSecs.has("terms")}
            onToggle={() => toggleSec("terms")}
            summary={[form.inclusions.trim() && "Included", form.exclusions.trim() && "Not included", form.terms.trim() && "Terms and conditions"].filter(Boolean).join(" · ") || "Not added yet"}
          >
          <div className="grid gap-4  sm:grid-cols-2">
            <TextareaField label="Included" hint="One per line" rows={5} disabled={!canEdit} value={form.inclusions} onChange={(e) => patch({ inclusions: e.target.value })} />
            <TextareaField label="Not included" hint="One per line" rows={5} disabled={!canEdit} value={form.exclusions} onChange={(e) => patch({ exclusions: e.target.value })} />
            <div className="sm:col-span-2">
              <TextareaField label="Terms & conditions" hint="Number each clause (1. Title) with the text on the next line" rows={8} disabled={!canEdit} value={form.terms} onChange={(e) => patch({ terms: e.target.value })} />
            </div>
          </div>
          </Section>











          </div>
        </div>

        {(canEdit || (existing && !existing.isTemplate)) && (
          <aside className="lg:sticky lg:top-20">
            <Card className="space-y-4 p-5">
              <PricingTotals lines={form.lines} adjustment={form.adjustment} canEdit={canEdit} showCost={ability.can("manage", "Booking")} onChange={(changes) => patch(changes)}>
                {form.quoteCurrency !== "INR" && form.quoteFxRate ? (
                  <p className="text-sm text-ink-500">{form.quoteCurrency} {(form.quoteAmount ?? Math.round((total / form.quoteFxRate) * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                ) : null}
              </PricingTotals>
              {canEdit && id && dirty && (
                <p role="status" className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                  <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden /> Unsaved changes. The PDF and customer link show the last saved version.
                </p>
              )}
              {canEdit && (
                <Button className="w-full" onClick={() => void save()} loading={create.isPending || update.isPending} disabled={form.title.trim().length < 2}>
                  <Save className="h-4 w-4" aria-hidden /> {id ? "Save changes" : "Create quotation"}
                </Button>
              )}
              {existing && !existing.isTemplate && <ActionsBar itinerary={existing} onDeleted={() => { unsaved.current = false; navigate("/admin/itineraries", { replace: true }); }} />}
            </Card>
          </aside>
        )}
      </div>
    </div>
  );
}

function Insights({ itinerary }: { itinerary: ItineraryDetail }) {
  if (itinerary.isTemplate) return null;
  return (
    <Card className="space-y-2 p-5 text-sm">
      <h2 className="text-base font-semibold">Customer activity</h2>
      {itinerary.status === "DRAFT" ? (
        <p className="text-ink-500">Not shared yet.</p>
      ) : (
        <>
          <p className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-plum-600" aria-hidden /> Opened {itinerary.viewCount} time{itinerary.viewCount === 1 ? "" : "s"}
          </p>
          {itinerary.lastViewedAt && <p className="text-xs text-ink-500">Last opened {formatDateTime(itinerary.lastViewedAt)}</p>}
          {itinerary.validUntil && <p className="text-xs text-ink-500">Valid until {formatDate(itinerary.validUntil)}</p>}
          {itinerary.views.length > 0 && (
            <details className="text-xs text-ink-500">
              <summary className="cursor-pointer font-medium text-ink-700">Visits</summary>
              <ul className="mt-1 space-y-0.5">
                {itinerary.views.map((v, i) => (
                  <li key={i}>
                    {formatDateTime(v.at)}
                    {v.device ? ` · ${v.device}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {itinerary.changesRequestedAt && !itinerary.acceptedAt && (
            <p className="rounded-lg bg-sky-50 px-3 py-2 text-sky-800">
              Asked for changes {formatDateTime(itinerary.changesRequestedAt)}
              {itinerary.changesRequestNote ? `: "${itinerary.changesRequestNote}"` : ""}
            </p>
          )}
          {itinerary.declinedAt && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-red-800">
              Declined {formatDateTime(itinerary.declinedAt)}
              {itinerary.declineReason ? `: "${itinerary.declineReason}"` : ""}. The lead is still open: a call may turn it around.
            </p>
          )}
          {itinerary.acceptedAt && (
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">
              Accepted by <strong>{itinerary.acceptedBy}</strong> on {formatDateTime(itinerary.acceptedAt)}
              {(itinerary.acceptedDevice || itinerary.acceptedIp) && <span className="block text-xs text-emerald-700">{[itinerary.acceptedDevice, itinerary.acceptedIp && `IP ${itinerary.acceptedIp}`].filter(Boolean).join(" · ")}</span>}
            </p>
          )}
        </>
      )}
    </Card>
  );
}

/** Copy a template for a customer. */
function UseTemplate({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [customerId, setCustomerId] = useState("");
  const duplicate = useDuplicateItinerary();
  const navigate = useNavigate();
  const go = async () => {
    try {
      const copy = await duplicate.mutateAsync({ id, customerId: customerId || null });
      navigate(`/admin/itineraries/${copy.id}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Card className="p-5">
      <Button className="w-full" variant="secondary" onClick={() => setOpen(true)}>
        <Copy className="h-4 w-4" aria-hidden /> Use for a customer
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Use this template" description="Makes an editable copy for the customer. The template itself stays as it is.">
        <div className="space-y-4">
          <CustomerPicker value={customerId} onChange={setCustomerId} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => void go()} loading={duplicate.isPending}>
              Make a copy
            </Button>
          </div>
        </div>
      </Dialog>
    </Card>
  );
}

/** After the customer accepts: one action that makes the booking, creates the deposit payment link and emails it. */
function DepositPanel({ itinerary, deposit }: { itinerary: ItineraryDetail; deposit: NonNullable<ItineraryDetail["deposit"]> }) {
  const collect = useCollectDeposit();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(deposit.suggested.amount));
  const [send, setSend] = useState(true);
  const link = deposit.link;
  const paid = link?.status === "PAID";
  const value = Math.round(Number(amount));
  const valid = Number.isFinite(value) && value >= 1 && value <= itinerary.totalPrice;

  const submit = async () => {
    try {
      const result = await collect.mutateAsync({ id: itinerary.id, amount: value, send });
      setOpen(false);
      toast.success(result.emailed ? "Booking created and the deposit link emailed" : "Deposit link ready");
      if (send && !result.emailed && result.reason) toast.error(`${result.reason}. Copy the link and send it yourself.`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      toast.success("Link copied");
    } catch {
      void showCopyValue("Copy this link", link.url);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-line p-3">
      <p className="text-sm font-semibold text-ink-900">Deposit</p>
      {link ? (
        <>
          <p className="text-sm">
            {formatINR(link.amount)} · {paid ? <span className="font-semibold text-emerald-700">Paid {link.paidAt ? formatDateTime(link.paidAt) : ""}</span> : <span className="text-amber-700">Waiting for payment, link valid until {formatDate(link.expiresAt)}</span>}
          </p>
          {!paid && (
            <div className="grid grid-cols-3 gap-2">
              <Button variant="secondary" size="sm" onClick={() => void copy()}>
                <Copy className="h-4 w-4" aria-hidden /> Copy
              </Button>
              <a href={`https://wa.me/?text=${encodeURIComponent(`Hi ${itinerary.customer?.fullName ?? ""}, thank you for accepting. Please pay the deposit of ${formatINR(link.amount)} here: ${link.url}`)}`} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")}>
                <MessageCircle className="h-4 w-4" aria-hidden /> WhatsApp
              </a>
              <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
                <Mail className="h-4 w-4" aria-hidden /> Send again
              </Button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-xs text-ink-500">The customer has accepted. Suggested deposit {formatINR(deposit.suggested.amount)} ({deposit.suggested.source === "schedule" ? "the first instalment on the quotation" : "the default percentage of the total"}).</p>
          <Button className="h-auto w-full py-2 leading-tight whitespace-normal" onClick={() => setOpen(true)}>
            <FileCheck2 className="h-4 w-4" aria-hidden /> {itinerary.status === "ACCEPTED" ? "Create booking and send deposit link" : "Create deposit link"}
          </Button>
        </>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} title="Deposit link" description={itinerary.status === "ACCEPTED" ? "Creates the booking from this quotation, then a payment link for the deposit." : "Creates a payment link for the deposit."}>
        <div className="space-y-4">
          <Field label="Deposit amount (₹)" hint={`Quotation total ${formatINR(itinerary.totalPrice)}`} error={!valid ? "Enter a whole amount up to the total" : undefined}>
            <input type="number" min={1} max={itinerary.totalPrice} className={inputClass} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={send} onChange={(e) => setSend(e.target.checked)} /> Email the pay link to the customer
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button loading={collect.isPending} disabled={!valid} onClick={() => void submit()}>
              {itinerary.status === "ACCEPTED" ? "Create booking and link" : "Create link"}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/** Share link, email, withdraw, convert, duplicate, delete. */
/** What happens once the quotation exists: the customer's link, and turning it into a booking. Kept apart from the main buttons. */
function ShareActions({ itinerary }: { itinerary: ItineraryDetail }) {
  const ability = useAbility("admin");
  const navigate = useNavigate();
  const unshare = useUnshareItinerary();
  const extend = useExtendItinerary();
  const [extendDays, setExtendDays] = useState("3");
  const send = useSendItinerary();
  const convert = useConvertItinerary();
  const canUpdate = ability.can("update", "Itinerary");
  const hasLink = itinerary.status === "SHARED" && Boolean(itinerary.shareUrl);
  const canConvert = canUpdate && itinerary.status !== "CONVERTED";
  const opened = itinerary.status === "CONVERTED" && Boolean(itinerary.convertedBookingId);
  if (!hasLink && !canConvert && !opened) return null;

  const run = async (action: () => Promise<unknown>, success?: string) => {
    try {
      await action();
      if (success) toast.success(success);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const copyLink = async () => {
    if (!itinerary.shareUrl) return;
    try {
      await navigator.clipboard.writeText(itinerary.shareUrl);
      toast.success("Link copied");
    } catch {
      void showCopyValue("Copy this link", itinerary.shareUrl);
    }
  };

  return (
    <div className="space-y-3">
      {hasLink && itinerary.shareUrl && (
        <div className="space-y-2">
          <p className="text-sm font-semibold text-ink-900">Customer link</p>
          <input aria-label="Share link" readOnly value={itinerary.shareUrl} onFocus={(e) => e.currentTarget.select()} className={`${inputClass} w-full`} />
          <div className="grid grid-cols-3 gap-2">
            <Button variant="secondary" size="sm" onClick={() => void copyLink()}>
              <Copy className="h-4 w-4" aria-hidden /> Copy
            </Button>
            <a href={`${itinerary.shareUrl}?preview=1`} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")} title="See it as the customer does, without counting a visit">
              <ExternalLink className="h-4 w-4" aria-hidden /> Preview
            </a>
            {canUpdate && (
              <Button
                variant="secondary"
                size="sm"
                loading={send.isPending}
                onClick={() =>
                  void run(async () => {
                    const result = await send.mutateAsync(itinerary.id);
                    if (result.sent) toast.success("Emailed to the customer");
                    else toast.error(result.reason ?? "Couldn't send the email");
                  })
                }
              >
                <Mail className="h-4 w-4" aria-hidden /> Email
              </Button>
            )}
          </div>
          <a href={`https://wa.me/?text=${encodeURIComponent(`Hi ${itinerary.customer?.fullName ?? ""}, here is your proposal "${itinerary.title}": ${itinerary.shareUrl}`)}`} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm", "w-full")}>
            <MessageCircle className="h-4 w-4" aria-hidden /> Send on WhatsApp
          </a>
          {canUpdate && (
            <div className="flex gap-2">
              <select aria-label="Extend by" value={extendDays} onChange={(e) => setExtendDays(e.target.value)} className={`${inputClass} w-auto flex-1`}>
                {QUOTE_VALIDITY_DAYS.map((d) => (
                  <option key={d} value={d}>
                    Extend: valid {quoteValidityLabel(d)} from now
                  </option>
                ))}
              </select>
              <Button variant="secondary" size="sm" loading={extend.isPending} onClick={() => void run(() => extend.mutateAsync({ id: itinerary.id, validForDays: Number(extendDays) }), "Validity extended")}>
                Extend
              </Button>
            </div>
          )}
          {canUpdate && (
            <Button variant="ghost" size="sm" className="w-full" onClick={() => void run(() => unshare.mutateAsync(itinerary.id), "Link withdrawn")}>
              <Undo2 className="h-4 w-4" aria-hidden /> Withdraw link
            </Button>
          )}
        </div>
      )}
      {itinerary.deposit && canUpdate && ability.can("collect", "Booking") && <DepositPanel itinerary={itinerary} deposit={itinerary.deposit} />}
      {canConvert && (
        <Button
          variant="secondary"
          className="w-full"
          loading={convert.isPending}
          onClick={() =>
            void run(async () => {
              const result = await convert.mutateAsync(itinerary.id);
              toast.success("Booking created");
              navigate(`/admin/bookings/${result.bookingId}`);
            })
          }
        >
          <FileCheck2 className="h-4 w-4" aria-hidden /> Create booking
        </Button>
      )}
      {opened && (
        <Link to={`/admin/bookings/${itinerary.convertedBookingId}`} className={buttonClass("primary", "md", "w-full")}>
          <Send className="h-4 w-4" aria-hidden /> Open booking
        </Link>
      )}
    </div>
  );
}

function ActionsBar({ itinerary, onDeleted }: { itinerary: ItineraryDetail; onDeleted: () => void }) {
  const ability = useAbility("admin");
  const navigate = useNavigate();
  const share = useShareItinerary();
  const duplicate = useDuplicateItinerary();
  const remove = useDeleteItinerary();
  const [days, setDays] = useState("1");
  const [breakup, setBreakup] = useState(itinerary.showBreakup);
  const [pdfMenu, setPdfMenu] = useState(false);
  const [moreMenu, setMoreMenu] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const canUpdate = ability.can("update", "Itinerary");

  const run = async (action: () => Promise<unknown>, success?: string) => {
    try {
      await action();
      if (success) toast.success(success);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const shareLabel = itinerary.status === "DRAFT" ? "Share with customer" : itinerary.status === "SHARED" ? "Customer link" : "Booking";
  const resend = canUpdate && itinerary.status === "SHARED" && Boolean(itinerary.declinedAt || itinerary.changesRequestedAt);
  const validity = (
    <select aria-label="Link valid for" value={days} onChange={(e) => setDays(e.target.value)} className={`${inputClass} w-auto`}>
      {QUOTE_VALIDITY_DAYS.map((d) => (
        <option key={d} value={d}>
          Valid {quoteValidityLabel(d)}
        </option>
      ))}
    </select>
  );
  const menuItem = "flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-plum-50";

  return (
    <div className="flex flex-col gap-2 [&>div>button]:w-full">
      <div className="relative order-2">
        <Button variant="secondary" size="sm" onClick={() => setPdfMenu(!pdfMenu)} aria-haspopup="menu" aria-expanded={pdfMenu}>
          <Download className="h-4 w-4" aria-hidden /> Download PDF <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </Button>
        {pdfMenu && (
          <>
            <button type="button" aria-label="Close menu" className="fixed inset-0 z-10 cursor-default" onClick={() => setPdfMenu(false)} />
            <div role="menu" className="absolute left-0 z-20 mt-1 w-72 overflow-hidden rounded-lg border border-line bg-white shadow-lg">
              <button
                type="button"
                role="menuitem"
                className="block w-full px-4 py-2.5 text-left hover:bg-plum-50"
                onClick={() => {
                  setPdfMenu(false);
                  void run(() => downloadQuotation(itinerary.id, `${itinerary.refNo}.pdf`, true));
                }}
              >
                <span className="block text-sm font-semibold text-ink-900">With price breakup</span>
                <span className="block text-xs text-ink-500">Every item with its own price, discount and tax</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="block w-full border-t border-line px-4 py-2.5 text-left hover:bg-plum-50"
                onClick={() => {
                  setPdfMenu(false);
                  void run(() => downloadQuotation(itinerary.id, `${itinerary.refNo}-package-price.pdf`, false));
                }}
              >
                <span className="block text-sm font-semibold text-ink-900">Without breakup</span>
                <span className="block text-xs text-ink-500">The items, and one package price for all of them</span>
              </button>
            </div>
          </>
        )}
      </div>
      <Button variant="secondary" size="sm" className="order-1" onClick={() => setShareOpen(true)}>
        <Link2 className="h-4 w-4" aria-hidden /> {shareLabel}
      </Button>
      <div className="relative order-3">
        <Button variant="ghost" size="sm" aria-label="More actions" aria-haspopup="menu" aria-expanded={moreMenu} onClick={() => setMoreMenu(!moreMenu)}>
          <MoreHorizontal className="h-4 w-4" aria-hidden /> More
        </Button>
        {moreMenu && (
          <>
            <button type="button" aria-label="Close menu" className="fixed inset-0 z-10 cursor-default" onClick={() => setMoreMenu(false)} />
            <div role="menu" className="absolute left-0 z-20 mt-1 w-56 overflow-hidden rounded-lg border border-line bg-white shadow-lg">
              {itinerary.customer && ability.can("create", "Invoice") && (
                <button type="button" role="menuitem" className={menuItem} onClick={() => navigate(`/admin/invoices/new?quotationId=${itinerary.id}`)}>
                  <ReceiptText className="h-4 w-4" aria-hidden /> Create invoice
                </button>
              )}
              {ability.can("create", "Itinerary") && (
                <button
                  type="button"
                  role="menuitem"
                  className={menuItem}
                  onClick={() => {
                    setMoreMenu(false);
                    void run(async () => {
                      const copy = await duplicate.mutateAsync({ id: itinerary.id, customerId: itinerary.customer?.id ?? null, leadId: itinerary.lead?.id ?? null });
                      toast.success("Copy created");
                      navigate(`/admin/itineraries/${copy.id}`);
                    });
                  }}
                >
                  <Copy className="h-4 w-4" aria-hidden /> Duplicate
                </button>
              )}
              {ability.can("delete", "Itinerary") && !itinerary.archivedAt && (
                <button
                  type="button"
                  role="menuitem"
                  title="Moves it to the archive"
                  className={`${menuItem} text-red-600`}
                  onClick={async () => {
                    setMoreMenu(false);
                    if (await confirmAction(`Delete ${itinerary.refNo}? It moves to the archive and its share link stops working. You can restore it any time.`, { confirmLabel: "Delete" })) void run(async () => { await remove.mutateAsync(itinerary.id); onDeleted(); }, "Moved to the archive");
                  }}
                >
                  <Trash2 className="h-4 w-4" aria-hidden /> Delete
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <Dialog open={shareOpen} onClose={() => setShareOpen(false)} title={shareLabel} description={itinerary.refNo}>
        <div className="space-y-5">
          {canUpdate && itinerary.status === "DRAFT" && (
            <div className="space-y-3">
              {validity}
              <label className="flex items-center gap-2 text-sm text-ink-700" title="Off: the customer sees the items and one package price">
                <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={breakup} onChange={(e) => setBreakup(e.target.checked)} /> Show price per item
              </label>
              <Button className="w-full" onClick={() => void run(() => share.mutateAsync({ id: itinerary.id, validForDays: Number(days), showBreakup: breakup }), "Shared — copy the link or email it")} loading={share.isPending}>
                <Link2 className="h-4 w-4" aria-hidden /> Share with customer
              </Button>
            </div>
          )}
          {resend && (
            <div className="space-y-3">
              {validity}
              <Button className="w-full" onClick={() => void run(() => share.mutateAsync({ id: itinerary.id, validForDays: Number(days), showBreakup: itinerary.showBreakup }), "Shared again — the customer's link shows the updated plan")} loading={share.isPending}>
                <Link2 className="h-4 w-4" aria-hidden /> Share the updated plan
              </Button>
            </div>
          )}
          <ShareActions itinerary={itinerary} />
          <Insights itinerary={itinerary} />
        </div>
      </Dialog>
    </div>
  );
}

/** A collapsible block of the form: a header with a one-line summary of what is inside, so a long quotation can be scanned and only the part being worked on is open. */
function Section({ id, icon: Icon, title, summary, facts, open, onToggle, children }: { id: string; icon: typeof MapPin; title: string; summary: string; facts?: [string, string][]; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section id={`sec-${id}`} className={`overflow-hidden rounded-xl border bg-white ${open ? "border-plum-300" : "border-line"}`}>
      <button type="button" aria-expanded={open} onClick={onToggle} className={`group/row flex w-full cursor-pointer items-center gap-4 px-5 py-4 text-left transition hover:bg-plum-50/60 ${open ? "border-b border-plum-100 bg-plum-50/60" : ""}`}>
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition ${open ? "bg-plum-700 text-white" : "bg-plum-50 text-plum-700"}`}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-lg leading-6 font-bold text-ink-900">{title}</span>
          {!open &&
            (facts ? (
              <span className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {facts.map(([label, value]) => (
                  <span key={label} className="min-w-0">
                    <span className="block text-[11px] font-medium tracking-wide text-ink-500 uppercase">{label}</span>
                    <span className="block truncate text-sm font-medium text-ink-700">{value || "—"}</span>
                  </span>
                ))}
              </span>
            ) : (
              <span className="mt-0.5 block truncate text-[13px] text-ink-500">{summary}</span>
            ))}
        </span>
        <span className="inline-flex min-w-[5.25rem] shrink-0 items-center justify-center gap-1 rounded-lg border border-plum-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-plum-700 transition group-hover/row:border-plum-700 group-hover/row:bg-plum-700 group-hover/row:text-white">
          {open ? "Close" : "Edit"}
          <ChevronDown className={`h-3.5 w-3.5 transition ${open ? "rotate-180" : ""}`} aria-hidden />
        </span>
      </button>
      {open && <div className="p-5">{children}</div>}
    </section>
  );
}
