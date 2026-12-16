import { RequireFeatures } from "../../core/features/require-features";
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Module, Req, Res, StreamableFile, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import {
  itineraryAcceptSchema,
  itineraryChangesSchema,
  itineraryDeclineSchema,
  itineraryDepositSchema,
  itineraryExtendSchema,
  itineraryInputSchema,
  itineraryListQuerySchema,
  itineraryShareSchema,
  itineraryUpdateSchema,
  type ItineraryData,
  type ItineraryDepositInput,
  type ItineraryListQuery,
  type ItineraryShareInput,
  type ItineraryUpdateData,
} from "@mashkoor/shared";
import type { Request, Response } from "express";
import { z } from "zod";
import { CurrentUser, Public, PortalController } from "../../core/auth/decorators";
import type { RequestUser } from "../../core/auth/request-user";
import { ZodPipe } from "../../core/http/zod.pipe";
import { CheckAbility } from "../../core/rbac/policies.guard";
import { ActivitiesModule } from "../activities/activities.module";
import { BookingsModule } from "../bookings/bookings.module";
import { CustomersModule } from "../customers/customers.module";
import { CompanyModule } from "../company/company.module";
import { PaymentsModule } from "../payments/payments.module";
import { FlightImagesService } from "./domain/flight-images.service";
import { ItinerariesService } from "./domain/itineraries.service";
import { sendFile } from "../../core/http/send-file";
import { FLIGHT_IMAGE_MAX_BYTES } from "@mashkoor/shared";
import { QuotationPdfService } from "./domain/quotation-pdf.service";

const duplicateSchema = z.object({ customerId: z.uuid().nullable().optional(), leadId: z.uuid().nullable().optional() });

/** `/api/v1/admin/itineraries` — build, share, and convert trip plans. */
@PortalController("admin", "itineraries")
@RequireFeatures("quotations")
export class AdminItinerariesController {
  constructor(
    private readonly itineraries: ItinerariesService,
    private readonly quotations: QuotationPdfService,
    private readonly images: FlightImagesService,
  ) {}

  /** Screenshots of flight details, printed on the quotation. */
  @Post(":id/flight-images")
  @CheckAbility("update", "Itinerary")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: FLIGHT_IMAGE_MAX_BYTES } }))
  addFlightImage(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body("lineId") lineId: string | undefined, @UploadedFile() file?: Express.Multer.File) {
    return this.images.add(actor, id, file, lineId);
  }

  @Get(":id/flight-images/:imageId")
  @CheckAbility("read", "Itinerary")
  async flightImage(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Param("imageId", ParseUUIDPipe) imageId: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.images.read(actor, id, imageId));
  }

  @Delete(":id/flight-images/:imageId")
  @HttpCode(204)
  @CheckAbility("update", "Itinerary")
  removeFlightImage(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Param("imageId", ParseUUIDPipe) imageId: string) {
    return this.images.remove(actor, id, imageId);
  }

  @Get()
  @CheckAbility("read", "Itinerary")
  list(@CurrentUser() actor: RequestUser, @Query(new ZodPipe(itineraryListQuerySchema)) query: ItineraryListQuery) {
    return this.itineraries.list(actor, query);
  }

  @Get(":id/pdf")
  @CheckAbility("read", "Itinerary")
  async pdf(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Query("breakup") breakup: string | undefined, @Res({ passthrough: true }) res: Response) {
    // `?breakup=false` prints one package price instead of a price against every item.
    const file = await this.quotations.render(actor, id, breakup !== "false");
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.fileName}"` });
    return new StreamableFile(file.data);
  }

  @Get(":id")
  @CheckAbility("read", "Itinerary")
  get(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.itineraries.get(actor, id);
  }

  @Post()
  @CheckAbility("create", "Itinerary")
  create(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(itineraryInputSchema)) body: ItineraryData) {
    return this.itineraries.create(actor, body);
  }

  @Patch(":id")
  @CheckAbility("update", "Itinerary")
  update(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(itineraryUpdateSchema)) body: ItineraryUpdateData) {
    return this.itineraries.update(actor, id, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @CheckAbility("delete", "Itinerary")
  remove(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.itineraries.remove(actor, id);
  }

  /** Takes a deleted quotation back out of the archive. */
  @Post(":id/restore")
  @HttpCode(200)
  @CheckAbility("delete", "Itinerary")
  restore(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.itineraries.restore(actor, id);
  }

  @Post(":id/duplicate")
  @CheckAbility("create", "Itinerary")
  async duplicate(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(duplicateSchema)) body: z.output<typeof duplicateSchema>) {
    const copy = await this.itineraries.duplicate(actor, id, body);
    await this.images.copyAll(actor, id, copy.id);
    return this.itineraries.get(actor, copy.id);
  }

  @Post(":id/share")
  @HttpCode(200)
  @CheckAbility("update", "Itinerary")
  share(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(itineraryShareSchema)) body: ItineraryShareInput) {
    return this.itineraries.share(actor, id, body.validForDays, body.showBreakup);
  }

  /** Creates the booking (if there is none) and the deposit payment link for an accepted proposal, and emails it. */
  @Post(":id/deposit")
  @HttpCode(200)
  @CheckAbility("update", "Itinerary")
  deposit(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(itineraryDepositSchema)) body: ItineraryDepositInput) {
    return this.itineraries.collectDeposit(actor, id, body);
  }

  @Post(":id/extend")
  @HttpCode(200)
  @CheckAbility("update", "Itinerary")
  extend(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(itineraryExtendSchema)) body: { validForDays: number }) {
    return this.itineraries.extend(actor, id, body.validForDays);
  }

  @Post(":id/unshare")
  @HttpCode(200)
  @CheckAbility("update", "Itinerary")
  unshare(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.itineraries.unshare(actor, id);
  }

  @Post(":id/send")
  @HttpCode(200)
  @CheckAbility("update", "Itinerary")
  send(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.itineraries.sendToCustomer(actor, id);
  }

  @Post(":id/convert")
  @HttpCode(200)
  @CheckAbility("update", "Itinerary")
  convert(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.itineraries.convertToBooking(actor, id);
  }
}

