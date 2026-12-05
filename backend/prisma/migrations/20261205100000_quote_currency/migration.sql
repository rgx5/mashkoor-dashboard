-- Final amount of a quotation in another currency. Additive only; existing quotations stay in rupees.
ALTER TABLE "Itinerary" ADD COLUMN "quoteCurrency" TEXT NOT NULL DEFAULT 'INR',
ADD COLUMN "quoteFxRate" DOUBLE PRECISION,
ADD COLUMN "quoteAmount" DOUBLE PRECISION;
