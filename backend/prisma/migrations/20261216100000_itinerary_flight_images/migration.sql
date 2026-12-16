-- Screenshots of flight details attached to a quotation. Additive only.
CREATE TABLE "ItineraryImage" (
    "id" UUID NOT NULL,
    "itineraryId" UUID NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "caption" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ItineraryImage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ItineraryImage_itineraryId_createdAt_idx" ON "ItineraryImage"("itineraryId", "createdAt");

ALTER TABLE "ItineraryImage" ADD CONSTRAINT "ItineraryImage_itineraryId_fkey" FOREIGN KEY ("itineraryId") REFERENCES "Itinerary"("id") ON DELETE CASCADE ON UPDATE CASCADE;
