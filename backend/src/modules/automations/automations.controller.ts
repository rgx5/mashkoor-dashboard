import { Body, Get, HttpCode, Param, Post, Put, Query } from "@nestjs/common";
import { automationActionQuerySchema, automationControlSchema, type AutomationControl, automationRuleInputSchema, automationRunQuerySchema, type AutomationRuleInput } from "@mashkoor/shared";
import { z } from "zod";
import { CurrentUser, PortalController } from "../../core/auth/decorators";
import type { RequestUser } from "../../core/auth/request-user";
import { ZodPipe } from "../../core/http/zod.pipe";
import { CheckAbility } from "../../core/rbac/policies.guard";
import { AutomationsService } from "./automations.service";

/** `/api/v1/admin/automations`: see what runs and when, change every option, preview, and run by hand: the provider only. The history is readable by the agency's administrator. */
@PortalController("admin", "automations")
export class AdminAutomationsController {
  constructor(private readonly automations: AutomationsService) {}

  @Get()
  @CheckAbility("manage", "System")
  overview() {
    return this.automations.overview();
  }

  @Put("control")
  @CheckAbility("manage", "System")
  control(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(automationControlSchema)) body: AutomationControl) {
    return this.automations.saveControl(actor, body);
  }

  @Put("rules/:key")
  @CheckAbility("manage", "System")
  rule(@CurrentUser() actor: RequestUser, @Param("key") key: string, @Body(new ZodPipe(automationRuleInputSchema)) body: AutomationRuleInput) {
    return this.automations.saveRule(actor, key, body);
  }

  /** Lists what the rule would do right now. Sends nothing and creates nothing. */
  @Post("rules/:key/preview")
  @HttpCode(200)
  @CheckAbility("manage", "System")
  preview(@CurrentUser() actor: RequestUser, @Param("key") key: string) {
    return this.automations.run(key, "PREVIEW", { actor });
  }

  @Post("rules/:key/run")
  @HttpCode(200)
  @CheckAbility("manage", "System")
  runNow(@CurrentUser() actor: RequestUser, @Param("key") key: string) {
    return this.automations.run(key, "MANUAL", { actor });
  }

  @Get("runs")
  @CheckAbility("read", "AutomationLog")
  runs(@Query(new ZodPipe(automationRunQuerySchema)) query: z.output<typeof automationRunQuerySchema>) {
    return this.automations.listRuns(query);
  }

  @Get("runs/:id")
  @CheckAbility("read", "AutomationLog")
  run(@Param("id") id: string) {
    return this.automations.getRun(id);
  }

  @Get("actions")
  @CheckAbility("read", "AutomationLog")
  actions(@Query(new ZodPipe(automationActionQuerySchema)) query: z.output<typeof automationActionQuerySchema>) {
    return this.automations.listActions(query);
  }
}