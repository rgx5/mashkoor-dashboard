import { PASSPORT_VALIDITY_MONTHS, type ChecklistItemStatus, type TravellerDocumentKind } from "@mashkoor/shared";

type Dates = { travelFrom: Date | null; travelTo: Date | null };

/** The first bytes of a real PDF, JPEG, PNG, WebP or HEIC (iPhone) file. The declared type is never trusted. */
export function sniffDocument(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  if (buf.subarray(4, 8).toString("latin1") === "ftyp" && ["heic", "heix", "hevc", "mif1", "msf1"].includes(buf.subarray(8, 12).toString("latin1"))) return "image/heic";
  return null;
}

/** The day a document of this kind must still be valid on for this trip. */
export function validUntilNeeded(kind: TravellerDocumentKind, trip: Dates, today = new Date()): Date {
  if (kind !== "PASSPORT") return trip.travelTo ?? trip.travelFrom ?? today;
  const from = new Date(trip.travelFrom ?? today);
  from.setUTCMonth(from.getUTCMonth() + PASSPORT_VALIDITY_MONTHS);
  return from;
}

export function itemStatus(kind: TravellerDocumentKind, doc: { status: "UPLOADED" | "APPROVED" | "REJECTED"; expiresOn: Date | null } | null, trip: Dates, today = new Date()): ChecklistItemStatus {
  if (!doc) return "REQUESTED";
  if (doc.status !== "APPROVED") return doc.status;
  return doc.expiresOn && doc.expiresOn < validUntilNeeded(kind, trip, today) ? "EXPIRED" : "APPROVED";
}

/** A visa checklist line is free text; this maps the common ones onto a document kind so a passport on file counts. */
export function guessKind(label: string): TravellerDocumentKind {
  if (/photo/i.test(label)) return "PHOTO";
  if (/passport/i.test(label)) return "PASSPORT";
  if (/vaccin/i.test(label)) return "VACCINATION";
  return "OTHER";
}
