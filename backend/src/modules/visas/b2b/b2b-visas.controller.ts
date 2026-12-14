import { Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { RequireFeatures } from "../../../core/features/require-features";
import { VisasService } from "../domain/visas.service";

/** `/api/v1/b2b/bookings/:id/visas` — a partner's view of visa progress on their booking. */
@PortalController("b2b", "bookings")
@RequireFeatures("bookings")
export class B2BVisasController {
  constructor(private readonly visas: VisasService) {}

  @Get(":id/visas")
  list(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.visas.listForBooking(actor, id);
  }
}
