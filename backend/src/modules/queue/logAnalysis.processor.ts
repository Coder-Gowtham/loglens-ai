import * as logService from "../logs/logs.service.js";
import { analyzeLogMessage } from "../ai/ai.service.js";
import { fingerprintLog } from "../../utils/logFingerprint.js";

export type ProcessOptions = {
  // Always call the AI, even if an earlier analysis of the same error exists
  force?: boolean;
  // False while the queue will still retry this job. Only the last attempt marks
  // the log as failed, so its status doesn't flicker failed → processing.
  isFinalAttempt?: boolean;
};

export type LogAnalysisResult = {
  success: boolean;
  logId: string;
  reusedFromLogId: string | null;
  processedAt: string;
};

// Analyses one log. Shared by the BullMQ worker (queue mode) and the API
// process (direct mode), so both behave the same way.
export async function processLogAnalysis(
  logId: string,
  options: ProcessOptions = {}
): Promise<LogAnalysisResult> {
  const { force = false, isFinalAttempt = true } = options;

  if (!logId) {
    throw new Error("logId is required");
  }

  const log = await logService.getLogById(logId);

  if (!log) {
    throw new Error(`Log not found: ${logId}`);
  }

  const ownerId = log.project.userId;

  // Logs created before fingerprints existed get one on first analysis
  const fingerprint =
    log.fingerprint ??
    fingerprintLog({ level: log.level, source: log.source, message: log.message });

  try {
    await logService.markLogProcessing(logId);
    await logService.notifyLogsChanged(ownerId, logId, "processing");

    // 1. Reuse: the same error was already analysed for this user recently
    if (!force) {
      const previous = await logService.findReusableAnalysis({
        fingerprint,
        userId: ownerId,
        excludeLogId: logId,
      });

      if (previous) {
        const reusedFromLogId = previous.reusedFromLogId ?? previous.logId;

        await logService.saveLogAnalysis({
          logId,
          severity: previous.severity,
          category: previous.category,
          summary: previous.summary,
          possibleCause: previous.possibleCause,
          suggestedFix: previous.suggestedFix,
          confidenceScore: previous.confidenceScore,
          reusedFromLogId,
        });

        await logService.markLogCompleted(logId);
        await logService.notifyLogsChanged(ownerId, logId, "completed");

        console.log(`[Analysis] Reused analysis of ${reusedFromLogId} for ${logId} (no AI call)`);

        return {
          success: true,
          logId,
          reusedFromLogId,
          processedAt: new Date().toISOString(),
        };
      }
    }

    // 2. Ask the AI
    const analysis = await analyzeLogMessage({
      message: log.message,
      level: log.level,
      source: log.source,
      metadata: log.metadata,
    });

    await logService.saveLogAnalysis({
      logId,
      ...analysis,
      reusedFromLogId: null,
    });

    await logService.markLogCompleted(logId);
    await logService.notifyLogsChanged(ownerId, logId, "completed");

    console.log(`[Analysis] Completed AI analysis for ${logId}`);

    return {
      success: true,
      logId,
      reusedFromLogId: null,
      processedAt: new Date().toISOString(),
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown AI analysis error";

    if (isFinalAttempt) {
      await logService.markLogFailed(logId, message);
      await logService.notifyLogsChanged(ownerId, logId, "failed");
      console.error(`[Analysis] Failed for ${logId}:`, message);
    } else {
      console.warn(`[Analysis] Attempt failed for ${logId}, will retry:`, message);
    }

    throw error;
  }
}
