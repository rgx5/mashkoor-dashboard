import { Module } from "@nestjs/common";
import { BookingsModule } from "../bookings/bookings.module";
import { TravellerDocsModule } from "../traveller-docs/traveller-docs.module";
import { AdminVisasController } from "./admin/admin-visas.controller";
import { B2BVisasController } from "./b2b/b2b-visas.controller";
import { B2CVisasController } from "./b2c/b2c-visas.controller";
import { VisasService } from "./domain/visas.service";

/** Visa and document tracking. */
@Module({
  imports: [BookingsModule, TravellerDocsModule],
  controllers: [AdminVisasController, B2CVisasController, B2BVisasController],
  providers: [VisasService],
  exports: [VisasService],
})
export class VisasModule {}
