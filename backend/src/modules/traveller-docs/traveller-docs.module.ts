import { Module } from "@nestjs/common";
import { BookingsModule } from "../bookings/bookings.module";
import { CompanyModule } from "../company/company.module";
import { CustomersModule } from "../customers/customers.module";
import { AdminTravellerDocumentsController } from "./admin/admin-traveller-documents.controller";
import { PublicDocumentLinksController } from "./public/public-document-links.controller";
import { UploadLinkService } from "./domain/upload-link.service";
import { TravellerDocumentsService } from "./domain/traveller-documents.service";

/** Passports, photos and other traveller papers, and the per-booking checklist of what is still needed. */
@Module({
  imports: [BookingsModule, CompanyModule, CustomersModule],
  controllers: [AdminTravellerDocumentsController, PublicDocumentLinksController],
  providers: [TravellerDocumentsService, UploadLinkService],
  exports: [TravellerDocumentsService],
})
export class TravellerDocsModule {}
