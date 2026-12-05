import type { MySecurity, SecurityOverview } from "@mashkoor/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/core/api/client";

const admin = api("admin");
const key = ["admin", "security"] as const;

export const useMySecurity = () => useQuery({ queryKey: [...key, "me"], queryFn: () => admin.get<MySecurity>("/security/me") });
export const useTeamSecurity = (enabled: boolean) => useQuery({ queryKey: [...key, "team"], queryFn: () => admin.get<SecurityOverview>("/security/team"), enabled });

function useInvalidating<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => client.invalidateQueries({ queryKey: key }) });
}

export const useEndSession = () => useInvalidating((id: string) => admin.delete<void>(`/security/me/sessions/${id}`));
export const useEndOtherSessions = () => useInvalidating(() => admin.post<{ ended: number }>("/security/me/sessions/end-others"));
export const useEndUserSessions = () => useInvalidating((userId: string) => admin.post<void>(`/security/users/${userId}/sessions/end`));
