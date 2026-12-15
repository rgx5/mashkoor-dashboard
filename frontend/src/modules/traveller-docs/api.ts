import type { BookingDocumentChecklist, ChecklistRequestInput, DocumentReviewInput, DocumentTemplate, TravellerDocumentKind, TravellerDocumentRow, UploadLinkCreateInput, UploadLinkInfo } from "@mashkoor/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, download, saveFile } from "@/core/api/client";
import { sessionStore } from "@/core/auth/session-store";

const admin = api("admin");
const key = ["admin", "traveller-documents"] as const;
const BASE = "/traveller-documents";

export const useDocumentTemplates = () => useQuery({ queryKey: [...key, "templates"], queryFn: () => admin.get<DocumentTemplate[]>(`${BASE}/templates`) });
export const useBookingChecklist = (bookingId: string) => useQuery({ queryKey: [...key, "booking", bookingId], queryFn: () => admin.get<BookingDocumentChecklist>(`${BASE}/booking/${bookingId}`) });
export const useCustomerVault = (customerId: string) => useQuery({ queryKey: [...key, "customer", customerId], queryFn: () => admin.get<TravellerDocumentRow[]>(`${BASE}/customer/${customerId}`) });

function useInvalidating<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => client.invalidateQueries({ queryKey: key }) });
}

export const useRequestDocuments = () => useInvalidating(({ bookingId, input }: { bookingId: string; input: ChecklistRequestInput }) => admin.post<BookingDocumentChecklist>(`${BASE}/booking/${bookingId}/request`, input));
export const useRemoveChecklistItem = () => useInvalidating((itemId: string) => admin.delete<void>(`${BASE}/items/${itemId}`));
export const useReviewDocument = () => useInvalidating(({ id, input }: { id: string; input: DocumentReviewInput }) => admin.patch<TravellerDocumentRow>(`${BASE}/${id}/review`, input));
export const useDeleteDocument = () => useInvalidating((id: string) => admin.delete<void>(`${BASE}/${id}`));
export const useSaveTemplates = () => useInvalidating((templates: DocumentTemplate[]) => admin.put<DocumentTemplate[]>(`${BASE}/templates`, { templates }));

export interface TravellerUpload {
  travelerId: string;
  itemId?: string;
  kind: TravellerDocumentKind;
  label: string;
  expiresOn: string;
  file: File;
}

export const useUploadTravellerDocument = () =>
  useInvalidating(async ({ file, ...meta }: TravellerUpload) => {
    const params = new URLSearchParams({ travelerId: meta.travelerId, kind: meta.kind, label: meta.label, fileName: file.name, ...(meta.itemId ? { itemId: meta.itemId } : {}), ...(meta.expiresOn ? { expiresOn: meta.expiresOn } : {}) });
    const body = new FormData();
    body.append("file", file);
    const res = await fetch(`/api/v1/admin${BASE}?${params.toString()}`, { method: "POST", headers: { Authorization: `Bearer ${sessionStore.get("admin").accessToken ?? ""}` }, body });
    const json = (await res.json().catch(() => ({}))) as { message?: string };
    if (!res.ok) throw new Error(json.message ?? "Upload failed");
    return json as unknown as TravellerDocumentRow;
  });

export async function openTravellerDocument(id: string, fileName: string) {
  saveFile(await download("admin", `/api/v1/admin${BASE}/${id}/download`), fileName);
}

// ─── The customer's upload link ──────────────────────────────────────────────

export const useUploadLink = (bookingId: string) => useQuery({ queryKey: [...key, "link", bookingId], queryFn: () => admin.get<UploadLinkInfo>(`${BASE}/booking/${bookingId}/link`) });
export const useCreateUploadLink = () => useInvalidating(({ bookingId, input }: { bookingId: string; input: UploadLinkCreateInput }) => admin.post<UploadLinkInfo>(`${BASE}/booking/${bookingId}/link`, input));
export const useRevokeUploadLink = () => useInvalidating((bookingId: string) => admin.delete<void>(`${BASE}/booking/${bookingId}/link`));
export const useEmailUploadLink = () => useInvalidating((bookingId: string) => admin.post<{ sent: boolean; reason?: string }>(`${BASE}/booking/${bookingId}/link/send`));
