import { CASHFREE_MODES, type GatewayTestResult } from "@mashkoor/shared";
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

const ACTIVE_LABEL = { cashfree: "Cashfree", mock: "the test gateway (no real money)" } as const;

/** Connect Cashfree: keys are stored encrypted on the server, and "Test connection" proves they work before a customer tries. */
export function GatewayPage() {
  const { data, isLoading } = useGatewaySettings();
  const save = useSaveGateway();
  const test = useTestGateway();
  const [form, setForm] = useState<{ appId: string; secretKey: string; mode: (typeof CASHFREE_MODES)[number]; enabled: boolean }>({ appId: "", secretKey: "", mode: "sandbox", enabled: true });
  const [result, setResult] = useState<GatewayTestResult | null>(null);

  useEffect(() => {
    if (data) setForm({ appId: data.cashfree.appId ?? "", secretKey: "", mode: data.cashfree.mode ?? "sandbox", enabled: data.cashfree.appId ? data.cashfree.enabled : true });
  }, [data]);

  if (isLoading || !data)
    return (
      <div className="flex justify-center py-20">
        <Spinner />
      </div>
    );

  const cf = data.cashfree;
  const set = (changes: Partial<typeof form>) => setForm((f) => ({ ...f, ...changes }));
  const appIdOk = /^[A-Za-z0-9_]{6,60}$/.test(form.appId);
  const needsSecret = !cf.hasSecretKey || form.appId !== cf.appId;
  const canSave = appIdOk && (!needsSecret || form.secretKey.trim().length >= 10);
  const isLocal = /localhost|127\.0\.0\.1/.test(data.webhookUrl);

  const submit = async () => {
    try {
      await save.mutateAsync(form);
      setResult(null);
      set({ secretKey: "" });
      toast.success("Cashfree settings saved. Now test the connection.");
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

  const status = !cf.appId ? { tone: "neutral" as const, label: "Not connected" } : !cf.enabled ? { tone: "amber" as const, label: "Switched off" } : { tone: cf.mode === "production" ? ("green" as const) : ("plum" as const), label: `Connected · ${cf.mode === "production" ? "live" : "test"} mode` };

  return (
    <>
      <PageHeader title="Payment gateway" description="Let customers pay by UPI, card or net banking from a payment link. The money goes straight to your Cashfree account." />
      <div className="space-y-4">
        <Card className="flex flex-wrap items-center gap-3 p-5">
          <Plug className="h-5 w-5 text-plum-600" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              Cashfree <Badge tone={status.tone}>{status.label}</Badge>
            </p>
            <p className="text-xs text-ink-500">
              Customers currently pay through {data.active ? ACTIVE_LABEL[data.active] : "nothing — payments are recorded by hand"}.
              {cf.verifiedAt ? ` Keys verified ${formatDateTime(cf.verifiedAt)}.` : cf.appId ? " Keys not tested yet." : ""}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void runTest()} loading={test.isPending} disabled={!cf.appId}>
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Test connection
          </Button>
        </Card>

        {result && (
          <p role="status" className={result.ok ? "flex gap-2 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700" : "flex gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700"}>
            {result.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> : <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />} {result.message}
          </p>
        )}

        {cf.source === "env" && (
          <p className="flex gap-2 rounded-lg bg-gold-50 px-4 py-3 text-sm text-gold-700">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> These keys come from the server's settings file. Saving here replaces them.
          </p>
        )}

        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <h2 className="text-base font-semibold">Your Cashfree keys</h2>
            <p className="text-xs text-ink-500">Cashfree Merchant Dashboard → Developers → API Keys. Use <strong>test</strong> keys with Test mode first; switch to live keys and Live mode when you're ready. The secret key is stored encrypted and never shown again.</p>
          </div>
          <TextField label="App ID" placeholder="TEST10…" value={form.appId} onChange={(e) => set({ appId: e.target.value.trim() })} error={form.appId && !appIdOk ? "Copy the App ID exactly as Cashfree shows it" : undefined} />
          <TextField
            label="Secret key"
            type="password"
            autoComplete="off"
            placeholder={needsSecret ? "" : "Saved — leave blank to keep"}
            hint={needsSecret ? "Required" : undefined}
            value={form.secretKey}
            onChange={(e) => set({ secretKey: e.target.value })}
          />
          <label className="block text-sm">
            <span className="mb-1 block font-medium">Mode</span>
            <select className="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm" value={form.mode} onChange={(e) => set({ mode: e.target.value as typeof form.mode })}>
              <option value="sandbox">Test (sandbox keys)</option>
              <option value="production">Live (production keys)</option>
            </select>
            <span className="mt-1 block text-xs text-ink-500">Test keys only work in Test mode, live keys only in Live mode.</span>
          </label>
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
          <p className="mb-3 text-xs text-ink-500">A webhook is how Cashfree tells us a payment succeeded, so the booking is marked paid within seconds. It is checked with your secret key, so there is nothing else to copy.</p>
          <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-700">
            <li>In Cashfree go to <strong>Developers → Webhooks → Add webhook endpoint</strong> (in Test or Live mode to match the keys above).</li>
            <li>
              Paste this as the endpoint URL (it must be an https address):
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
            <li>
              Choose webhook version <code>2023-08-01</code> and tick <strong>Payment Success</strong>, <strong>Payment Failed</strong> and <strong>Refund Status</strong>.
            </li>
            <li>
              Under <strong>Developers → Whitelisted domains</strong>, add the address customers open payment links on, or Cashfree's payment window won't open.
            </li>
          </ol>
          {isLocal && (
            <p className="mt-3 flex gap-2 rounded-lg bg-gold-50 px-3 py-2 text-xs text-gold-700">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> This address only works on this computer, so Cashfree can't reach it. Payments are still recorded when the customer returns to the payment page, and by a regular check with Cashfree; the webhook adds instant confirmation once the app is online.
            </p>
          )}
        </Card>
      </div>
    </>
  );
}
