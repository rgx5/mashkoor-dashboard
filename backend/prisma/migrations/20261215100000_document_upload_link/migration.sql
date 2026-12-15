-- CreateEnum
CREATE TYPE "UploadVerifyMode" AS ENUM ('EMAIL', 'PIN');

-- CreateTable
CREATE TABLE "DocumentUploadLink" (
    "id" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEnc" TEXT NOT NULL,
    "verifyMode" "UploadVerifyMode" NOT NULL DEFAULT 'EMAIL',
    "pinHash" TEXT,
    "codeHash" TEXT,
    "codeExpiresAt" TIMESTAMP(3),
    "codeSentAt" TIMESTAMP(3),
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentUploadLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DocumentUploadLink_bookingId_key" ON "DocumentUploadLink"("bookingId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentUploadLink_tokenHash_key" ON "DocumentUploadLink"("tokenHash");

-- AddForeignKey
ALTER TABLE "DocumentUploadLink" ADD CONSTRAINT "DocumentUploadLink_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

