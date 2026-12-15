-- CreateEnum
CREATE TYPE "TravellerDocumentKind" AS ENUM ('PASSPORT', 'PHOTO', 'PAN', 'VACCINATION', 'RELATIONSHIP_PROOF', 'VISA', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentReviewStatus" AS ENUM ('UPLOADED', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "TravellerDocument" (
    "id" UUID NOT NULL,
    "travelerId" UUID NOT NULL,
    "kind" "TravellerDocumentKind" NOT NULL,
    "label" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "expiresOn" DATE,
    "status" "DocumentReviewStatus" NOT NULL DEFAULT 'UPLOADED',
    "rejectReason" TEXT,
    "uploadedById" UUID,
    "reviewedById" UUID,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravellerDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentChecklist" (
    "id" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "templateName" TEXT,
    "dueDate" DATE,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentChecklist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentChecklistItem" (
    "id" UUID NOT NULL,
    "checklistId" UUID NOT NULL,
    "travelerId" UUID NOT NULL,
    "kind" "TravellerDocumentKind" NOT NULL,
    "label" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "documentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TravellerDocument_storageKey_key" ON "TravellerDocument"("storageKey");

-- CreateIndex
CREATE INDEX "TravellerDocument_travelerId_kind_idx" ON "TravellerDocument"("travelerId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentChecklist_bookingId_key" ON "DocumentChecklist"("bookingId");

-- CreateIndex
CREATE INDEX "DocumentChecklistItem_documentId_idx" ON "DocumentChecklistItem"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentChecklistItem_checklistId_travelerId_kind_label_key" ON "DocumentChecklistItem"("checklistId", "travelerId", "kind", "label");

-- AddForeignKey
ALTER TABLE "TravellerDocument" ADD CONSTRAINT "TravellerDocument_travelerId_fkey" FOREIGN KEY ("travelerId") REFERENCES "Traveler"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentChecklist" ADD CONSTRAINT "DocumentChecklist_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentChecklistItem" ADD CONSTRAINT "DocumentChecklistItem_checklistId_fkey" FOREIGN KEY ("checklistId") REFERENCES "DocumentChecklist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentChecklistItem" ADD CONSTRAINT "DocumentChecklistItem_travelerId_fkey" FOREIGN KEY ("travelerId") REFERENCES "Traveler"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentChecklistItem" ADD CONSTRAINT "DocumentChecklistItem_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "TravellerDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

