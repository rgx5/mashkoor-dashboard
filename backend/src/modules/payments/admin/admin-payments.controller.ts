import { Body, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { gatewayRefundInputSchema, paymentInputSchema, paymentListQuerySchema, paymentRejectSchema, type GatewayRefundData, type PaymentData, type PaymentListQuery } from "@mashkoor/shared";
import { CurrentUser, PortalController } from "../../../core/auth/decorators";
import type { RequestUser } from "../../../core/auth/request-user";
import { CheckAbility } from "../../../core/rbac/policies.guard";
import { ZodPipe } from "../../../core/http/zod.pipe";
import { PaymentsService } from "../domain/payments.service";
import { RefundsService } from "../domain/refunds.service";
import { RequireFeatures } from "../../../core/features/require-features";

/** `/api/v1/admin/payments` — record, verify and reject payments by hand, and send an online payment back through the gateway. */
@PortalController("admin", "payments")
@RequireFeatures("payments")
export class AdminPaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly refunds: RefundsService,
  ) {}

  @Get()
  @CheckAbility("read", "Booking")
  list(@CurrentUser() actor: RequestUser, @Query(new ZodPipe(paymentListQuerySchema)) query: PaymentListQuery) {
    return this.payments.list(actor, query);
  }

  @Get("booking/:bookingId/summary")
  @CheckAbility("read", "Booking")
  summary(@CurrentUser() actor: RequestUser, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    return this.payments.summaryForBooking(actor, bookingId);
  }

  @Post()
  @CheckAbility("collect", "Booking")
  record(@CurrentUser() actor: RequestUser, @Body(new ZodPipe(paymentInputSchema)) body: PaymentData) {
    return this.payments.record(actor, body);
  }

  @Post(":id/verify")
  @CheckAbility("collect", "Booking")
  verify(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string) {
    return this.payments.verify(actor, id);
  }

  /** Refund an online payment through Cashfree. Super Admin and Accounts only (the `refund` permission). */
  @Post(":id/refund")
  @HttpCode(200)
  @CheckAbility("refund", "Booking")
  refund(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(gatewayRefundInputSchema)) body: GatewayRefundData) {
    return this.refunds.request(actor, id, body);
  }

  @Post(":id/reject")
  @CheckAbility("collect", "Booking")
  reject(@CurrentUser() actor: RequestUser, @Param("id", ParseUUIDPipe) id: string, @Body(new ZodPipe(paymentRejectSchema)) body: { reason: string }) {
    return this.payments.reject(actor, id, body.reason);
  }
}
