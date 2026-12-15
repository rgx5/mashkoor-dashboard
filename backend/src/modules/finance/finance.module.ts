import { Module } from "@nestjs/common";
import { AdminFinanceController } from "./admin/admin-finance.controller";
import { FinanceService } from "./domain/finance.service";
import { PeriodLockService } from "./domain/period-lock.service";
import { ReconciliationService } from "./domain/reconciliation.service";

/** Accounts: the ledger of every rupee in and out, supplier payments and expenses, what is owed each way, and whether the records agree. */
@Module({
  controllers: [AdminFinanceController],
  providers: [FinanceService, PeriodLockService, ReconciliationService],
  exports: [FinanceService, ReconciliationService],
})
export class FinanceModule {}
