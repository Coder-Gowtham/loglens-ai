-- Trigram support for case-insensitive "contains" search on Log.message
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "Log_projectId_createdAt_idx" ON "Log"("projectId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Log_message_idx" ON "Log" USING GIN ("message" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "LogAnalysis_severity_idx" ON "LogAnalysis"("severity");

-- CreateIndex
CREATE INDEX "Project_userId_createdAt_idx" ON "Project"("userId", "createdAt");
