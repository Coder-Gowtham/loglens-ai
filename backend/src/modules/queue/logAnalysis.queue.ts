import { Queue } from "bullmq";
import { createRedisConnection } from "../../utils/redisConnection.js";

export const LOG_ANALYSIS_QUEUE = "log-analysis";
export const LOG_ANALYSIS_ATTEMPTS = 3;

export type LogAnalysisJobData = {
  logId: string;
  force?: boolean;
};

export const connection = createRedisConnection();

export const logAnalysisQueue = new Queue<LogAnalysisJobData>(LOG_ANALYSIS_QUEUE, {
  connection,
});

export async function addLogAnalysisJob(
  logId: string,
  options: { force?: boolean } = {}
) {
  return logAnalysisQueue.add(
    "analyze-log",
    { logId, force: options.force ?? false },
    {
      attempts: LOG_ANALYSIS_ATTEMPTS,
      backoff: {
        type: "exponential",
        delay: 1000,
      },
      removeOnComplete: true,
      // Keep the most recent failures for inspection without growing forever
      removeOnFail: { count: 1000 },
    }
  );
}
