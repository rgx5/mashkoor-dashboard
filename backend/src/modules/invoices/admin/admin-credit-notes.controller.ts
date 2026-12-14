import { Body, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from "@nestjs/common";
import { creditNoteInputSchema, creditNoteListQuerySchema, type CreditNoteData, type CreditNoteListQuery } from "@mashkoor/shared";
import type { Response } from "express";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { RequireFeatures } from "../../../core/features/require-features";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { CheckAbility } from "../../../core/rbac/policies.guard";
import { CreditNotePdfService } from "../domain/credit-note-pdf.service";
import { CreditNotesService } from "../domain/credit-notes.service";

/** `/api/v1/admin/credit-notes` — issued against an invoice by Super Admin or Accounts. */
@PortalController("admin", "credit-notes")
@RequireFeatures("payments")
export class AdminCreditNotesController {
  constructor(
    private readonly notes: CreditNotesService,
    private readonly pdf: CreditNotePdfService,
  ) {}

  @Get()
  @CheckAbility("read", "Invoice")
  list(@CurrentUser() actor: RequestUser, @Query(new ZodPipe(creditNoteListQuerySchema)) query: CreditNoteListQuery) {
    return this.notes.list(actor, query);
  }

  @Post()
  @CheckAbility("credit", "Invoice")
  create(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(creditNoteInputSchema)) body: CreditNoteData) {
    return this.notes.create(actor, body);
  }

  @Get(":id")
  @CheckAbility("read", "Invoice")
  get(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.notes.get(actor, id);
  }

  @Get(":id/pdf")
  @CheckAbility("read", "Invoice")
  async download(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.pdf.render(actor, id);
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${file.fileName}"` });
    return new StreamableFile(file.data);
  }

  @Post(":id/send")
  @HttpCode(200)
  @CheckAbility("credit", "Invoice")
  send(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.notes.send(actor, id);
  }

  @Post(":id/cancel")
  @HttpCode(200)
  @CheckAbility("credit", "Invoice")
  cancel(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.notes.cancel(actor, id);
  }
}
