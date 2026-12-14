import type { Paginated, VisaCase, VisaCaseInput, VisaCaseUpdateData, VisaStatus } from "@mashkoor/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/core/api/client";

const admin = api("admin");

export interface VisaCaseFilters {
  status?: VisaStatus | "open" | "all";
  assignee?: string;
  bookingId?: string;
  page?: number;
}

export const useVisaCases = (filters: VisaCaseFilters) =>
  useQuery({
    queryKey: ["admin", "visas", filters],
    queryFn: () => admin.get<Paginated<VisaCase>>("/visas", { ...filters }),
    placeholderData: keepPreviousData,
  });

export function useCreateVisaCase() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: VisaCaseInput) => admin.post<VisaCase>("/visas", input),
    onSuccess: () => client.invalidateQueries({ queryKey: ["admin", "visas"] }),
  });
}

export function useUpdateVisaCase() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: VisaCaseUpdateData & { id: string }) => admin.patch<VisaCase>(`/visas/${id}`, input),
    onSuccess: () => client.invalidateQueries({ queryKey: ["admin", "visas"] }),
  });
}
