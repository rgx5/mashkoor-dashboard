import { Module } from "@nestjs/common";
import { AdminAutomationsController } from "./automations.controller";
import { AutomationsService } from "./automations.service";

/** Built-in automations with switches, options, previews and a full run history. */
@Module({ controllers: [AdminAutomationsController], providers: [AutomationsService], exports: [AutomationsService] })
export class AutomationsModule {}