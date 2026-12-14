import { Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { RequireFeatures } from "../../../core/features/require-features";
import { VisasService } from "../domain/visas.service";

/** `/api/v1/b2c/trips/:id/visas` — the customer's own visa progress on a trip. */
@PortalController("b2c", "trips")
@RequireFeatures("bookings")
export class B2CVisasController {
  constructor(private readonly visas: VisasService) {}

  @Get(":id/visas")
  list(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.visas.listForBooking(actor, id);
  }
}
