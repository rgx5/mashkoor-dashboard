import { Module } from "@nestjs/common";
import { AdminSuppliersController } from "./admin/admin-suppliers.controller";
import { SuppliersService } from "./domain/suppliers.service";

/** Who trips are bought from. Booking items and supplier payments point at these records. */
@Module({
  controllers: [AdminSuppliersController],
  providers: [SuppliersService],
  exports: [SuppliersService],
})
export class SuppliersModule {}
