import { TRAVELLER_DOCUMENT_ACCEPT, type PublicUploadChecklist, type PublicUploadLink } from "@mashkoor/shared";
import { CheckCircle2, ShieldCheck, ShieldAlert, Upload } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router";
import { BrandName } from "@/core/ui/BrandName";
import { Button } from "@/core/ui/Button";
import { inputClass } from "@/core/ui/form";
import { Spinner } from "@/core/ui/Spinner";

type Failure = Error & { status?: number; code?: string };

/** One request to the upload link's API, with the session header once there is one. */
async function call<T>(token: string, path: string, init: RequestInit & { session?: string } = {}): Promise<T> {
  const { session, ...rest } = init;
  const res = await fetch(`/api/v1/public/document-links/${token}${path}`, { ...rest, headers: { Accept: "application/json", ...(rest.body && typeof rest.body === "string" ? { "Content-Type": "application/json" } : {}), ...(session ? { "x-upload-session": session } : {}) } });
  const json = (await res.json().catch(() => ({}))) as { message?: string; code?: string };
  if (!res.ok) throw Object.assign(new Error(json.message ?? "Something went wrong. Please try again."), { status: res.status, code: json.code }) as Failure;
  return json as T;
}

const STATUS_TEXT = { REQUESTED: "Needed", UPLOADED: "Received, being checked", APPROVED: "Approved", REJECTED: "Please send again", EXPIRED: "Please send a newer one" } as const;

/** `/u/:token` — a customer's page for sending the documents we asked for. Upload only; nothing already sent is shown. */
export function DocumentUploadPage() {
  const { token = "" } = useParams();
  const [link, setLink] = useState<PublicUploadLink | null>(null);
  const [session, setSession] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<PublicUploadChecklist | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    call<PublicUploadLink>(token, "").then(setLink).catch(() => setFailed(true));
  }, [token]);

  const load = useCallback(async (s: string) => {
    try {
      setChecklist(await call<PublicUploadChecklist>(token, "/checklist", { session: s }));
    } catch (e) {
      if ((e as Failure).status === 401) setSession(null);
      else throw e;
    }
  }, [token]);

  useEffect(() => {
    if (session) void load(session);
  }, [session, load]);

  return (
    <div className="min-h-dvh bg-surface">
      <header className="relative overflow-hidden bg-plum-950 px-4 py-5 text-white">
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-gradient-to-r from-gold-400 via-gold-300 to-gold-400" aria-hidden />
        <div className="mx-auto max-w-xl">
          <BrandName tone="onDark" size="md" />
        </div>
      </header>
      <main className="mx-auto max-w-xl space-y-4 px-4 py-6">
        {failed || (link && !link.available) ? (
          <Notice icon="alert" title="This link isn't working" text={link?.reason === "expired" ? "It has expired. Please ask our team for a new one." : "It may have been replaced or stopped. Please ask our team for a new one."} />
        ) : !link ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : !session ? (
          <Verify token={token} link={link} onDone={setSession} />
        ) : checklist ? (
          <Checklist token={token} session={session} data={checklist} reload={() => load(session)} onExpired={() => setSession(null)} />
        ) : (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        )}
        <p className="flex items-center justify-center gap-1.5 text-center text-xs text-ink-500">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> Your files are encrypted and seen only by our travel team.
        </p>
      </main>
    </div>
  );
}

function Notice({ icon, title, text }: { icon: "alert" | "ok"; title: string; text: string }) {
  const Icon = icon === "ok" ? CheckCircle2 : ShieldAlert;
  return (
    <section className="rounded-2xl border border-line bg-white p-6 text-center">
      <Icon className={`mx-auto h-10 w-10 ${icon === "ok" ? "text-emerald-600" : "text-red-500"}`} aria-hidden />
      <h1 className="mt-3 text-lg font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-ink-500">{text}</p>
    </section>
  );
}

