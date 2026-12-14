import { Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { CheckAbility } from "../rbac/policies.guard";
import { CurrentUser, PortalController } from "./decorators";
import type { RequestUser } from "./request-user";
import { SecurityService } from "./security.service";

/**
 * `/api/v1/admin/security`. The `me` routes are for every staff member and only ever touch the caller's own account.
 * The others belong to whoever may change staff accounts (the administrator).
 */
@PortalController("admin", "security")
export class AdminSecurityController {
  constructor(private readonly security: SecurityService) {}

  @Get("me")
  mine(@CurrentUser() actor: RequestUser) {
    return this.security.mine(actor);
  }

  @Delete("me/sessions/:sessionId")
  @HttpCode(204)
  async endMine(@CurrentUser() actor: RequestUser, @Param("sessionId", ParseUUIDPipe) sessionId: string) {
    await this.security.endSession(actor, sessionId);
  }

  @Post("me/sessions/end-others")
  @HttpCode(200)
  endOthers(@CurrentUser() actor: RequestUser) {
    return this.security.endOtherSessions(actor);
  }

  @Get("team")
  @CheckAbility("update", "User")
  team() {
    return this.security.overview();
  }

  @Post("users/:id/sessions/end")
  @HttpCode(204)
  @CheckAbility("update", "User")
  async endAll(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    await this.security.endAllSessions(actor, id);
  }
}
