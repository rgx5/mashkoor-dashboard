import { Body, Get, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { visaCaseInputSchema, visaCaseListQuerySchema, visaCaseUpdateSchema, type VisaCaseData, type VisaCaseListQuery, type VisaCaseUpdateData } from "@mashkoor/shared";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { CheckAbility } from "../../../core/rbac/policies.guard";
import { VisasService } from "../domain/visas.service";

/** `/api/v1/admin/visas` */
@PortalController("admin", "visas")
export class AdminVisasController {
  constructor(private readonly visas: VisasService) {}

  @Get()
  @CheckAbility("read", "VisaCase")
  list(@CurrentUser() actor: RequestUser, @Query(new ZodPipe(visaCaseListQuerySchema)) query: VisaCaseListQuery) {
    return this.visas.list(actor, query);
  }

  @Post()
  @CheckAbility("create", "VisaCase")
  create(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(visaCaseInputSchema)) body: VisaCaseData) {
    return this.visas.create(actor, body);
  }

  @Patch(":id")
  @CheckAbility("update", "VisaCase")
  update(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(visaCaseUpdateSchema)) body: VisaCaseUpdateData) {
    return this.visas.update(actor, id, body);
  }
}
