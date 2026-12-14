import { Module } from "@nestjs/common";
import { ActivitiesModule } from "../activities/activities.module";
import { CompanyModule } from "../company/company.module";
import { PaymentsModule } from "../payments/payments.module";
import { AdminCreditNotesController } from "./admin/admin-credit-notes.controller";
import { AdminInvoicesController } from "./admin/admin-invoices.controller";
import { CreditNotePdfService } from "./domain/credit-note-pdf.service";
import { CreditNotesService } from "./domain/credit-notes.service";
import { InvoiceLinkService } from "./domain/invoice-links.service";
import { InvoicePdfService } from "./domain/invoice-pdf.service";
import { InvoiceRemindersService } from "./domain/invoice-reminders.service";
import { InvoicesService } from "./domain/invoices.service";
import { PublicCreditNotesController } from "./public/public-credit-notes.controller";
import { PublicInvoicesController } from "./public/public-invoices.controller";

/** Invoices raised by the accountant from an accepted quotation, with a payment entry for every payment made, and email reminders for the ones that go unpaid. */
@Module({
  imports: [ActivitiesModule, CompanyModule, PaymentsModule],
  controllers: [AdminInvoicesController, AdminCreditNotesController, PublicInvoicesController, PublicCreditNotesController],
  providers: [CreditNotesService, CreditNotePdfService, InvoicesService, InvoicePdfService, InvoiceRemindersService, InvoiceLinkService],
  exports: [InvoicesService, InvoiceRemindersService, CreditNotesService],
})
export class InvoicesModule {}
