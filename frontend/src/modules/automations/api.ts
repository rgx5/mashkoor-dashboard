import type { AutomationActionRow, AutomationControl, AutomationOverview, AutomationRuleInput, AutomationRunDetail, AutomationRunRow, Paginated } from "@mashkoor/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/core/api/client";

const admin = api("admin");
const key = ["admin", "automations"] as const;

/** Polled every few seconds, so "running now", the last pass and a rule's last result stay current while the page is open. */
export const useAutomations = () => useQuery({ queryKey: [...key, "overview"], queryFn: () => admin.get<AutomationOverview>("/automations"), refetchInterval: 5_000 });

export const useAutomationRuns = (filters: { ruleKey?: string; trigger?: string; page: number }) =>
  useQuery({ queryKey: [...key, "runs", filters], queryFn: () => admin.get<Paginated<AutomationRunRow>>("/automations/runs", { ...filters, pageSize: 25 }), refetchInterval: 8_000, placeholderData: (p) => p });

export const useAutomationRun = (id: string | null) => useQuery({ queryKey: [...key, "run", id], queryFn: () => admin.get<AutomationRunDetail>(`/automations/runs/${id}`), enabled: Boolean(id) });

export const useAutomationActions = (filters: { ruleKey?: string; outcome?: string; page: number }) =>
  useQuery({ queryKey: [...key, "actions", filters], queryFn: () => admin.get<Paginated<AutomationActionRow>>("/automations/actions", { ...filters, pageSize: 50 }), refetchInterval: 8_000, placeholderData: (p) => p });

function useRefreshing<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => client.invalidateQueries({ queryKey: key }) });
}

export const useSaveAutomationControl = () => useRefreshing((input: AutomationControl) => admin.put<AutomationOverview>("/automations/control", input));
export const useSaveAutomationRule = () => useRefreshing(({ ruleKey, ...input }: { ruleKey: string } & AutomationRuleInput) => admin.put<AutomationOverview>(`/automations/rules/${ruleKey}`, input));
export const usePreviewAutomation = () => useRefreshing((ruleKey: string) => admin.post<AutomationRunDetail>(`/automations/rules/${ruleKey}/preview`));
export const useRunAutomation = () => useRefreshing((ruleKey: string) => admin.post<AutomationRunDetail>(`/automations/rules/${ruleKey}/run`));
