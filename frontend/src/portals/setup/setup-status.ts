import type { SetupStatus } from "@mashkoor/shared";
import { useQuery } from "@tanstack/react-query";
import { request } from "@/core/api/client";

export const SETUP_STATUS_KEY = ["setup", "status"] as const;

/** Whether this is a brand-new install that still needs its first admin. Public, so the login page can ask too. */
export const useSetupStatus = (enabled = true) =>
  useQuery({ queryKey: SETUP_STATUS_KEY, queryFn: () => request<SetupStatus>("admin", "/api/v1/public/setup/status"), enabled, staleTime: Infinity, retry: false });
