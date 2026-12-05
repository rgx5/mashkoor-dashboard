import type { Paginated, SupplierData, SupplierDetail, SupplierListQuery, SupplierMatchData, SupplierRow, SupplierUpdateData, UnmatchedSupplierName } from "@mashkoor/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/core/api/client";

const admin = api("admin");
const key = ["admin", "suppliers"] as const;

export const useSuppliers = (filters: { q?: string; type?: SupplierListQuery["type"]; archived?: boolean; page?: number; pageSize?: number }, enabled = true) =>
  useQuery({
    queryKey: [...key, "list", filters],
    queryFn: () => admin.get<Paginated<SupplierRow>>("/suppliers", { pageSize: 25, ...filters, archived: filters.archived ? "true" : undefined }),
    placeholderData: keepPreviousData,
    enabled,
  });
export const useSupplier = (id: string) => useQuery({ queryKey: [...key, "detail", id], queryFn: () => admin.get<SupplierDetail>(`/suppliers/${id}`) });
export const useUnmatchedNames = (enabled: boolean) => useQuery({ queryKey: [...key, "unmatched"], queryFn: () => admin.get<UnmatchedSupplierName[]>("/suppliers/unmatched"), enabled });

function useInvalidating<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => client.invalidateQueries({ queryKey: key }) });
}

export const useCreateSupplier = () => useInvalidating((input: SupplierData) => admin.post<SupplierRow>("/suppliers", input));
export const useUpdateSupplier = () => useInvalidating(({ id, input }: { id: string; input: SupplierUpdateData }) => admin.patch<SupplierRow>(`/suppliers/${id}`, input));
export const useArchiveSupplier = () => useInvalidating(({ id, archived }: { id: string; archived: boolean }) => admin.post<SupplierRow>(`/suppliers/${id}/${archived ? "archive" : "restore"}`));
export const useLinkSupplierName = () => useInvalidating((input: SupplierMatchData) => admin.post<{ linked: number }>("/suppliers/link", input));
export const useUnlinkSupplierName = () => useInvalidating((input: SupplierMatchData) => admin.post<{ unlinked: number }>("/suppliers/unlink", input));
