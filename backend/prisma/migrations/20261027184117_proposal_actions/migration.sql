-- AlterTable
ALTER TABLE "Itinerary" ADD COLUMN     "acceptedDevice" TEXT,
ADD COLUMN     "acceptedIp" TEXT,
ADD COLUMN     "declineReason" TEXT,
ADD COLUMN     "declinedAt" TIMESTAMP(3),
ADD COLUMN     "lastViewAlertAt" TIMESTAMP(3),
ADD COLUMN     "showBreakup" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "ItineraryView" (
    "id" UUID NOT NULL,
    "itineraryId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "device" TEXT,

    CONSTRAINT "ItineraryView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ItineraryView_itineraryId_at_idx" ON "ItineraryView"("itineraryId", "at");

-- AddForeignKey
ALTER TABLE "ItineraryView" ADD CONSTRAINT "ItineraryView_itineraryId_fkey" FOREIGN KEY ("itineraryId") REFERENCES "Itinerary"("id") ON DELETE CASCADE ON UPDATE CASCADE;
