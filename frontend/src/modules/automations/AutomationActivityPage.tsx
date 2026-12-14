import { useState } from "react";
import { cn } from "@/core/ui/cn";
import { PageHeader } from "@/core/ui/layout";
import { ActivityLog, History, RunDialog } from "./AutomationsPage";

/** What automations have done for this agency — read only. Switching them on and changing their options is for the software provider. */
export function AutomationActivityPage() {
  const [tab, setTab] = useState<"history" | "log">("log");
  const [openRun, setOpenRun] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Automation activity" description="Reminders and follow-ups sent for you. Your software provider sets these up." />
      <div className="space-y-4">
        <div role="tablist" className="flex gap-1 rounded-xl bg-surface p-1">
          {([["log", "Activity log"], ["history", "Run history"]] as const).map(([value, label]) => (
            <button key={value} role="tab" aria-selected={tab === value} type="button" onClick={() => setTab(value)} className={cn("flex-1 rounded-lg px-3 py-2 text-sm font-semibold", tab === value ? "bg-white shadow-sm" : "text-ink-500 hover:text-ink-900")}>
              {label}
            </button>
          ))}
        </div>
        {tab === "log" ? <ActivityLog /> : <History onOpen={setOpenRun} />}
      </div>
      {openRun && <RunDialog id={openRun} onClose={() => setOpenRun(null)} />}
    </>
  );
}
