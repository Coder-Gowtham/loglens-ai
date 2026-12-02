-- AlterTable
ALTER TABLE "Log" ADD COLUMN "fingerprint" TEXT;

-- AlterTable
ALTER TABLE "LogAnalysis" ADD COLUMN "reusedFromLogId" TEXT;

-- CreateIndex
CREATE INDEX "Log_fingerprint_idx" ON "Log"("fingerprint");
