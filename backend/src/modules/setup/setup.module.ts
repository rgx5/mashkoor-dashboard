import { Module } from "@nestjs/common";
import { AdminSetupController, PublicSetupController } from "./setup.controllers";
import { SetupService } from "./setup.service";

/** First-run setup wizard (the first Super Admin) and the dashboard's "Getting started" checklist. */
@Module({ controllers: [PublicSetupController, AdminSetupController], providers: [SetupService] })
export class SetupModule {}
