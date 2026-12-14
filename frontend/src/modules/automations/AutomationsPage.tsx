import { AUTOMATION_RULE_KEYS, AUTOMATION_RULES, type AutomationOption, type AutomationOutcomeValue, type AutomationOverview, type AutomationRuleState, type AutomationRunDetail } from "@mashkoor/shared";
import { CircleCheck, Clock, Eye, Loader2, Pause, Play, Power, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { formatDateTime } from "@/core/format";
import { Button } from "@/core/ui/Button";
import { cn } from "@/core/ui/cn";
import { Dialog } from "@/core/ui/Dialog";
import { Field, inputClass } from "@/core/ui/form";
import { Badge, Card, PageHeader } from "@/core/ui/layout";
import { Spinner } from "@/core/ui/Spinner";
import { useAutomationActions, useAutomationRun, useAutomationRuns, useAutomations, usePreviewAutomation, useRunAutomation, useSaveAutomationControl, useSaveAutomationRule } from "./api";

type Tab = "rules" | "history" | "log";

const OUTCOME: Record<AutomationOutcomeValue, { label: string; tone: "green" | "plum" | "amber" | "red" | "neutral" }> = {
  SENT: { label: "Sent", tone: "green" },
  TASK: { label: "Task created", tone: "green" },
  SKIPPED: { label: "Skipped", tone: "neutral" },
  FAILED: { label: "Failed", tone: "red" },
  WOULD_ACT: { label: "Would do", tone: "plum" },
};
const STATE: Record<AutomationRuleState["scheduleState"], { label: string; tone: "green" | "amber" | "neutral" | "plum"; help: string }> = {
  off: { label: "Off", tone: "neutral", help: "Switched off. It never runs by itself." },
  master_off: { label: "Master switch off", tone: "amber", help: "This rule is on, but the master switch is off, so nothing runs." },
  paused: { label: "Paused", tone: "amber", help: "Everything is paused." },
  waiting_hours: { label: "Waiting for sending hours", tone: "plum", help: "It messages customers, so it only runs during the sending hours." },
  active: { label: "Active", tone: "green", help: "Checked on every pass of the scheduler." },
};
const TRIGGER_LABEL = { SCHEDULE: "Scheduler", MANUAL: "Run by hand", PREVIEW: "Preview" } as const;
const ago = (iso: string | null) => (iso ? formatDateTime(iso) : "Never");

/** Administration → Automations: every automation, its switch and options, when it ran and what it did. Nothing runs until it is switched on here. */
export function AutomationsPage() {
  const { data, isLoading, error } = useAutomations();
  const [tab, setTab] = useState<Tab>("rules");
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [shown, setShown] = useState<AutomationRunDetail | null>(null);

  if (isLoading) return <div className="flex justify-center py-20"><Spinner /></div>;
  if (error || !data) return <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{errorMessage(error, "Couldn't load the automations.")}</p>;

  return (
    <>
      <PageHeader title="Automations" description="Reminders and follow-ups that run by themselves. Everything starts off: you choose what runs, when, and for whom." />
      <div className="space-y-4">
        <ControlBar data={data} />
        <div role="tablist" className="flex gap-1 rounded-xl bg-surface p-1">
          {([["rules", "Automations"], ["history", "Run history"], ["log", "Activity log"]] as [Tab, string][]).map(([value, label]) => (
            <button key={value} role="tab" aria-selected={tab === value} type="button" onClick={() => setTab(value)} className={cn("flex-1 rounded-lg px-3 py-2 text-sm font-semibold", tab === value ? "bg-white shadow-sm" : "text-ink-500 hover:text-ink-900")}>
              {label}
            </button>
          ))}
        </div>
        {tab === "rules" && (
          <div className="space-y-4">
            {data.rules.map((rule) => <RuleCard key={rule.def.key} rule={rule} control={data.control} onResult={setShown} />)}
          </div>
        )}
        {tab === "history" && <History onOpen={setOpenRun} />}
        {tab === "log" && <ActivityLog />}
      </div>
      {openRun && <RunDialog id={openRun} onClose={() => setOpenRun(null)} />}
      {shown && <RunResult run={shown} onClose={() => setShown(null)} />}
    </>
  );
}

/** The master switch, the pause, what the scheduler is doing, and the limits that apply to every rule. */
function ControlBar({ data }: { data: AutomationOverview }) {
  const save = useSaveAutomationControl();
  const { control, scheduler } = data;
  const [from, setFrom] = useState(String(control.sendFromHour));
  const [until, setUntil] = useState(String(control.sendUntilHour));
  const [cap, setCap] = useState(String(control.customerDailyCap));
  useEffect(() => {
    setFrom(String(control.sendFromHour));
    setUntil(String(control.sendUntilHour));
    setCap(String(control.customerDailyCap));
  }, [control.sendFromHour, control.sendUntilHour, control.customerDailyCap]);

  const update = async (changes: Partial<typeof control>, message: string) => {
    try {
      await save.mutateAsync({ ...control, ...changes });
      toast.success(message);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const limits = { sendFromHour: Number(from), sendUntilHour: Number(until), customerDailyCap: Number(cap) };
  const limitsOk = Number.isInteger(limits.sendFromHour) && Number.isInteger(limits.sendUntilHour) && Number.isInteger(limits.customerDailyCap) && limits.sendFromHour >= 0 && limits.sendUntilHour <= 24 && limits.sendUntilHour > limits.sendFromHour && limits.customerDailyCap >= 1 && limits.customerDailyCap <= 10;
  const changed = limits.sendFromHour !== control.sendFromHour || limits.sendUntilHour !== control.sendUntilHour || limits.customerDailyCap !== control.customerDailyCap;
  const running = data.rules.filter((r) => r.running);
  const status = !control.masterEnabled ? { tone: "neutral" as const, label: "Automations are OFF" } : control.paused ? { tone: "amber" as const, label: "Paused" } : { tone: "green" as const, label: "Automations are ON" };

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Power className={cn("h-5 w-5", control.masterEnabled ? "text-emerald-600" : "text-ink-500")} aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">Master switch <Badge tone={status.tone}>{status.label}</Badge></p>
          <p className="text-xs text-ink-500">With this off nothing runs, by the scheduler or by hand (a preview still works). Each rule also has its own switch.</p>
        </div>
        <Button variant={control.masterEnabled ? "secondary" : "primary"} size="sm" loading={save.isPending} onClick={() => void update({ masterEnabled: !control.masterEnabled, paused: false }, control.masterEnabled ? "Automations switched off" : "Automations switched on")}>
          {control.masterEnabled ? "Switch off" : "Switch on"}
        </Button>
        {control.masterEnabled && (
          <Button variant="secondary" size="sm" loading={save.isPending} onClick={() => void update({ paused: !control.paused }, control.paused ? "Resumed" : "Paused: nothing will run until you resume")}>
            {control.paused ? <><Play className="h-4 w-4" aria-hidden /> Resume</> : <><Pause className="h-4 w-4" aria-hidden /> Pause everything</>}
          </Button>
        )}
      </div>

      <dl className="grid gap-3 rounded-lg bg-surface p-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-xs text-ink-500">Scheduler</dt><dd className="font-semibold">Checks every {scheduler.intervalMinutes} minutes</dd></div>
        <div><dt className="text-xs text-ink-500">Last check</dt><dd className="font-semibold">{ago(scheduler.lastPassAt)}</dd></div>
        <div><dt className="text-xs text-ink-500">Next check</dt><dd className="font-semibold">{scheduler.nextPassAt ? formatDateTime(scheduler.nextPassAt) : "Soon after the server starts"}</dd></div>
        <div>
          <dt className="text-xs text-ink-500">Right now</dt>
          <dd className="flex items-center gap-1.5 font-semibold">
            {running.length > 0 ? <><Loader2 className="h-4 w-4 animate-spin text-plum-600" aria-hidden /> Running {running.map((r) => r.def.title).join(", ")}</> : <>Idle · {scheduler.nowIst} IST · {scheduler.inSendingHours ? "customers can be messaged" : "outside sending hours"}</>}
          </dd>
        </div>
      </dl>

      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Messages to customers from (hour)" hint="India time, 0 to 23"><input type="number" min={0} max={23} className={inputClass} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="…until (hour)" hint="1 to 24"><input type="number" min={1} max={24} className={inputClass} value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        <Field label="Most messages per customer per day" hint="Across every rule"><input type="number" min={1} max={10} className={inputClass} value={cap} onChange={(e) => setCap(e.target.value)} /></Field>
        <div className="flex items-end">
          <Button variant="secondary" disabled={!changed || !limitsOk} loading={save.isPending} onClick={() => void update(limits, "Limits saved")}>Save limits</Button>
        </div>
      </div>
      {!limitsOk && <p className="text-xs text-red-700">The end hour must be after the start hour, and the daily limit between 1 and 10.</p>}
    </Card>
  );
}

function OptionField({ option, value, onChange }: { option: AutomationOption; value: number | boolean | string; onChange: (v: number | boolean | string) => void }) {
  if (option.type === "boolean")
    return (
      <label className="flex items-start gap-2 text-sm sm:col-span-2">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-plum-600" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
        <span>{option.label}<span className="block text-xs text-ink-500">{option.help}</span></span>
      </label>
    );
  return (
    <Field label={`${option.label}${option.unit ? ` (${option.unit})` : ""}`} hint={option.help}>
      {option.type === "select" ? (
        <select className={inputClass} value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {option.choices?.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      ) : (
        <input type="number" min={option.min} max={option.max} className={inputClass} value={String(value)} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />
      )}
    </Field>
  );
}

function RuleCard({ rule, control, onResult }: { rule: AutomationRuleState; control: AutomationOverview["control"]; onResult: (r: AutomationRunDetail) => void }) {
  const { def } = rule;
  const save = useSaveAutomationRule();
  const preview = usePreviewAutomation();
  const run = useRunAutomation();
  const [config, setConfig] = useState(rule.config);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setConfig(rule.config), [JSON.stringify(rule.config)]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = JSON.stringify(config) !== JSON.stringify(rule.config);
  const state = STATE[rule.scheduleState];

  const toggle = async () => {
    try {
      await save.mutateAsync({ ruleKey: def.key, enabled: !rule.enabled });
      toast.success(rule.enabled ? `${def.title} switched off` : `${def.title} switched on`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const saveOptions = async () => {
    try {
      await save.mutateAsync({ ruleKey: def.key, config });
      toast.success("Options saved");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const doPreview = async () => {
    try {
      onResult(await preview.mutateAsync(def.key));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const doRun = async () => {
    setConfirm(false);
    try {
      onResult(await run.mutateAsync(def.key));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
            {def.title}
            <span title={state.help}><Badge tone={state.tone}>{state.label}</Badge></span>
            {rule.running && <span className="inline-flex items-center gap-1 text-xs font-semibold text-plum-700"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Running now</span>}
          </h2>
          <p className="mt-1 text-sm text-ink-700">{def.summary}</p>
          <p className="mt-1 text-xs text-ink-500">
            Looks at: {def.trigger}. {def.contactsCustomer ? "Sends the customer an email." : "Only tells your staff."}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" role="switch" className="h-5 w-9 accent-plum-600" checked={rule.enabled} disabled={save.isPending} onChange={() => void toggle()} aria-label={`${def.title} on or off`} />
          {rule.enabled ? "On" : "Off"}
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {def.options.map((o) => <OptionField key={o.key} option={o} value={config[o.key] ?? o.default} onChange={(v) => setConfig((c) => ({ ...c, [o.key]: v }))} />)}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Button size="sm" disabled={!changed} loading={save.isPending} onClick={() => void saveOptions()}>Save options</Button>
        {changed && <Button size="sm" variant="ghost" onClick={() => setConfig(rule.config)}>Undo</Button>}
        <Button size="sm" variant="secondary" loading={preview.isPending} disabled={rule.running} onClick={() => void doPreview()} title="Lists what it would do right now. Sends nothing and creates nothing.">
          <Eye className="h-4 w-4" aria-hidden /> Preview
        </Button>
        <Button size="sm" variant="secondary" loading={run.isPending} disabled={rule.running || !control.masterEnabled || control.paused} onClick={() => setConfirm(true)} title={!control.masterEnabled ? "Switch the master switch on first" : control.paused ? "Resume first" : undefined}>
          <Play className="h-4 w-4" aria-hidden /> Run now
        </Button>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-ink-500">
          <Clock className="h-3.5 w-3.5" aria-hidden /> Last checked {ago(rule.lastRunAt)}{rule.lastSummary ? `: ${rule.lastSummary}` : ""}
        </span>
      </div>

      {confirm && (
        <Dialog open onClose={() => setConfirm(false)} title={`Run "${def.title}" now?`} description={def.contactsCustomer ? "It will send real emails to customers (within the sending hours and the daily limit)." : "It will create real tasks or emails for your staff."}>
          <p className="text-sm text-ink-700">Use Preview first if you want to see exactly who it would affect. Nothing it has already done is repeated.</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button onClick={() => void doRun()}>Run now</Button>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

function RunSummary({ run }: { run: AutomationRunDetail }) {
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={run.status === "FAILED" ? "red" : "green"}>{run.status === "FAILED" ? "Failed" : "Finished"}</Badge>
        <Badge tone="neutral">{TRIGGER_LABEL[run.trigger]}</Badge>
        <span className="text-ink-500">{formatDateTime(run.startedAt)}{run.startedBy ? ` · ${run.startedBy}` : ""}</span>
      </p>
      <p className="text-sm">{run.trigger === "PREVIEW" ? `Would act on ${run.acted}` : `Acted on ${run.acted}`} · looked at {run.considered} · skipped {run.skipped}{run.failed ? ` · ${run.failed} failed` : ""}</p>
      {run.note && <p className="rounded-lg bg-gold-50 px-3 py-2 text-sm text-gold-800">{run.note}</p>}
      {run.error && <p className="flex gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {run.error}</p>}
      {run.actions.length === 0 ? <p className="text-sm text-ink-500">Nothing to do right now.</p> : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {run.actions.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <Badge tone={OUTCOME[a.outcome].tone}>{OUTCOME[a.outcome].label}</Badge>
              <span className="font-medium">{a.label}</span>
              <span className="text-xs text-ink-500">{a.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunResult({ run, onClose }: { run: AutomationRunDetail; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`${run.ruleTitle}: ${run.trigger === "PREVIEW" ? "preview" : "result"}`} size="lg" description={run.trigger === "PREVIEW" ? "This is what would happen if it ran now. Nothing was sent or created." : undefined}>
      <RunSummary run={run} />
      <div className="mt-4 flex justify-end"><Button onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

export function RunDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, isLoading } = useAutomationRun(id);
  return (
    <Dialog open onClose={onClose} title={data ? data.ruleTitle : "Run"} size="lg">
      {isLoading || !data ? <div className="flex justify-center py-8"><Spinner /></div> : <RunSummary run={data} />}
      <div className="mt-4 flex justify-end"><Button onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

function RuleFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select aria-label="Automation" className={`${inputClass} w-auto`} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All automations</option>
      {AUTOMATION_RULE_KEYS.map((k) => <option key={k} value={k}>{AUTOMATION_RULES[k].title}</option>)}
    </select>
  );
}

function Pager({ page, total, pageSize, onPage }: { page: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between pt-2 text-xs text-ink-500">
      <span>{total} in total</span>
      <span className="flex items-center gap-2">
        <Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
        Page {page} of {pages}
        <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
      </span>
    </div>
  );
}

/** Every run: by the scheduler (only the ones that did something), by hand, and previews. */
export function History({ onOpen }: { onOpen: (id: string) => void }) {
  const [ruleKey, setRuleKey] = useState("");
  const [trigger, setTrigger] = useState("");
  const [page, setPage] = useState(1);
  const { data, isLoading } = useAutomationRuns({ ruleKey: ruleKey || undefined, trigger: trigger || undefined, page });
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap gap-2">
        <RuleFilter value={ruleKey} onChange={(v) => { setRuleKey(v); setPage(1); }} />
        <select aria-label="Started by" className={`${inputClass} w-auto`} value={trigger} onChange={(e) => { setTrigger(e.target.value); setPage(1); }}>
          <option value="">Scheduler, by hand and previews</option>
          <option value="SCHEDULE">Scheduler</option>
          <option value="MANUAL">Run by hand</option>
          <option value="PREVIEW">Previews</option>
        </select>
      </div>
      <p className="mb-2 text-xs text-ink-500">The scheduler's quiet checks, where there was nothing to do, aren't listed; a rule's card still shows when it was last checked.</p>
      {isLoading && <div className="flex justify-center py-8"><Spinner /></div>}
      {data?.data.length === 0 && <p className="py-8 text-center text-sm text-ink-500">No runs yet.</p>}
      <ul className="divide-y divide-line">
        {data?.data.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onOpen(r.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-left text-sm hover:bg-surface">
              {r.status === "RUNNING" ? <Loader2 className="h-4 w-4 animate-spin text-plum-600" aria-hidden /> : r.status === "FAILED" ? <TriangleAlert className="h-4 w-4 text-red-600" aria-hidden /> : <CircleCheck className="h-4 w-4 text-emerald-600" aria-hidden />}
              <span className="font-medium">{r.ruleTitle}</span>
              <Badge tone="neutral">{TRIGGER_LABEL[r.trigger]}</Badge>
              <span className="text-xs text-ink-500">{formatDateTime(r.startedAt)}{r.startedBy ? ` · ${r.startedBy}` : ""}</span>
              <span className="ml-auto text-xs text-ink-700">{r.trigger === "PREVIEW" ? "Would act on" : "Acted on"} {r.acted} of {r.considered}{r.skipped ? ` · ${r.skipped} skipped` : ""}{r.failed ? ` · ${r.failed} failed` : ""}</span>
            </button>
          </li>
        ))}
      </ul>
      {data && <Pager page={page} total={data.meta.total} pageSize={data.meta.pageSize} onPage={setPage} />}
    </Card>
  );
}

/** One line per thing an automation did to a record, newest first. */
export function ActivityLog() {
  const [ruleKey, setRuleKey] = useState("");
  const [outcome, setOutcome] = useState("");
  const [page, setPage] = useState(1);
  const { data, isLoading } = useAutomationActions({ ruleKey: ruleKey || undefined, outcome: outcome || undefined, page });
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap gap-2">
        <RuleFilter value={ruleKey} onChange={(v) => { setRuleKey(v); setPage(1); }} />
        <select aria-label="Outcome" className={`${inputClass} w-auto`} value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }}>
          <option value="">Everything</option>
          {(Object.keys(OUTCOME) as AutomationOutcomeValue[]).map((o) => <option key={o} value={o}>{OUTCOME[o].label}</option>)}
        </select>
      </div>
      {isLoading && <div className="flex justify-center py-8"><Spinner /></div>}
      {data?.data.length === 0 && <p className="py-8 text-center text-sm text-ink-500">Nothing yet.</p>}
      <ul className="divide-y divide-line">
        {data?.data.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <Badge tone={OUTCOME[a.outcome].tone}>{OUTCOME[a.outcome].label}</Badge>
            <span className="font-medium">{a.label}</span>
            <span className="text-xs text-ink-500">{a.ruleTitle}{a.detail ? ` · ${a.detail}` : ""}</span>
            <span className="ml-auto text-xs text-ink-500">{formatDateTime(a.at)}</span>
          </li>
        ))}
      </ul>
      {data && <Pager page={page} total={data.meta.total} pageSize={data.meta.pageSize} onPage={setPage} />}
    </Card>
  );
}
