-- Additive only: the previous version of the app runs against this database unchanged.

CREATE TYPE "SupplierType" AS ENUM ('HOTEL', 'AIRLINE', 'DMC', 'TRANSPORT', 'VISA', 'INSURANCE', 'OTHER');

ALTER TABLE "BookingItem" ADD COLUMN     "confirmationNo" TEXT,
ADD COLUMN     "supplierId" UUID;

ALTER TABLE "FinanceEntry" ADD COLUMN     "supplierId" UUID;

CREATE TABLE "Supplier" (
    "id" UUID NOT NULL,
    "refNo" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "type" "SupplierType" NOT NULL DEFAULT 'OTHER',
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "city" TEXT,
    "gstin" TEXT,
    "pan" TEXT,
    "paymentTermsDays" INTEGER,
    "notes" TEXT,
    "archivedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Supplier_refNo_key" ON "Supplier"("refNo");

CREATE UNIQUE INDEX "Supplier_nameKey_key" ON "Supplier"("nameKey");

CREATE INDEX "Supplier_archivedAt_name_idx" ON "Supplier"("archivedAt", "name");

CREATE INDEX "BookingItem_supplierId_idx" ON "BookingItem"("supplierId");

CREATE INDEX "FinanceEntry_supplierId_idx" ON "FinanceEntry"("supplierId");

ALTER TABLE "BookingItem" ADD CONSTRAINT "BookingItem_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "FinanceEntry" ADD CONSTRAINT "FinanceEntry_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Switch the new Suppliers area on for the people who already work with bookings or accounts and whose role uses it.
-- Administrators have every area anyway.
UPDATE "User" SET "featureAccess" = array_append("featureAccess", 'suppliers')
WHERE "type" = 'STAFF'
  AND "role" IN ('OPS_MANAGER', 'ACCOUNTS', 'VISA_DOCS')
  AND "featureAccess" && ARRAY['bookings', 'accounts']
  AND NOT ('suppliers' = ANY("featureAccess"));
