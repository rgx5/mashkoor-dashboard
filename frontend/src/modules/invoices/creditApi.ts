import type { CreditNoteDetail, CreditNoteInput, CreditNoteListQuery, CreditNoteRow, Paginated } from "@mashkoor/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, download, saveFile } from "@/core/api/client";

const admin = api("admin");
const key = ["admin", "credit-notes"] as const;

export const useCreditNotes = (filters: Partial<CreditNoteListQuery>) => useQuery({ queryKey: [...key, "list", filters], queryFn: () => admin.get<Paginated<CreditNoteRow>>("/credit-notes", { ...filters, pageSize: 25 }) });
export const useCreditNote = (id: string) => useQuery({ queryKey: [...key, "detail", id], queryFn: () => admin.get<CreditNoteDetail>(`/credit-notes/${id}`), enabled: Boolean(id) });

function useInvalidating<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient();
  // A credit note changes the invoice, the booking and the receivables screens as well.
  return useMutation({ mutationFn: fn, onSuccess: () => client.invalidateQueries({ queryKey: ["admin"] }) });
}

export const useCreateCreditNote = () => useInvalidating((input: CreditNoteInput) => admin.post<CreditNoteDetail>("/credit-notes", input));
export const useCancelCreditNote = () => useInvalidating((id: string) => admin.post<CreditNoteDetail>(`/credit-notes/${id}/cancel`));
export const useSendCreditNote = () => useInvalidating((id: string) => admin.post<{ sent: boolean; reason?: string }>(`/credit-notes/${id}/send`));

export async function downloadCreditNote(id: string, fileName: string) {
  saveFile(await download("admin", `/api/v1/admin/credit-notes/${id}/pdf`), fileName);
}
