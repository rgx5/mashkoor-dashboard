-- CreateEnum
CREATE TYPE "VisaStatus" AS ENUM ('NOT_STARTED', 'DOCS_PENDING', 'SUBMITTED', 'APPROVED', 'REJECTED', 'EXPIRED');

-- CreateTable
CREATE TABLE "VisaCase" (
    "id" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "travelerId" UUID NOT NULL,
    "country" TEXT NOT NULL,
    "visaType" TEXT,
    "status" "VisaStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "checklist" JSONB NOT NULL DEFAULT '[]',
    "referenceNumber" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decisionAt" TIMESTAMP(3),
    "expiryDate" DATE,
    "rejectionReason" TEXT,
    "notes" TEXT,
    "assignedToId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID,

    CONSTRAINT "VisaCase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VisaCase_bookingId_idx" ON "VisaCase"("bookingId");

-- CreateIndex
CREATE INDEX "VisaCase_travelerId_idx" ON "VisaCase"("travelerId");

-- CreateIndex
CREATE INDEX "VisaCase_status_assignedToId_idx" ON "VisaCase"("status", "assignedToId");

-- AddForeignKey
ALTER TABLE "VisaCase" ADD CONSTRAINT "VisaCase_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisaCase" ADD CONSTRAINT "VisaCase_travelerId_fkey" FOREIGN KEY ("travelerId") REFERENCES "Traveler"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisaCase" ADD CONSTRAINT "VisaCase_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