function Verify({ token, link, onDone }: { token: string; link: PublicUploadLink; onDone: (session: string) => void }) {
  const [sent, setSent] = useState(link.verifyMode === "PIN");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Asking again within a minute is not a failure: the earlier code still works, so carry on to the box for it. */
  const askForCode = async () => {
    try {
      await call(token, "/code", { method: "POST" });
      setSent(true);
    } catch (e) {
      if ((e as Failure).status === 429 && /just sent/i.test((e as Error).message)) {
        setSent(true);
        setProblem("A code was sent a moment ago. Enter it below.");
      } else throw e;
    }
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-line bg-white p-6">
      <h1 className="text-lg font-semibold">Send your documents</h1>
      <p className="mt-1 text-sm text-ink-500">{link.companyName} needs a few documents for your trip.</p>
      {!sent ? (
        <div className="mt-5">
          <p className="text-sm text-ink-700">To make sure this is you, we will email a 6-digit code to {link.maskedEmail ?? "the address we have for you"}.</p>
          <Button className="mt-4 w-full" loading={busy} onClick={() => void run(askForCode)}>
            Email me a code
          </Button>
        </div>
      ) : (
        <form className="mt-5 space-y-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await call<{ session: string }>(token, "/verify", { method: "POST", body: JSON.stringify({ code }) }); onDone(r.session); }); }}>
          <label className="block text-sm font-semibold text-ink-700">
            {link.verifyMode === "PIN" ? "PIN from our team" : "6-digit code from your email"}
            <input aria-label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className={`${inputClass} mt-1 text-center text-xl tracking-[0.5em]`} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          </label>
          <Button type="submit" className="w-full" loading={busy} disabled={code.length !== 6}>
            Continue
          </Button>
          {link.verifyMode === "EMAIL" && (
            <button type="button" className="w-full text-center text-sm text-plum-700 hover:underline" onClick={() => void run(askForCode)}>
              Send the code again
            </button>
          )}
        </form>
      )}
      {problem && <p role="alert" className="mt-3 text-sm text-red-700">{problem}</p>}
    </section>
  );
}

function Checklist({ token, session, data, reload, onExpired }: { token: string; session: string; data: PublicUploadChecklist; reload: () => Promise<void>; onExpired: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const [expiry, setExpiry] = useState<Record<string, string>>({});
  const needsDate = (label: string) => /passport|visa/i.test(label);

  const send = async (id: string, label: string, file: File) => {
    setBusy(id);
    setProblem(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const q = new URLSearchParams({ itemId: id, ...(expiry[id] ? { expiresOn: expiry[id]! } : {}) });
      const res = await fetch(`/api/v1/public/document-links/${token}/upload?${q}`, { method: "POST", headers: { "x-upload-session": session }, body });
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      if (res.status === 401) return onExpired();
      if (!res.ok) throw new Error(json.message ?? `Could not send ${label}`);
      await reload();
    } catch (e) {
      setProblem({ id, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const open = data.travellers.flatMap((t) => t.items).filter((i) => i.required && i.canUpload).length;
  return (
    <>
      <section className="rounded-2xl border border-line bg-white p-5">
        <h1 className="text-lg font-semibold">Your documents</h1>
        <p className="mt-1 text-sm text-ink-500">
          {open === 0 ? "Everything we asked for has been received. Thank you!" : `${open} still needed${data.dueDate ? `, please by ${new Date(data.dueDate).toLocaleDateString("en-IN", { day: "numeric", month: "long" })}` : ""}.`} A clear photo or a PDF is fine.
        </p>
      </section>
      {data.travellers.map((t) => (
        <section key={t.id} className="rounded-2xl border border-line bg-white p-5">
          <h2 className="text-base font-semibold">{t.name}</h2>
          <ul className="mt-2 divide-y divide-line">
            {t.items.map((i) => (
              <li key={i.id} className="py-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <span>
                    <span className="font-medium">{i.label}</span>
                    {!i.required && <span className="text-xs text-ink-500"> (optional)</span>}
                    <span className={`block text-xs ${i.status === "REJECTED" || i.status === "EXPIRED" ? "text-red-700" : i.status === "APPROVED" ? "text-emerald-700" : "text-ink-500"}`}>
                      {STATUS_TEXT[i.status]}
                      {i.rejectReason && `: ${i.rejectReason}`}
                    </span>
                  </span>
                  {i.canUpload && (
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-plum-600 px-3 py-2 text-sm font-semibold text-white hover:bg-plum-700 has-[:disabled]:opacity-60">
                      <Upload className="h-4 w-4" aria-hidden /> {busy === i.id ? "Sending…" : "Choose file"}
                      <input type="file" className="sr-only" accept={TRAVELLER_DOCUMENT_ACCEPT} disabled={busy !== null || (needsDate(i.label) && !expiry[i.id])} aria-label={`File for ${i.label}, ${t.name}`} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void send(i.id, i.label, f); }} />
                    </label>
                  )}
                </div>
                {i.canUpload && needsDate(i.label) && (
                  <label className="mt-2 block text-xs font-semibold text-ink-700">
                    Valid until (needed before you can choose the file)
                    <input type="date" className={`${inputClass} mt-1`} value={expiry[i.id] ?? ""} onChange={(e) => setExpiry({ ...expiry, [i.id]: e.target.value })} />
                  </label>
                )}
                {problem?.id === i.id && <p role="alert" className="mt-2 text-sm text-red-700">{problem.text}</p>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
