import { Job, Worker } from "bullmq";
import { env } from "../../config/env.js";
import { createRedisConnection } from "../../utils/redisConnection.js";
import * as logService from "../logs/logs.service.js";
import {
  LOG_ANALYSIS_ATTEMPTS,
  LOG_ANALYSIS_QUEUE,
  type LogAnalysisJobData,
} from "./logAnalysis.queue.js";
import { processLogAnalysis, type LogAnalysisResult } from "./logAnalysis.processor.js";

export { processLogAnalysis };

function maxAttempts(job: Job) {
  return job.opts.attempts ?? LOG_ANALYSIS_ATTEMPTS;
}

async function processLogAnalysisJob(
  job: Job<LogAnalysisJobData>
): Promise<LogAnalysisResult> {
  // attemptsMade counts earlier failed attempts of this job
  const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts(job);

  return processLogAnalysis(job.data.logId, {
    force: job.data.force ?? false,
    isFinalAttempt,
  });
}

const shouldStartWorker = process.env.USE_QUEUE === "true";

export let logAnalysisWorker: Worker<LogAnalysisJobData, LogAnalysisResult> | null = null;

if (shouldStartWorker) {
  const connection = createRedisConnection();

  logAnalysisWorker = new Worker<LogAnalysisJobData, LogAnalysisResult>(
    LOG_ANALYSIS_QUEUE,
    processLogAnalysisJob,
    {
      connection,
      // Several logs are analysed in parallel...
      concurrency: env.workerConcurrency,
      // ...but never more than this many jobs per minute, to stay within OpenAI rate limits
      limiter: {
        max: env.aiMaxJobsPerMinute,
        duration: 60_000,
      },
      // AI calls can take a while; renew the job lock well before it could expire
      lockDuration: 60_000,
      stalledInterval: 60_000,
      maxStalledCount: 1,
    }
  );

  logAnalysisWorker.on("ready", () => {
    console.log(
      `[Worker] Log analysis worker is ready (concurrency ${env.workerConcurrency}, max ${env.aiMaxJobsPerMinute} jobs/min)`
    );
  });

  logAnalysisWorker.on("completed", (job, result) => {
    const how = result.reusedFromLogId ? "reused analysis" : "AI analysis";
    console.log(`[Worker] Job ${job.id} completed (${how}) for log ${result.logId}`);
  });

  logAnalysisWorker.on("failed", async (job, err) => {
    if (!job) return;

    const final = job.attemptsMade >= maxAttempts(job);
    console.error(
      `[Worker] Job ${job.id} attempt ${job.attemptsMade}/${maxAttempts(job)} failed: ${err.message}`
    );

    if (!final) return;

    // The processor normally records the failure itself. This covers errors thrown
    // before it got that far (e.g. the database was unreachable).
    try {
      const log = await logService.getLogById(job.data.logId);

      if (log && log.status !== "failed") {
        await logService.markLogFailed(log.id, err.message);
        await logService.notifyLogsChanged(log.project.userId, log.id, "failed");
      }
    } catch (error) {
      console.error("[Worker] Failed to record job failure:", error);
    }
  });

  logAnalysisWorker.on("error", (err) => {
    console.error("[Worker] Worker error:", err.message);

    if (
      err.message.includes("max requests limit exceeded") ||
      err.message.includes("ERR max requests limit exceeded")
    ) {
      console.error(
        "[Worker] Redis request limit exceeded. Disable queue with USE_QUEUE=false or upgrade Redis."
      );
    }
  });
} else {
  console.log("[Worker] Queue disabled. Worker not started.");
}
