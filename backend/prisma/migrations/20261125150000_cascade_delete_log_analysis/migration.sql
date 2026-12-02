-- DropForeignKey
ALTER TABLE "LogAnalysis" DROP CONSTRAINT "LogAnalysis_logId_fkey";

-- AddForeignKey
ALTER TABLE "LogAnalysis" ADD CONSTRAINT "LogAnalysis_logId_fkey" FOREIGN KEY ("logId") REFERENCES "Log"("id") ON DELETE CASCADE ON UPDATE CASCADE;
