import { FLIGHT_IMAGE_MAX_BYTES, FLIGHT_IMAGE_MAX_COUNT, type FlightImageRow } from "@mashkoor/shared";
import { useQuery } from "@tanstack/react-query";
import { ImagePlus, Trash2 } from "lucide-react";
import { useRef, useState, type ClipboardEvent } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/core/api/errors";
import { Button } from "@/core/ui/Button";
import { confirmAction } from "@/core/ui/ask";
import { fetchFlightImage, useDeleteFlightImage, useUploadFlightImage } from "../api";

function Thumbnail({ itineraryId, image, canEdit }: { itineraryId: string; image: FlightImageRow; canEdit: boolean }) {
  const remove = useDeleteFlightImage();
  // The picture sits behind sign-in, so it is fetched with the session and shown from a temporary local address.
  const { data: url } = useQuery({
    queryKey: ["admin", "itineraries", "flight-image", itineraryId, image.id],
    queryFn: async () => URL.createObjectURL(await fetchFlightImage(itineraryId, image.id)),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
  return (
    <li className="relative overflow-hidden rounded-lg border border-line bg-surface">
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" aria-label="Open the photo full size">
          <img src={url} alt="Attached photo" className="max-h-72 w-full object-contain" />
        </a>
      ) : (
        <div className="h-32 animate-pulse" />
      )}
      {canEdit && (
        <button
          type="button"
          aria-label="Remove photo"
          className="absolute top-2 right-2 rounded-lg bg-white/90 p-1.5 text-red-600 shadow hover:bg-white"
          onClick={async () => {
            if (!(await confirmAction("Remove this photo from the quotation?", { confirmLabel: "Remove" }))) return;
            try {
              await remove.mutateAsync({ id: itineraryId, imageId: image.id });
              toast.success("Photo removed");
            } catch (e) {
              toast.error(errorMessage(e));
            }
          }}
        >
          <Trash2 className="h-4 w-4" aria-hidden />
        </button>
      )}
    </li>
  );
}

/**
 * Photos (screenshots) of the airline's flight details, printed on the quotation instead of typing every leg. Pick a file, or just paste
 * (Ctrl+V) a photo while this box is in focus.
 */
export function FlightScreenshots({ itineraryId, lineId, images, canEdit }: { itineraryId: string | undefined; lineId: string | undefined; images: FlightImageRow[]; canEdit: boolean }) {
  const upload = useUploadFlightImage();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  // The photo is stored against the item's id, which an item only gets once the quotation is saved.
  if (!itineraryId || !lineId) return canEdit ? <p className="rounded-lg bg-surface px-3 py-2 text-xs text-ink-500">Save the quotation to upload {lineId === "trip" ? "photos of the trip" : "a photo of the flight details for this item"}.</p> : null;

  const send = async (file: File) => {
    if (!/^image\/(png|jpe?g)$/.test(file.type)) return toast.error("Use a PNG or JPG photo.");
    if (file.size > FLIGHT_IMAGE_MAX_BYTES) return toast.error("That picture is over 5 MB. Crop it or save it smaller.");
    setBusy(true);
    try {
      await upload.mutateAsync({ id: itineraryId!, file, lineId: lineId! });
      toast.success("Photo uploaded");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (file && canEdit) {
      e.preventDefault();
      void send(file);
    }
  };

  const full = images.length >= FLIGHT_IMAGE_MAX_COUNT;
  return (
    <div className="space-y-3" onPaste={onPaste} tabIndex={-1}>
      {images.length > 0 && itineraryId && (
        <ul className="grid gap-3 lg:grid-cols-2">
          {images.map((image) => (
            <Thumbnail key={image.id} itineraryId={itineraryId} image={image} canEdit={canEdit} />
          ))}
        </ul>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void send(file);
            }}
          />
          <Button size="sm" variant="secondary" onClick={() => input.current?.click()} loading={busy} disabled={busy || full}>
            <ImagePlus className="h-4 w-4" aria-hidden /> Upload photo
          </Button>
          <span className="text-xs text-ink-500">{full ? `Up to ${FLIGHT_IMAGE_MAX_COUNT} photos.` : "Choose a file, or click here and paste (Ctrl+V). PNG or JPG, up to 5 MB."}</span>
        </div>
      )}
    </div>
  );
}
