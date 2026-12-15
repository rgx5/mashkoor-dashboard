import { UPLOAD_LINK_VALID_DAYS, type UploadLinkInfo, type UploadVerifyMode } from "@mashkoor/shared";
import { Copy, Link2, Mail, MessageCircle, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { errorMessage, withToast } from "@/core/api/errors";
import { formatDate } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { Dialog } from "@/core/ui/Dialog";
import { inputClass } from "@/core/ui/form";
import { useCreateUploadLink, useEmailUploadLink, useRevokeUploadLink, useUploadLink } from "./api";
import { confirmAction } from "@/core/ui/ask";

const waLink = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`;

/** Make, copy, send or stop the link a customer uses to upload their own documents. */
export function UploadLinkSection({ bookingId, hasList }: { bookingId: string; hasList: boolean }) {
  const { data } = useUploadLink(bookingId);
  const revoke = useRevokeUploadLink();
  const email = useEmailUploadLink();
  const [making, setMaking] = useState(false);
  const [fresh, setFresh] = useState<UploadLinkInfo | null>(null);
  if (!hasList) return null;

  const live = data?.exists && !data.revoked && !data.expired ? data : null;
  const copy = (url: string) => void navigator.clipboard.writeText(url).then(() => toast.success("Link copied"));

  return (
    <div className="mt-4 rounded-xl border border-line bg-surface/60 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-semibold text-ink-900">
          <Link2 className="h-4 w-4 text-plum-600" aria-hidden /> Customer upload link
        </span>
        <Button size="sm" variant="secondary" onClick={() => setMaking(true)}>
          {live ? "Make a new link" : "Make a link"}
        </Button>
      </div>
      {live ? (
        <div className="mt-2 space-y-2">
          <p className="text-ink-500">
            Open until {formatDate(live.expiresAt)} · {live.verifyMode === "EMAIL" ? `code sent to ${live.customerEmail ?? "the customer's email"}` : "PIN"}
            {live.lastUsedAt && ` · last used ${formatDate(live.lastUsedAt)}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => copy(live.url!)}>
              <Copy className="h-4 w-4" aria-hidden /> Copy
            </Button>
            <a href={waLink(`Please upload your documents here: ${live.url}`)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-semibold hover:bg-surface">
              <MessageCircle className="h-4 w-4" aria-hidden /> WhatsApp
            </a>
            {live.customerEmail && (
              <Button size="sm" variant="secondary" loading={email.isPending} onClick={() => void email.mutateAsync(bookingId).then((r) => (r.sent ? toast.success("Emailed to the customer") : toast.error(r.reason ?? "Not sent"))).catch((e) => toast.error(errorMessage(e)))}>
                <Mail className="h-4 w-4" aria-hidden /> Email
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={async () => (await confirmAction("Stop this link? Anyone holding it can no longer upload.")) && void withToast(revoke.mutateAsync(bookingId), "Link stopped")}>
              <Trash2 className="h-4 w-4 text-red-600" aria-hidden /> Stop it
            </Button>
          </div>
        </div>
      ) : (
        <p className="mt-1 text-ink-500">{data?.exists ? "The last link has ended." : "Let the customer send their own documents from their phone."}</p>
      )}
      {making && <MakeDialog bookingId={bookingId} email={data?.customerEmail ?? null} onClose={() => setMaking(false)} onMade={setFresh} />}
      {fresh && (
        <Dialog open onClose={() => setFresh(null)} title="Link ready" description="Share it with the customer. Replacing a link stops the old one.">
          <div className="space-y-3">
            <input readOnly aria-label="Upload link" className={inputClass} value={fresh.url ?? ""} onFocus={(e) => e.currentTarget.select()} />
            {fresh.pin && (
              <p className="rounded-lg bg-gold-50 px-3 py-2 text-sm text-gold-700">
                PIN: <strong className="tracking-widest">{fresh.pin}</strong>. It is shown only now. Give it to the customer separately from the link, for example by phone.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => copy(fresh.url!)}>
                Copy link
              </Button>
              <Button onClick={() => setFresh(null)}>Done</Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function MakeDialog({ bookingId, email, onClose, onMade }: { bookingId: string; email: string | null; onClose: () => void; onMade: (info: UploadLinkInfo) => void }) {
  const create = useCreateUploadLink();
  const [days, setDays] = useState<number>(7);
  const [mode, setMode] = useState<UploadVerifyMode>(email ? "EMAIL" : "PIN");
  const submit = async () => {
    try {
      onMade(await create.mutateAsync({ bookingId, input: { validForDays: days, verifyMode: mode } }));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Dialog open onClose={onClose} title="Make an upload link" description="The customer opens it on their phone and sends files. They can't see anything already sent.">
      <div className="space-y-4">
        <label className="block text-sm font-semibold text-ink-700">
          Open for
          <select aria-label="Open for" className={`${inputClass} mt-1`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {UPLOAD_LINK_VALID_DAYS.map((d) => (
              <option key={d} value={d}>
                {d} days
              </option>
            ))}
          </select>
        </label>
        <fieldset className="space-y-2 text-sm">
          <legend className="font-semibold text-ink-700">Proving it is them</legend>
          <label className="flex items-start gap-2">
            <input type="radio" name="mode" className="mt-1 accent-plum-600" checked={mode === "EMAIL"} disabled={!email} onChange={() => setMode("EMAIL")} />
            <span>
              A code emailed to {email ?? "the customer"}
              {!email && <span className="block text-xs text-red-600">This customer has no email address.</span>}
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="mode" className="mt-1 accent-plum-600" checked={mode === "PIN"} onChange={() => setMode("PIN")} />
            <span>A PIN you give them by phone</span>
          </label>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} loading={create.isPending}>
            Make link
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
