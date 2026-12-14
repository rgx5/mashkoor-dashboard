-- CreateEnum
CREATE TYPE "AutomationTrigger" AS ENUM ('SCHEDULE', 'MANUAL', 'PREVIEW');

-- CreateEnum
CREATE TYPE "AutomationRunStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "AutomationOutcome" AS ENUM ('SENT', 'TASK', 'SKIPPED', 'FAILED', 'WOULD_ACT');

-- CreateTable
CREATE TABLE "AutomationRule" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL DEFAULT '{}',
    "lastRunAt" TIMESTAMP(3),
    "lastSummary" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" UUID,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AutomationRun" (
    "id" UUID NOT NULL,
    "ruleKey" TEXT NOT NULL,
    "trigger" "AutomationTrigger" NOT NULL,
    "status" "AutomationRunStatus" NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "considered" INTEGER NOT NULL DEFAULT 0,
    "acted" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "error" TEXT,
    "startedById" UUID,

    CONSTRAINT "AutomationRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationAction" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "ruleKey" TEXT NOT NULL,
    "outcome" "AutomationOutcome" NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "detail" TEXT,
    "dedupeKey" TEXT,
    "customerKey" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutomationRun_ruleKey_startedAt_idx" ON "AutomationRun"("ruleKey", "startedAt");

-- CreateIndex
CREATE INDEX "AutomationRun_startedAt_idx" ON "AutomationRun"("startedAt");

-- CreateIndex
CREATE INDEX "AutomationAction_ruleKey_dedupeKey_idx" ON "AutomationAction"("ruleKey", "dedupeKey");

-- CreateIndex
CREATE INDEX "AutomationAction_customerKey_at_idx" ON "AutomationAction"("customerKey", "at");

-- CreateIndex
CREATE INDEX "AutomationAction_ruleKey_at_idx" ON "AutomationAction"("ruleKey", "at");

-- CreateIndex
CREATE INDEX "AutomationAction_runId_idx" ON "AutomationAction"("runId");

-- AddForeignKey
ALTER TABLE "AutomationAction" ADD CONSTRAINT "AutomationAction_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AutomationRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