/** `/api/v1/public/itineraries/:token` — the customer's shared link. The token is the only credential. */
@ApiTags("public · itineraries")
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller("public/itineraries")
@RequireFeatures("quotations")
export class PublicItinerariesController {
  constructor(
    private readonly itineraries: ItinerariesService,
    private readonly quotations: QuotationPdfService,
    private readonly images: FlightImagesService,
  ) {}

  /** A flight screenshot on the shared quotation. The token is the credential; a draft, archived or unknown link gets a 404. */
  @Get(":token/images/:imageId")
  async flightImage(@Param("token") token: string, @Param("imageId", ParseUUIDPipe) imageId: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.images.readForToken(token, imageId);
    res.set({ "Content-Type": file.mimeType, "Content-Length": String(file.data.length), "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300", "Cross-Origin-Resource-Policy": "cross-origin" });
    return new StreamableFile(file.data);
  }

  /** `?preview=1` is a staff member looking at their own proposal: it is not counted as a visit and sends no alert. */
  @Get(":token")
  view(@Param("token") token: string, @Query("preview") preview: string | undefined, @Headers("user-agent") userAgent: string | undefined) {
    return this.itineraries.viewByToken(token, { userAgent, preview: preview === "1" });
  }

  @Get(":token/pdf")
  async pdf(@Param("token") token: string, @Query("breakup") breakup: string | undefined, @Res({ passthrough: true }) res: Response) {
    const file = await this.quotations.renderByToken(token, breakup === undefined ? undefined : breakup !== "false");
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.fileName}"`, "Cache-Control": "private, no-store" });
    return new StreamableFile(file.data);
  }

  @Post(":token/accept")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  accept(@Param("token") token: string, @Body(new ZodPipe(itineraryAcceptSchema)) body: { name: string }, @Req() req: Request) {
    return this.itineraries.acceptByToken(token, body, { ip: req.ip, userAgent: req.headers["user-agent"] });
  }

  @Post(":token/decline")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  decline(@Param("token") token: string, @Body(new ZodPipe(itineraryDeclineSchema)) body: { reason: string | null }) {
    return this.itineraries.declineByToken(token, body.reason);
  }

  @Post(":token/changes")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  changes(@Param("token") token: string, @Body(new ZodPipe(itineraryChangesSchema)) body: { message: string }) {
    return this.itineraries.requestChangesByToken(token, body.message);
  }
}

/** `/api/v1/b2c/itineraries` — trip plans shared with the signed-in customer. */
@PortalController("b2c", "itineraries")
@RequireFeatures("quotations")
export class B2CItinerariesController {
  constructor(private readonly itineraries: ItinerariesService) {}

  @Get()
  list(@CurrentUser() actor: RequestUser) {
    return this.itineraries.listForCustomer(actor);
  }
}

/** M10 · Itineraries. */
@Module({
  imports: [ActivitiesModule, CustomersModule, BookingsModule, CompanyModule, PaymentsModule],
  controllers: [AdminItinerariesController, PublicItinerariesController, B2CItinerariesController],
  providers: [ItinerariesService, QuotationPdfService, FlightImagesService],
  exports: [ItinerariesService],
})
export class ItinerariesModule {}
