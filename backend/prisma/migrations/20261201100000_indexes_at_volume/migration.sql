-- Additive only. Building an index holds back writes to its table while it runs: a few seconds at hundreds of
-- thousands of rows, so apply it during a quiet period.

CREATE INDEX "Booking_travelFrom_idx" ON "Booking"("travelFrom");

CREATE INDEX "Invoice_status_dueDate_idx" ON "Invoice"("status", "dueDate");

CREATE INDEX "Itinerary_leadId_updatedAt_idx" ON "Itinerary"("leadId", "updatedAt");

CREATE INDEX "Lead_stage_priority_nextFollowUpAt_createdAt_idx" ON "Lead"("stage", "priority", "nextFollowUpAt", "createdAt" DESC);

CREATE INDEX "Lead_stage_stageChangedAt_idx" ON "Lead"("stage", "stageChangedAt");

-- These two answer "what has been collected" from the index alone.
CREATE INDEX "Payment_bookingId_status_direction_amount_idx" ON "Payment"("bookingId", "status", "direction", "amount");

CREATE INDEX "Payment_invoiceId_status_direction_amount_idx" ON "Payment"("invoiceId", "status", "direction", "amount");

CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");
