import { formatMoney, lineTotal, PRODUCT_TYPE_LABELS, type PublicItinerary } from "@mashkoor/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, CheckCircle2, Download, Mail, MapPin, MessageCircle, Phone, Printer, ShieldAlert, Users, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import { publicApi } from "@/core/api/client";
import { errorMessage } from "@/core/api/errors";
import { formatDate, formatINR, travellersLabel } from "@/core/format";
import { BrandName } from "@/core/ui/BrandName";
import { Button } from "@/core/ui/Button";
import { cn } from "@/core/ui/cn";
import { inputClass } from "@/core/ui/form";
import { Spinner } from "@/core/ui/Spinner";

const waLink = (phone: string, text: string) => `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;

function Section({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border border-line bg-white p-5 sm:p-6 print:break-inside-avoid print:border-0 print:p-0", className)}>
      {title && <h2 className="mb-3 text-base font-semibold text-ink-900">{title}</h2>}
      {children}
    </section>
  );
}

/** `/i/:token` — the proposal a consultant shared with a customer: the whole trip, the price, how to pay, and three ways to answer. */
export function SharedItineraryPage() {
  const { token = "" } = useParams();
  const [search] = useSearchParams();
  const preview = search.get("preview") === "1";
  const client = useQueryClient();
  const { data: trip, isLoading, error } = useQuery({
    queryKey: ["public", "itinerary", token, preview],
    queryFn: () => publicApi.get<PublicItinerary>(`/itineraries/${token}${preview ? "?preview=1" : ""}`),
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (isLoading)
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner />
      </div>
    );
  if (error || !trip)
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
        <ShieldAlert className="h-10 w-10 text-red-500" aria-hidden />
        <h1 className="mt-3 text-lg font-semibold">This quotation isn't available</h1>
        <p className="mt-1 max-w-sm text-sm text-ink-500">{errorMessage(error, "The link may have been withdrawn. Please contact your travel consultant.")}</p>
      </div>
    );

  const accepted = trip.status === "ACCEPTED" || trip.status === "CONVERTED";
  const open = !accepted && !trip.expired && !trip.declined && !preview;
  const refresh = () => client.invalidateQueries({ queryKey: ["public", "itinerary", token] });
  // A quotation in another currency arrives already converted: every price is printed in it, and each line is a ready amount.
  const foreign = trip.currency !== "INR";
  const money = (n: number) => formatMoney(n, trip.currency);
  const lineTotalFor = (l: PublicItinerary["lines"][number]) => (foreign ? l.quantity * l.unitPrice : lineTotal(l));
  const subtotal = trip.lines.reduce((sum, l) => sum + lineTotalFor(l), 0);
  const consultant = trip.consultant;
  const pdfUrl = `/api/v1/public/itineraries/${token}/pdf`;

  return (
    <div className="min-h-dvh bg-surface print:bg-white">
      <header className="relative overflow-hidden bg-plum-950 px-4 py-5 text-white print:bg-white print:py-3 print:text-ink-900">
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r from-gold-400 via-gold-300 to-gold-400 print:hidden" aria-hidden />
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          {trip.company.logoDataUrl ? <img src={trip.company.logoDataUrl} alt={trip.company.name} className="max-h-10 max-w-40 rounded bg-white/95 object-contain p-1" /> : <BrandName tone="onDark" size="md" className="print:text-plum-800" />}
          <div className="flex gap-2 print:hidden">
            <a href={pdfUrl} className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-sm font-semibold hover:bg-white/20">
              <Download className="h-4 w-4" aria-hidden /> PDF
            </a>
            <Button variant="secondary" size="sm" onClick={() => window.print()} aria-label="Print">
              <Printer className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-5 sm:py-6">
        {preview && <p className="rounded-xl bg-gold-50 px-4 py-3 text-sm text-gold-800">This is how the customer sees it. Nothing here is counted as a visit, and the buttons are switched off.</p>}
        {accepted && (
          <p className="flex items-start gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> Accepted{trip.acceptedBy ? ` by ${trip.acceptedBy}` : ""}
            {trip.acceptedAt ? ` on ${formatDate(trip.acceptedAt)}` : ""}.
          </p>
        )}
        {accepted && trip.deposit && (
          <Section className="border-emerald-200 bg-emerald-50 print:hidden">
            {trip.deposit.paid ? (
              <p className="flex items-center gap-2 text-sm font-semibold text-emerald-800">
                <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden /> Deposit of {formatINR(trip.deposit.amount)} received. Thank you!
              </p>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-emerald-900">Pay your deposit to secure the booking</h2>
                  <p className="text-sm text-emerald-800">{formatINR(trip.deposit.amount)} now{foreign ? ", charged in Indian rupees" : trip.totalPrice > trip.deposit.amount ? `, ${formatINR(trip.totalPrice - trip.deposit.amount)} later as per the schedule` : ""}.</p>
                </div>
                <a href={trip.deposit.url} className="inline-flex items-center justify-center rounded-lg bg-plum-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-plum-700">
                  Pay {formatINR(trip.deposit.amount)}
                </a>
              </div>
            )}
          </Section>
        )}
        {trip.declined && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">You declined this proposal. If you change your mind, just ask us to send it again.</p>}
        {trip.expired && !accepted && <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800">This quote has expired. Please contact us to refresh it.</p>}
        {trip.changesRequested && !accepted && !trip.declined && <p className="rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-800">We have your request for changes and will send you an updated plan.</p>}

        <Section>
          <p className="text-xs font-semibold tracking-wide text-plum-600 uppercase">{PRODUCT_TYPE_LABELS[trip.productType]}</p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-ink-900">{trip.title}</h1>
          {trip.subject && <p className="mt-0.5 text-sm font-medium text-ink-700">{trip.subject}</p>}
          {trip.customerName && <p className="mt-1 text-sm text-ink-500">Prepared for {trip.customerName}</p>}
          <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-700">
            {trip.destination && (
              <div className="flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-plum-600" aria-hidden /> {trip.destination}
              </div>
            )}
            {trip.travelFrom && (
              <div className="flex items-center gap-1.5">
                <CalendarDays className="h-4 w-4 text-plum-600" aria-hidden /> {formatDate(trip.travelFrom)}
                {trip.travelTo ? ` → ${formatDate(trip.travelTo)}` : ""}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <Users className="h-4 w-4 text-plum-600" aria-hidden /> {travellersLabel(trip.adults, trip.children, 0)}
            </div>
          </dl>
          {trip.description && <p className="mt-4 text-sm whitespace-pre-line text-ink-700">{trip.description}</p>}
        </Section>

        {consultant && (
          <Section className="print:hidden">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-plum-100 text-base font-semibold text-plum-700" aria-hidden>
                {consultant.name.slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-ink-500">Your travel consultant</p>
                <p className="truncate font-semibold">{consultant.name}</p>
              </div>
              <div className="flex gap-2">
                {consultant.phone && (
                  <a href={`tel:${consultant.phone}`} className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-sm font-semibold hover:bg-surface">
                    <Phone className="h-4 w-4" aria-hidden /> Call
                  </a>
                )}
                {consultant.phone && (
                  <a href={waLink(consultant.phone, `Hi ${consultant.name}, about the proposal "${trip.title}"`)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-sm font-semibold hover:bg-surface">
                    <MessageCircle className="h-4 w-4" aria-hidden /> WhatsApp
                  </a>
                )}
                {!consultant.phone && consultant.email && (
                  <a href={`mailto:${consultant.email}`} className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-sm font-semibold hover:bg-surface">
                    <Mail className="h-4 w-4" aria-hidden /> Email
                  </a>
                )}
              </div>
            </div>
          </Section>
        )}

        {trip.tripImages.length > 0 && (
          <Section title="Photos">
            <ul className="grid gap-3 sm:grid-cols-2">
              {trip.tripImages.map((image) => (
                <li key={image.id} className="overflow-hidden rounded-lg border border-line">
                  <img src={`/api/v1/public/itineraries/${token}/images/${image.id}`} alt="Trip photo" className="h-full max-h-80 w-full object-cover" loading="lazy" />
                </li>
              ))}
            </ul>
          </Section>
        )}

        {(trip.flights.length > 0 || trip.flightImages.length > 0) && (
          <Section title="Flights">
            {trip.flightImages.length > 0 && (
              <ul className="mb-3 space-y-3">
                {trip.flightImages.map((image) => (
                  <li key={image.id} className="overflow-hidden rounded-lg border border-line">
                    <img src={`/api/v1/public/itineraries/${token}/images/${image.id}`} alt="Flight details" className="mx-auto max-h-[28rem] w-full object-contain" loading="lazy" />
                  </li>
                ))}
              </ul>
            )}
            {trip.flights.length > 0 && (
            <div className="-mx-1 overflow-x-auto">
              <table className="w-full min-w-[34rem] text-left text-xs sm:text-sm">
                <thead className="text-ink-500">
                  <tr>
                    {["Trip", "From", "Departs", "To", "Arrives", "Flight", "Stops", "Baggage"].map((h) => (
                      <th key={h} className="px-1 py-1.5 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {trip.flights.map((f, i) => (
                    <tr key={i}>
                      <td className="px-1 py-2">{f.tripType}</td>
                      <td className="px-1 py-2">{f.departureCity}</td>
                      <td className="px-1 py-2">{f.departureAt}</td>
                      <td className="px-1 py-2">{f.arrivalCity}</td>
                      <td className="px-1 py-2">{f.arrivalAt}</td>
                      <td className="px-1 py-2">{[f.airline, f.flightNumber].filter(Boolean).join(" · ")}</td>
                      <td className="px-1 py-2">{[f.stops, f.layover && `Layover ${f.layover}`].filter(Boolean).join(" · ")}</td>
                      <td className="px-1 py-2">{[f.handCarry && `Hand ${f.handCarry}`, f.checkInBaggage && `Check-in ${f.checkInBaggage}`, f.zamzam && `Zamzam ${f.zamzam}`].filter(Boolean).join(" · ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </Section>
        )}

        {trip.hotels.length > 0 && (
          <Section title="Hotels">
            <ul className="divide-y divide-line text-sm">
              {trip.hotels.map((h, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 py-2.5">
                  <span>
                    <span className="font-semibold">{h.hotel}</span>
                    <span className="text-ink-500"> · {h.city}</span>
                    {h.distanceFromHaram && (
                      <span className="block text-xs text-ink-500">
                        {trip.hotelDistanceLabel}: {h.distanceFromHaram}
                      </span>
                    )}
                  </span>
                  <span className="text-ink-700">
                    {h.checkIn} → {h.checkOut}
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {trip.days.length > 0 && (
          <Section title="Day by day">
            <ol className="space-y-5">
              {trip.days.map((d) => (
                <li key={d.day} className="flex gap-4">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-plum-50 text-sm font-semibold text-plum-700">{d.day}</span>
                  <div>
                    <h3 className="text-sm font-semibold text-ink-900">{d.title}</h3>
                    {d.description && <p className="mt-1 text-sm whitespace-pre-line text-ink-700">{d.description}</p>}
                  </div>
                </li>
              ))}
            </ol>
          </Section>
        )}

        {(trip.inclusions.length > 0 || trip.exclusions.length > 0) && (
          <div className="grid gap-4 sm:grid-cols-2">
            {trip.inclusions.length > 0 && (
              <Section title="Included">
                <ul className="space-y-1.5 text-sm">
                  {trip.inclusions.map((line) => (
                    <li key={line} className="flex gap-2">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden /> {line}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {trip.exclusions.length > 0 && (
              <Section title="Not included">
                <ul className="space-y-1.5 text-sm">
                  {trip.exclusions.map((line) => (
                    <li key={line} className="flex gap-2">
                      <X className="mt-0.5 h-4 w-4 shrink-0 text-red-500" aria-hidden /> {line}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
          </div>
        )}

        <Section title="Pricing">
          {trip.lines.length > 0 && (
            <ul className="divide-y divide-line text-sm">
              {trip.lines.map((l, i) => (
                <li key={i} className="flex justify-between gap-3 py-2.5">
                  <span className="min-w-0">
                    <span className="font-medium">{l.description}</span>
                    {l.quantity > 1 && <span className="text-ink-500"> × {l.quantity}</span>}
                    {l.detail && <span className="block text-xs whitespace-pre-line text-ink-500">{l.detail}</span>}
                    {trip.showBreakup && ((l.discount ?? 0) > 0 || (l.taxPercent ?? 0) > 0) && (
                      <span className="block text-xs text-ink-500">
                        {(l.discount ?? 0) > 0 && `Less ${formatINR(l.discount ?? 0)}`}
                        {(l.discount ?? 0) > 0 && (l.taxPercent ?? 0) > 0 && " · "}
                        {(l.taxPercent ?? 0) > 0 && `Tax ${l.taxPercent}%`}
                      </span>
                    )}
                  </span>
                  {trip.showBreakup && <span className="shrink-0 font-semibold">{money(lineTotalFor(l))}</span>}
                </li>
              ))}
            </ul>
          )}
          {trip.showBreakup && trip.adjustment !== 0 && (
            <p className="flex justify-between border-t border-line pt-2 text-sm text-ink-700">
              <span>{trip.adjustment < 0 ? "Discount" : "Adjustment"}</span>
              <span>{money(trip.adjustment)}</span>
            </p>
          )}
          {trip.showBreakup && trip.lines.length > 1 && trip.adjustment !== 0 && <p className="sr-only">Sub total {money(subtotal)}</p>}
          <p className="mt-3 flex items-baseline justify-between border-t border-line pt-3">
            <span className="text-sm font-semibold">{trip.showBreakup ? "Total" : "Package price"}</span>
            <span className="font-display text-2xl font-semibold text-plum-700">{money(trip.totalPrice)}</span>
          </p>
          {trip.validUntil && !accepted && !trip.expired && <p className="mt-1 text-right text-xs text-ink-500">Valid until {formatDate(trip.validUntil)}</p>}
        </Section>

        {(trip.paymentSchedule.length > 0 || trip.fullPaymentDueDate) && (
          <Section title="Payment schedule">
            <ul className="divide-y divide-line text-sm">
              {trip.paymentSchedule.map((p, i) => (
                <li key={i} className="flex justify-between gap-3 py-2">
                  <span>
                    {p.label}
                    {p.dueDate && <span className="text-ink-500"> · by {formatDate(p.dueDate)}</span>}
                  </span>
                  <span className="font-semibold">{money(p.amount)}</span>
                </li>
              ))}
              {trip.fullPaymentDueDate && (
                <li className="flex justify-between gap-3 py-2">
                  <span>Full payment due · by {formatDate(trip.fullPaymentDueDate)}</span>
                  <span className="font-semibold">{money(trip.totalPrice)}</span>
                </li>
              )}
            </ul>
          </Section>
        )}

        {trip.bank && (
          <Section title="How to pay">
            <p className="mb-2 text-xs text-ink-500">After you accept, we will send a payment link. You can also pay by bank transfer or UPI:</p>
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {(
                [
                  ["Account name", trip.bank.beneficiary],
                  ["Bank", trip.bank.bankName],
                  ["Account no.", trip.bank.accountNo],
                  ["IFSC", trip.bank.ifsc],
                  ["UPI", trip.bank.upiId],
                ] as const
              )
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3 sm:block">
                    <dt className="text-xs text-ink-500">{k}</dt>
                    <dd className="font-medium break-all select-all">{v}</dd>
                  </div>
                ))}
            </dl>
          </Section>
        )}

        {trip.notes && (
          <Section title="Notes">
            <p className="text-sm whitespace-pre-line text-ink-700">{trip.notes}</p>
          </Section>
        )}
        {trip.terms && (
          <Section title="Terms &amp; conditions">
            <div className="space-y-2 text-xs text-ink-500">
              {trip.terms
                .split("\n")
                .map((l) => l.trim())
                .filter(Boolean)
                .map((line, i) => (
                  <p key={i} className={/^d+.s+S/.test(line) && line.length < 70 ? "mt-3 text-sm font-semibold text-ink-900 first:mt-0" : undefined}>
                    {line}
                  </p>
                ))}
            </div>
          </Section>
        )}

        {open && <Answer token={token} trip={trip} onDone={refresh} />}

        <footer className="pb-6 text-center text-xs text-ink-500">
          <p className="font-semibold text-ink-700">{trip.company.name}</p>
          {trip.company.address && <p className="mt-0.5 whitespace-pre-line">{trip.company.address}</p>}
          {trip.company.phones.length > 0 && <p className="mt-1">{trip.company.phones.join(" · ")}</p>}
          {trip.company.email && <p>{trip.company.email}</p>}
          {trip.company.gstin && <p>GSTIN {trip.company.gstin}</p>}
        </footer>
      </main>
    </div>
  );
}

type Mode = "accept" | "changes" | "decline";

/** The three answers: accept (typed name and a tick), ask for changes, or decline. */
function Answer({ token, trip, onDone }: { token: string; trip: PublicItinerary; onDone: () => Promise<unknown> }) {
  const [mode, setMode] = useState<Mode>("accept");
  const [name, setName] = useState(trip.customerName ?? "");
  const [agree, setAgree] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (mode === "accept") await publicApi.post(`/itineraries/${token}/accept`, { name, agree });
      else if (mode === "changes") await publicApi.post(`/itineraries/${token}/changes`, { message: text });
      else await publicApi.post(`/itineraries/${token}/decline`, { reason: text });
      await onDone();
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const ready = mode === "accept" ? name.trim().length >= 2 && agree : mode === "changes" ? text.trim().length >= 5 : true;
  const tabs: [Mode, string][] = [
    ["accept", "Accept"],
    ["changes", "Ask for changes"],
    ["decline", "Not for me"],
  ];

  return (
    <Section className="print:hidden">
      <h2 className="text-base font-semibold">Happy with this plan?</h2>
      <div role="tablist" className="mt-3 flex gap-1 rounded-xl bg-surface p-1">
        {tabs.map(([value, label]) => (
          <button key={value} role="tab" aria-selected={mode === value} type="button" onClick={() => { setMode(value); setProblem(null); }} className={cn("flex-1 rounded-lg px-2 py-2 text-sm font-semibold", mode === value ? "bg-white shadow-sm" : "text-ink-500 hover:text-ink-900")}>
            {label}
          </button>
        ))}
      </div>

      {mode === "accept" && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-ink-500">Accepting lets our team know to go ahead. You won't be charged until you pay a payment link we send you.</p>
          <input aria-label="Your full name" placeholder="Type your full name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} autoComplete="name" />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-plum-600" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>I accept this proposal, its price of {formatMoney(trip.totalPrice, trip.currency)} and its terms &amp; conditions.</span>
          </label>
        </div>
      )}
      {mode === "changes" && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-ink-500">Tell us what you would like different (dates, hotels, budget). We will send you an updated plan.</p>
          <textarea aria-label="What would you like changed?" rows={4} value={text} onChange={(e) => setText(e.target.value)} className={inputClass} />
        </div>
      )}
      {mode === "decline" && (
        <div className="mt-4 space-y-3">
          <p className="text-sm text-ink-500">Sorry this one isn't right. If you tell us why, we can do better next time (optional).</p>
          <textarea aria-label="Why not? (optional)" rows={3} value={text} onChange={(e) => setText(e.target.value)} className={inputClass} />
        </div>
      )}

      {problem && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {problem}
        </p>
      )}
      <Button className="mt-4 w-full sm:w-auto" variant={mode === "decline" ? "secondary" : "primary"} onClick={() => void submit()} disabled={!ready} loading={busy}>
        {mode === "accept" ? "Accept proposal" : mode === "changes" ? "Send my request" : "Decline proposal"}
      </Button>
    </Section>
  );
}
