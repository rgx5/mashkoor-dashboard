import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { MAX_TRAVELLER_DOCUMENT_BYTES, uploadCodeSchema } from "@mashkoor/shared";
import { z } from "zod";
import { Public } from "../../../core/auth/decorators";
import { AppError } from "../../../core/http/app-error";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { UploadLinkService } from "../domain/upload-link.service";

const uploadQuerySchema = z.object({
  itemId: z.uuid(),
  expiresOn: z
    .string()
    .optional()
    .transform((v) => v || null)
    .pipe(z.iso.date("Enter a valid date").nullable()),
});

/** `/api/v1/public/document-links/:token` — what a customer's upload page talks to. Nothing here ever returns a file. */
@ApiTags("public · document links")
@Public()
@Controller("public/document-links/:token")
export class PublicDocumentLinksController {
  constructor(private readonly links: UploadLinkService) {}

  @Get()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  open(@Param("token") token: string) {
    return this.links.open(token);
  }

  @Post("code")
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  code(@Param("token") token: string) {
    return this.links.sendCode(token);
  }

  @Post("verify")
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verify(@Param("token") token: string, @Body(new ZodPipe(uploadCodeSchema)) body: { code: string }) {
    return this.links.verify(token, body.code);
  }

  @Get("checklist")
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  checklist(@Param("token") token: string, @Headers("x-upload-session") session?: string) {
    return this.links.checklist(token, session);
  }

  @Post("upload")
  @Throttle({ default: { limit: 40, ttl: 10 * 60_000 } })
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_TRAVELLER_DOCUMENT_BYTES } }))
  upload(@Param("token") token: string, @Headers("x-upload-session") session: string | undefined, @Query(new ZodPipe(uploadQuerySchema)) query: { itemId: string; expiresOn: string | null }, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw AppError.notFound("File");
    return this.links.upload(token, session, query, file.buffer);
  }
}
