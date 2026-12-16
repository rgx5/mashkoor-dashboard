-- A flight photo now belongs to one air-ticket item on the quotation.
ALTER TABLE "ItineraryImage" ADD COLUMN "lineId" TEXT;
