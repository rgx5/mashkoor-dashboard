import type {
  B2BFlightAvailability,
  B2BInventorySearchQuery,
  B2BRoomAvailability,
  BookingData,
  BookingDetail,
  BookingDocumentRow,
  BookingPaymentSummary,
  BookingRow,
  Paginated,
  TripTimeline,
  TripUpdateRow,
  VisaCasePublic,
} from "@mashkoor/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/core/api/client";
import { sessionStore } from "@/core/auth/session-store";

const b2b = api("b2b");
const key = ["b2b", "bookings"] as const;
const inventoryKey = ["b2b", "inventory"] as const;

export const useMyRoomAvailability = (query: B2BInventorySearchQuery, enabled: boolean) =>
  useQuery({ queryKey: [...inventoryKey, "search", query], queryFn: () => b2b.get<B2BRoomAvailability[]>("/inventory/search", { ...query }), enabled });
export const useMyFlightAvailability = (query: B2BInventorySearchQuery, enabled: boolean) =>
  useQuery({ queryKey: [...inventoryKey, "search", query], queryFn: () => b2b.get<B2BFlightAvailability[]>("/inventory/search", { ...query }), enabled });

export const useMyBookings = (filters: { page: number; status?: string }) => useQuery({ queryKey: [...key, "list", filters], queryFn: () => b2b.get<Paginated<BookingRow>>("/bookings", { ...filters, pageSize: 25 }) });
export const useMyBooking = (id: string) => useQuery({ queryKey: [...key, "detail", id], queryFn: () => b2b.get<BookingDetail>(`/bookings/${id}`), enabled: Boolean(id) });
export const useMyBookingTimeline = (id: string) => useQuery({ queryKey: [...key, "timeline", id], queryFn: () => b2b.get<TripTimeline>(`/bookings/${id}/timeline`), enabled: Boolean(id) });
export const useMyBookingPayments = (id: string) => useQuery({ queryKey: [...key, "payments", id], queryFn: () => b2b.get<BookingPaymentSummary>(`/bookings/${id}/payments`), enabled: Boolean(id) });
export const useMyBookingDocuments = (id: string) => useQuery({ queryKey: [...key, "documents", id], queryFn: () => b2b.get<BookingDocumentRow[]>(`/bookings/${id}/documents`), enabled: Boolean(id) });
export const useMyBookingUpdates = (id: string) => useQuery({ queryKey: [...key, "updates", id], queryFn: () => b2b.get<TripUpdateRow[]>(`/bookings/${id}/updates`), enabled: Boolean(id) });
export const useMyBookingVisas = (id: string) => useQuery({ queryKey: [...key, "visas", id], queryFn: () => b2b.get<VisaCasePublic[]>(`/bookings/${id}/visas`), enabled: Boolean(id) });

/** Downloads a document via the API client (so the auth header is attached) rather than a plain link. */
export async function downloadMyBookingDocument(bookingId: string, documentId: string, fileName: string) {
  const res = await fetch(`/api/v1/b2b/bookings/${bookingId}/documents/${documentId}/download`, {
    headers: { Authorization: `Bearer ${sessionStore.get("b2b").accessToken ?? ""}` },
  });
  if (!res.ok) throw new Error("Could not download this file");
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

export function useCancelMyBooking() {
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => b2b.post<BookingDetail>(`/bookings/${id}/cancel`, { reason }), onSuccess: () => client.invalidateQueries({ queryKey: key }) });
}

export function useCreateMyBooking() {
  const client = useQueryClient();
  return useMutation({ mutationFn: (input: BookingData) => b2b.post<BookingDetail>("/bookings", input), onSuccess: () => client.invalidateQueries({ queryKey: key }) });
}
