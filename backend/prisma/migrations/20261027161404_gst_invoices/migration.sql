-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "billingAddress" TEXT,
ADD COLUMN     "gstin" TEXT;

-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "gst" JSONB,
ADD COLUMN     "placeOfSupply" TEXT;
