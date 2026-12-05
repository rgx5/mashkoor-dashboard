import { RAZORPAY_KEY_ID_PATTERN, type GatewayTestResult } from "@mashkoor/shared";
import { CheckCircle2, Copy, Plug, Save, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatDateTime } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { TextField } from "@/core/ui/form";
import { Badge, Card, PageHeader } from "@/core/ui/layout";
import { Spinner } from "@/core/ui/Spinner";
import { useGatewaySettings, useSaveGateway, useTestGateway } from "../api";

const ACTIVE_LABEL = { razorpay: "Razorpay", mock: "the test gateway (no real money)" } as const;

/** Connect Razorpay: keys are stored encrypted on the server, and "Test connection" proves they work before a customer tries. */
export function GatewayPage() {
  const { data, isLoading } = useGatewaySettings();
  const save = useSaveGateway();
  const test = useTestGateway();
  const [form, setForm] = useState({ keyId: "", keySecret: "", webhookSecret: "", enabled: true });
  const [result, setResult] = useState<GatewayTestResult | null>(null);

  useEffect(() => {
    if (data) setForm({ keyId: data.razorpay.keyId ?? "", keySecret: "", webhookSecret: "", enabled: data.razorpay.keyId ? data.razorpay.enabled : true });
  }, [data]);

  if (isLoading || !data)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );

  const rz = data.razorpay;
  const set = (changes: Partial<typeof form>) => setForm((f) => ({ ...f, ...changes }));
  const keyIdOk = RAZORPAY_KEY_ID_PATTERN.test(form.keyId);
  const needsSecret = !rz.hasKeySecret || form.keyId !== rz.keyId;
  const canSave = keyIdOk && (!needsSecret || form.keySecret.trim().length >= 10);
  const isLocal = /localhost|127\.0\.0\.1/.test(data.webhookUrl);

  const submit = async () => {
    try {
      await save.mutateAsync(form);
      setResult(null);
      set({ keySecret: "", webhookSecret: "" });
      toast.success("Razorpay settings saved. Now test the connection.");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const runTest = async () => {
    try {
      setResult(await test.mutateAsync());
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const status = !rz.keyId ? { tone: "neutral" as const, label: "Not connected" } : !rz.enabled ? { tone: "amber" as const, label: "Switched off" } : { tone: rz.mode === "live" ? ("green" as const) : ("plum" as const), label: `Connected · ${rz.mode} mode` };

  return (
    <>
      <PageHeader title="Payment gateway" description="Let customers pay by UPI, card or net banking from a payment link. The money goes straight to your Razorpay account." />
      <div className="space-y-4">
        <Card className="flex flex-wrap items-center gap-3 p-5">
          <Plug className="h-5 w-5 text-plum-600" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              Razorpay <Badge tone={status.tone}>{status.label}</Badge>
            </p>
            <p className="text-xs text-ink-500">
              Customers currently pay through {data.active ? ACTIVE_LABEL[data.active] : "nothing — payments are recorded by hand"}.
              {rz.verifiedAt ? ` Keys verified ${formatDateTime(rz.verifiedAt)}.` : rz.keyId ? " Keys not tested yet." : ""}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void runTest()} loading={test.isPending} disabled={!rz.keyId}>
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Test connection
          </Button>
        </Card>

        {result && (
          <p role="status" className={result.ok ? "flex gap-2 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700" : "flex gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700"}>
            {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />} {result.message}
          </p>
        )}

        {rz.source === "env" && (
          <p className="flex gap-2 rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> These keys come from the server's settings file. Saving here replaces them.
          </p>
        )}

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <h2 className="text-base font-semibold">Your Razorpay keys</h2>
            <p className="text-xs text-ink-500">Razorpay Dashboard → Account &amp; Settings → API keys. Use <strong>test</strong> keys first; switch to live keys when you're ready. Secrets are stored encrypted and never shown again.</p>
          </div>
          <TextField label="Key ID" placeholder="rzp_test_…" value={form.keyId} onChange={(e) => set({ keyId: e.target.value.trim() })} error={form.keyId && !keyIdOk ? "It starts with rzp_test_ or rzp_live_" : undefined} />
          <TextField
            label="Key secret"
            type="password"
            autoComplete="off"
            placeholder={needsSecret ? "" : "Saved — leave blank to keep"}
            hint={needsSecret ? "Required" : undefined}
            value={form.keySecret}
            onChange={(e) => set({ keySecret: e.target.value })}
          />
          <TextField
            label="Webhook secret"
            type="password"
            autoComplete="off"
            placeholder={rz.hasWebhookSecret && form.keyId === rz.keyId ? "Saved — leave blank to keep" : ""}
            hint="The secret you set on the webhook below"
            value={form.webhookSecret}
            onChange={(e) => set({ webhookSecret: e.target.value })}
          />
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-plum-600" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Accept online payments
          </label>
          <div className="flex justify-end sm:col-span-2">
            <Button onClick={() => void submit()} loading={save.isPending} disabled={!canSave}>
              <Save className="h-4 w-4" aria-hidden /> Save
            </Button>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-base font-semibold">Set up the webhook</h2>
          <p className="mb-3 text-xs text-ink-500">A webhook is how Razorpay tells us a payment succeeded, so the booking is marked paid within seconds.</p>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-700">
            <li>In Razorpay go to <strong>Account &amp; Settings → Webhooks → Add new webhook</strong>.</li>
            <li>
              Paste this as the webhook URL:
              <span className="mt-1 flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 font-mono text-xs break-all">
                <span className="min-w-0 flex-1">{data.webhookUrl}</span>
                <button
                  type="button"
                  className="shrink-0 rounded p-1 text-ink-500 hover:bg-white hover:text-ink-900"
                  aria-label="Copy webhook URL"
                  onClick={() => void navigator.clipboard.writeText(data.webhookUrl).then(() => toast.success("Webhook URL copied"))}
                >
                  <Copy className="h-4 w-4" aria-hidden />
                </button>
              </span>
            </li>
            <li>Choose a secret (any long random text), enter it there, and paste the same secret above as the <strong>Webhook secret</strong>.</li>
            <li>
              Tick the events <code>payment.captured</code> and <code>payment.failed</code>.
            </li>
            <li>
              Under <strong>Settings → Payment capture</strong> make sure payments are captured <strong>automatically</strong>.
            </li>
          </ol>
          {isLocal && (
            <p className="mt-3 flex gap-2 rounded-lg bg-gold-50 px-3 py-2 text-xs text-gold-700">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> This address only works on this computer, so Razorpay can't reach it. Payments are still recorded when the customer returns to the payment page, and by a regular check with Razorpay; the webhook adds instant confirmation once the app is online.
            </p>
          )}
        </Card>
      </div>
    </>
  );
}
