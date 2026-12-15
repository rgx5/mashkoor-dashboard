import { Body, Get, HttpCode, Post, Put } from "@nestjs/common";
import { gatewaySettingsInputSchema, type GatewaySettingsInput } from "@mashkoor/shared";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { RequireFeatures } from "../../../core/features/require-features";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { CheckAbility } from "../../../core/rbac/policies.guard";
import { GatewayConfigService } from "../gateway/gateway-config.service";

/** `/api/v1/admin/payment-gateway` — connect Cashfree: save the keys (stored encrypted) and check they work. */
@PortalController("admin", "payment-gateway")
@RequireFeatures("payments")
export class AdminGatewayController {
  constructor(private readonly gateway: GatewayConfigService) {}

  @Get()
  @CheckAbility("manage", "System")
  get() {
    return this.gateway.settings();
  }

  @Put()
  @CheckAbility("manage", "System")
  save(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(gatewaySettingsInputSchema)) body: GatewaySettingsInput) {
    return this.gateway.save(actor, body);
  }

  @Post("test")
  @HttpCode(200)
  @CheckAbility("manage", "System")
  test(@CurrentUser() actor: RequestUser) {
    return this.gateway.test(actor);
  }
}
