import { Body, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import {
  checklistRequestSchema,
  documentReviewSchema,
  documentTemplatesSchema,
  uploadLinkCreateSchema,
  type UploadLinkCreateData,
  MAX_TRAVELLER_DOCUMENT_BYTES,
  travellerDocumentUploadSchema,
  type ChecklistRequestData,
  type DocumentReviewInput,
  type DocumentTemplate,
  type TravellerDocumentUpload,
} from "@mashkoor/shared";
import type { Response } from "express";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { RequireFeatures } from "../../../core/features/require-features";
import { AppError } from "../../../core/http/app-error";
import { sendFile } from "../../../core/http/send-file";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { CheckAbility } from "../../../core/rbac/policies.guard";
import { TravellerDocumentsService } from "../domain/traveller-documents.service";
import { UploadLinkService } from "../domain/upload-link.service";

/** `/api/v1/admin/traveller-documents` — the checklist on a booking, and the files that belong to travellers. */
@PortalController("admin", "traveller-documents")
@RequireFeatures("bookings")
export class AdminTravellerDocumentsController {
  constructor(
    private readonly documents: TravellerDocumentsService,
    private readonly links: UploadLinkService,
  ) {}

  @Get("templates")
  @CheckAbility("read", "TravellerDocument")
  templates() {
    return this.documents.templates();
  }

  @Put("templates")
  @CheckAbility("manage", "Setting")
  saveTemplates(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(documentTemplatesSchema)) body: { templates: DocumentTemplate[] }) {
    return this.documents.saveTemplates(actor, body.templates);
  }

  @Get("booking/:bookingId")
  @CheckAbility("read", "TravellerDocument")
  checklist(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    return this.documents.checklist(actor, bookingId);
  }

  @Post("booking/:bookingId/request")
  @HttpCode(200)
  @CheckAbility("create", "TravellerDocument")
  request(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string, @Body(new ZodPipe(checklistRequestSchema)) body: ChecklistRequestData) {
    return this.documents.request(actor, bookingId, body);
  }

  @Delete("items/:itemId")
  @HttpCode(204)
  @CheckAbility("create", "TravellerDocument")
  async removeItem(@CurrentUser() actor: RequestUser, @Param("itemId", ParseUUIDPipe) itemId: string) {
    await this.documents.removeItem(actor, itemId);
  }

  @Get("booking/:bookingId/link")
  @CheckAbility("create", "TravellerDocument")
  linkInfo(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    return this.links.info(actor, bookingId);
  }

  @Post("booking/:bookingId/link")
  @HttpCode(200)
  @CheckAbility("create", "TravellerDocument")
  createLink(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string, @Body(new ZodPipe(uploadLinkCreateSchema)) body: UploadLinkCreateData) {
    return this.links.create(actor, bookingId, body);
  }

  @Post("booking/:bookingId/link/send")
  @HttpCode(200)
  @CheckAbility("create", "TravellerDocument")
  sendLink(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    return this.links.emailToCustomer(actor, bookingId);
  }

  @Delete("booking/:bookingId/link")
  @HttpCode(204)
  @CheckAbility("create", "TravellerDocument")
  async revokeLink(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    await this.links.revoke(actor, bookingId);
  }

  @Get("customer/:customerId")
  @CheckAbility("read", "TravellerDocument")
  forCustomer(@CurrentUser() actor: RequestUser, @Param("customerId", ParseUUIDPipe) customerId: string) {
    return this.documents.forCustomer(actor, customerId);
  }

  @Post()
  @CheckAbility("create", "TravellerDocument")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_TRAVELLER_DOCUMENT_BYTES } }))
  upload(@CurrentUser() actor: RequestUser, @Query(new ZodPipe(travellerDocumentUploadSchema)) query: TravellerDocumentUpload, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw AppError.notFound("File");
    return this.documents.upload(actor, query, file.buffer);
  }

  @Patch(":id/review")
  @CheckAbility("update", "TravellerDocument")
  review(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(documentReviewSchema)) body: DocumentReviewInput) {
    return this.documents.review(actor, id, body);
  }

  @Get(":id/download")
  @CheckAbility("reveal", "TravellerDocument")
  async download(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    return sendFile(res, await this.documents.download(actor, id));
  }

  @Delete(":id")
  @HttpCode(204)
  @CheckAbility("delete", "TravellerDocument")
  async remove(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.documents.remove(actor, id);
  }
}
