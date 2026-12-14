import { Module } from "@nestjs/common";
import { AdminGatewayController } from "./admin/admin-gateway.controller";
import { AdminPaymentsController } from "./admin/admin-payments.controller";
import { PaymentLinksService } from "./domain/payment-links.service";
import { PaymentsService } from "./domain/payments.service";
import { RefundsService } from "./domain/refunds.service";
import { GatewayConfigService } from "./gateway/gateway-config.service";
import { MockPaymentGateway } from "./gateway/mock-gateway";
import { AdminPaymentLinksController, PaymentWebhookController, PublicPayController } from "./payment-links.controllers";

/** M11 · Payments: offline collections, payment links, and online payment through Razorpay (or a mock gateway in development). */
@Module({
  controllers: [AdminPaymentsController, AdminGatewayController, AdminPaymentLinksController, PublicPayController, PaymentWebhookController],
  providers: [PaymentsService, PaymentLinksService, RefundsService, MockPaymentGateway, GatewayConfigService],
  exports: [PaymentsService, PaymentLinksService, RefundsService, GatewayConfigService],
})
export class PaymentsModule {}
