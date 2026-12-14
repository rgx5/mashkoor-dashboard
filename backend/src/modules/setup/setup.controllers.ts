import { Body, Controller, Get, HttpCode, Post } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { setupAdminSchema, type SetupAdminInput } from "@mashkoor/shared";
import { CurrentUser, Public, PortalController } from "../../core/auth/decorators";
import type { RequestUser } from "../../core/auth/request-user";
import { ZodPipe } from "../../core/http/zod.pipe";
import { CheckAbility } from "../../core/rbac/policies.guard";
import { SetupService } from "./setup.service";

/** `/api/v1/public/setup` — first-run only: is this a brand-new install, and create its first Super Admin. */
@ApiTags("public · setup")
@Public()
@Controller("public/setup")
export class PublicSetupController {
  constructor(private readonly setup: SetupService) {}

  @Get("status")
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  status() {
    return this.setup.status();
  }

  // Strict: this is the one unauthenticated route that creates an account, and it only works until the first admin exists.
  @Post("admin")
  @HttpCode(201)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createAdmin(@Body(new ZodPipe(setupAdminSchema)) body: SetupAdminInput) {
    return this.setup.createFirstAdmin(body);
  }
}

/** `/api/v1/admin/setup` — the "Getting started" checklist on the dashboard. */
@PortalController("admin", "setup")
export class AdminSetupController {
  constructor(private readonly setup: SetupService) {}

  @Get("checklist")
  @CheckAbility("update", "Setting")
  checklist() {
    return this.setup.checklist();
  }

  @Post("checklist/dismiss")
  @HttpCode(204)
  @CheckAbility("update", "Setting")
  async dismiss(@CurrentUser() actor: RequestUser) {
    await this.setup.dismissChecklist(actor);
  }
}
