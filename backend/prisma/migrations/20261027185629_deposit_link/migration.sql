-- AlterTable
ALTER TABLE "PaymentLink" ADD COLUMN     "itineraryId" UUID;

-- CreateIndex
CREATE INDEX "PaymentLink_itineraryId_idx" ON "PaymentLink"("itineraryId");
