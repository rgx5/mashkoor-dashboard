import { HttpStatus, Injectable } from "@nestjs/common";
import { FLIGHT_IMAGE_MAX_BYTES, FLIGHT_IMAGE_MAX_COUNT, type FlightImageRow } from "@mashkoor/shared";
import { AuditService } from "../../../core/audit/audit.service";
import type { RequestUser } from "../../../core/auth/request-user";
import { AppError } from "../../../core/http/app-error";
import { PrismaService } from "../../../core/prisma/prisma.service";
import { StorageService } from "../../../core/storage/storage.service";
import { ItinerariesService } from "./itineraries.service";

/** Sent in place of an item id to attach a photo to the quotation itself. */
const TRIP_PHOTO = "trip";

/** PNG or JPEG only, judged by the file's first bytes (never by its name or declared type): those are what the PDF can print. */
export function sniffScreenshot(buf: Buffer): "image/png" | "image/jpeg" | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

/**
 * Flight-detail screenshots on a quotation. Staff paste or upload a picture of the airline's itinerary instead of typing every leg;
 * it is printed on the proposal page and in the PDF. Files live in the same encrypted store as documents.
 */
@Injectable()
export class FlightImagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly itineraries: ItinerariesService,
  ) {}

  async list(actor: RequestUser, itineraryId: string): Promise<FlightImageRow[]> {
    await this.itineraries.findAccessible(actor, itineraryId, "read");
    return this.rows(itineraryId);
  }

  private async rows(itineraryId: string): Promise<FlightImageRow[]> {
    const images = await this.prisma.itineraryImage.findMany({ where: { itineraryId }, orderBy: { createdAt: "asc" }, select: { id: true, caption: true, lineId: true } });
    return images;
  }

  async add(actor: RequestUser, itineraryId: string, file: Express.Multer.File | undefined, lineId?: string | null): Promise<FlightImageRow> {
    const itinerary = await this.itineraries.findAccessible(actor, itineraryId, "update");
    if (itinerary.status === "ACCEPTED" || itinerary.status === "CONVERTED") throw AppError.conflict("This quotation has been accepted, so it can't be changed. Duplicate it to make a new version.");
    if (!file?.buffer?.length) throw new AppError(HttpStatus.BAD_REQUEST, "VALIDATION", "Choose a photo to upload.");
    if (file.size > FLIGHT_IMAGE_MAX_BYTES) throw new AppError(HttpStatus.BAD_REQUEST, "VALIDATION", "That picture is over 5 MB. Crop it or save it smaller.");
    const mimeType = sniffScreenshot(file.buffer);
    if (!mimeType) throw new AppError(HttpStatus.BAD_REQUEST, "VALIDATION", "Upload a PNG or JPG photo.");
    // A photo belongs either to one air ticket item (the airline's screenshot) or, as "trip", to the quotation itself (destination or package pictures).
    let target: string | null = null;
    if (lineId !== TRIP_PHOTO) {
      const lines = (itinerary.lines as unknown as { id?: string; kind?: string }[]) ?? [];
      const line = lineId ? lines.find((l) => l.id === lineId) : undefined;
      if (!line || line.kind !== "FLIGHT") throw new AppError(HttpStatus.BAD_REQUEST, "VALIDATION", "Save the quotation, then attach the photo to an air ticket item.");
      target = line.id!;
    }
    const sameKind = { itineraryId, lineId: target === null ? null : { not: null } };
    if ((await this.prisma.itineraryImage.count({ where: sameKind })) >= FLIGHT_IMAGE_MAX_COUNT) throw AppError.conflict(`A quotation can carry up to ${FLIGHT_IMAGE_MAX_COUNT} ${target === null ? "trip" : "flight"} photos. Remove one first.`);
    const stored = await this.storage.save("quote-images", file.buffer);
    const image = await this.prisma.itineraryImage.create({
      data: { itineraryId, storageKey: stored.key, sha256: stored.sha256, mimeType, size: stored.size, lineId: target, createdById: actor.id },
      select: { id: true, caption: true, lineId: true },
    });
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.flight_image_added", entityType: "Itinerary", entityId: itineraryId, after: { imageId: image.id } });
    return image;
  }

  async remove(actor: RequestUser, itineraryId: string, imageId: string): Promise<void> {
    const itinerary = await this.itineraries.findAccessible(actor, itineraryId, "update");
    if (itinerary.status === "ACCEPTED" || itinerary.status === "CONVERTED") throw AppError.conflict("This quotation has been accepted, so it can't be changed. Duplicate it to make a new version.");
    const image = await this.prisma.itineraryImage.findFirst({ where: { id: imageId, itineraryId } });
    if (!image) throw AppError.notFound("Photo");
    await this.prisma.itineraryImage.delete({ where: { id: image.id } });
    await this.storage.remove(image.storageKey).catch(() => undefined); // an orphaned file is harmless; a failed delete must not undo the removal
    await this.audit.record({ actorId: actor.id, portal: actor.portal, action: "itinerary.flight_image_removed", entityType: "Itinerary", entityId: itineraryId, after: { imageId } });
  }

  /** The picture, for staff who can read the quotation. */
  async read(actor: RequestUser, itineraryId: string, imageId: string) {
    await this.itineraries.findAccessible(actor, itineraryId, "read");
    return this.load(itineraryId, imageId);
  }

  /** The picture, for the customer holding the quotation's share link. A link that is draft, archived or unknown gets nothing. */
  async readForToken(token: string, imageId: string) {
    const detail = await this.itineraries.detailForToken(token);
    return this.load(detail.id, imageId);
  }

  private async load(itineraryId: string, imageId: string) {
    const image = await this.prisma.itineraryImage.findFirst({ where: { id: imageId, itineraryId } });
    if (!image) throw AppError.notFound("Photo");
    const data = await this.storage.read(image.storageKey, image.sha256);
    return { fileName: `flight-details.${image.mimeType === "image/png" ? "png" : "jpg"}`, mimeType: image.mimeType, data };
  }

  /** Every picture of a quotation, in order, for the PDF. A file that can't be read is skipped rather than failing the whole PDF. */
  async buffersFor(itineraryId: string, kind: "flight" | "trip"): Promise<Buffer[]> {
    const images = await this.prisma.itineraryImage.findMany({ where: { itineraryId, lineId: kind === "trip" ? null : { not: null } }, orderBy: { createdAt: "asc" } });
    const out: Buffer[] = [];
    for (const image of images) {
      try {
        out.push(await this.storage.read(image.storageKey, image.sha256));
      } catch {
        /* skipped */
      }
    }
    return out;
  }

  /** When a quotation is duplicated its screenshots come along, as fresh files so deleting one copy never breaks the other. */
  async copyAll(actor: RequestUser, fromId: string, toId: string): Promise<void> {
    const images = await this.prisma.itineraryImage.findMany({ where: { itineraryId: fromId }, orderBy: { createdAt: "asc" } });
    // A copied quotation's items get new ids, in the same order, so a photo follows its item by position.
    const ids = async (id: string) => (((await this.prisma.itinerary.findUnique({ where: { id }, select: { lines: true } }))?.lines as unknown as { id?: string }[]) ?? []).map((l) => l.id);
    const [from, to] = [await ids(fromId), await ids(toId)];
    for (const image of images) {
      try {
        const stored = await this.storage.save("quote-images", await this.storage.read(image.storageKey, image.sha256));
        await this.prisma.itineraryImage.create({ data: { itineraryId: toId, storageKey: stored.key, sha256: stored.sha256, mimeType: image.mimeType, size: stored.size, caption: image.caption, lineId: to[from.indexOf(image.lineId ?? "")] ?? null, createdById: actor.id } });
      } catch {
        /* the copy is still useful without it */
      }
    }
  }
}
