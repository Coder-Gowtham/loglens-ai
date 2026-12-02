import prisma from "../../config/db.js";
import { env } from "../../config/env.js";
import { redis } from "../../config/redis.js";
import { clearLogsCache, getLogsCacheVersion } from "../../utils/clearLogsCache.js";
import { ApiError } from "../../utils/ApiError.js";
import { fingerprintLog } from "../../utils/logFingerprint.js";
import { publishLogEvent, type LogEventStatus } from "../events/logEvents.js";
import { getProjectById } from "../projects/projects.service.js";

export const LOG_STATUSES = ["pending", "processing", "completed", "failed", "skipped"] as const;
export type LogStatus = (typeof LOG_STATUSES)[number];

function userLogsWhere(userId: string, extra: Record<string, unknown> = {}) {
  return {
    project: { userId },
    ...extra,
  };
}

export async function safeClearLogsCache(userId: string) {
  try {
    await clearLogsCache(userId);
  } catch (error) {
    console.error("Failed to clear logs cache:", error);
  }
}

// Call after any change to a user's logs: invalidates their cached pages first,
// then tells their open dashboards (via Server-Sent Events) to refresh.
export async function notifyLogsChanged(
  userId: string,
  logId: string,
  status: LogEventStatus
) {
  await safeClearLogsCache(userId);
  await publishLogEvent({ userId, logId, status });
}

type RunAnalysisOptions = {
  // Skip reuse of an earlier analysis and always call the AI (used by "Re-analyze")
  force?: boolean;
};

async function runLogAnalysis(logId: string, options: RunAnalysisOptions = {}) {
  if (process.env.USE_QUEUE === "true") {
    try {
      const { addLogAnalysisJob } = await import("../queue/logAnalysis.queue.js");
      await addLogAnalysisJob(logId, options);
    } catch (error) {
      console.error("Failed to enqueue log analysis job:", error);
    }

    return;
  }

  // Direct mode: analyse inside the API process, without blocking the response
  import("../queue/logAnalysis.processor.js")
    .then((module) => module.processLogAnalysis(logId, options))
    .catch((error) => {
      console.error("Direct AI analysis failed:", error);
    });
}

function shouldSkipAnalysis(level: string) {
  return env.aiSkipInfoLogs && level === "info";
}

export async function createLog(
  userId: string,
  data: {
    projectId: string;
    level?: string;
    message: string;
    source?: string;
    metadata?: unknown;
  }
) {
  const project = await getProjectById(data.projectId, userId);

  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  const level = data.level ?? "info";
  const skip = shouldSkipAnalysis(level);

  const log = await prisma.log.create({
    data: {
      projectId: data.projectId,
      level,
      message: data.message,
      source: data.source,
      metadata: data.metadata as object | undefined,
      fingerprint: fingerprintLog({ level, source: data.source, message: data.message }),
      status: skip ? "skipped" : "pending",
    },
  });

  await notifyLogsChanged(userId, log.id, skip ? "skipped" : "pending");

  if (!skip) {
    await runLogAnalysis(log.id);
  }

  return log;
}

export async function getLogs(
  userId: string,
  page = 1,
  limit = 5,
  search = "",
  severity = "all",
  projectId?: string,
  status = "all"
) {
  const safePage = Number(page) || 1;
  const safeLimit = Number(limit) || 5;
  const skip = (safePage - 1) * safeLimit;

  const where: Record<string, unknown> = userLogsWhere(userId);

  if (projectId) {
    where.projectId = projectId;
  }

  if (search.trim()) {
    where.message = {
      contains: search.trim(),
      mode: "insensitive",
    };
  }

  if (status !== "all") {
    where.status = status;
  }

  if (severity && severity !== "all") {
    // Severities are stored lower-case (normalised by the AI response schema),
    // so an exact match can use the LogAnalysis.severity index.
    where.analysis = {
      is: {
        severity: severity.toLowerCase(),
      },
    };
  }

  let cacheVersion = "0";
  try {
    cacheVersion = await getLogsCacheVersion(userId);
  } catch (error) {
    console.error("Redis cache version read failed:", error);
  }

  const cacheKey = `logs:user:${userId}:v${cacheVersion}:page:${safePage}:limit:${safeLimit}:search:${search}:severity:${severity}:status:${status}:project:${
    projectId || "all"
  }`;

  try {
    const cachedLogs = redis ? await redis.get(cacheKey) : null;

    if (cachedLogs) {
      return JSON.parse(cachedLogs);
    }
  } catch (error) {
    console.error("Redis cache read failed:", error);
  }

  const [logs, total] = await Promise.all([
    prisma.log.findMany({
      where,
      skip,
      take: safeLimit,
      orderBy: { createdAt: "desc" },
      include: { analysis: true },
    }),
    prisma.log.count({ where }),
  ]);

  const result = {
    data: logs,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit) || 1,
    },
  };

  try {
    if (redis) await redis.set(cacheKey, JSON.stringify(result), "EX", 60);
  } catch (error) {
    console.error("Redis cache write failed:", error);
  }

  return result;
}

export async function getLogStats(userId: string, projectId?: string) {
  const logWhere = userLogsWhere(userId, projectId ? { projectId } : {});

  let cacheKey: string | null = null;
  try {
    const version = await getLogsCacheVersion(userId);
    cacheKey = `logs:user:${userId}:v${version}:stats:project:${projectId || "all"}`;
    const cached = redis ? await redis.get(cacheKey) : null;
    if (cached) return JSON.parse(cached);
  } catch (error) {
    console.error("Redis stats cache read failed:", error);
  }

  const [total, byStatus, bySeverity] = await Promise.all([
    prisma.log.count({ where: logWhere }),
    prisma.log.groupBy({ by: ["status"], where: logWhere, _count: { _all: true } }),
    prisma.logAnalysis.groupBy({
      by: ["severity"],
      where: { log: logWhere },
      _count: { _all: true },
    }),
  ]);

  const result = {
    total,
    status: Object.fromEntries(byStatus.map((row) => [row.status, row._count._all])),
    severity: Object.fromEntries(bySeverity.map((row) => [row.severity, row._count._all])),
  };

  try {
    if (redis && cacheKey) await redis.set(cacheKey, JSON.stringify(result), "EX", 60);
  } catch (error) {
    console.error("Redis stats cache write failed:", error);
  }

  return result;
}

export async function getLogById(id: string) {
  return prisma.log.findUnique({
    where: { id },
    include: {
      analysis: true,
      project: { select: { userId: true } },
    },
  });
}

export async function getLogByIdForUser(id: string, userId: string) {
  return prisma.log.findFirst({
    where: userLogsWhere(userId, { id }),
    include: { analysis: true },
  });
}

export async function updateLog(
  id: string,
  userId: string,
  data: {
    level?: string;
    message?: string;
    source?: string;
    metadata?: unknown;
  }
) {
  const existing = await getLogByIdForUser(id, userId);

  if (!existing) {
    throw new ApiError(404, "Log not found");
  }

  const fingerprintChanged =
    data.level !== undefined || data.message !== undefined || data.source !== undefined;

  const log = await prisma.log.update({
    where: { id },
    data: {
      ...data,
      metadata: data.metadata as object | undefined,
      ...(fingerprintChanged && {
        fingerprint: fingerprintLog({
          level: data.level ?? existing.level,
          source: data.source ?? existing.source,
          message: data.message ?? existing.message,
        }),
      }),
    },
    include: { analysis: true },
  });

  await notifyLogsChanged(userId, id, "updated");

  return log;
}

export async function deleteLog(id: string, userId: string) {
  const existing = await getLogByIdForUser(id, userId);

  if (!existing) {
    throw new ApiError(404, "Log not found");
  }

  const log = await prisma.log.delete({
    where: { id },
  });

  await notifyLogsChanged(userId, id, "deleted");

  return log;
}

// Also used to analyse a "skipped" info log on request.
export async function reanalyzeLog(id: string, userId: string) {
  const existing = await getLogByIdForUser(id, userId);

  if (!existing) {
    throw new ApiError(404, "Log not found");
  }

  await prisma.log.update({
    where: { id },
    data: {
      status: "pending",
      errorMessage: null,
    },
  });

  await notifyLogsChanged(userId, id, "pending");
  await runLogAnalysis(id, { force: true });
}

// Most recent analysis of a log with the same fingerprint, from the same user's
// logs only (an analysis can quote details of the log it was written for).
export async function findReusableAnalysis(params: {
  fingerprint: string;
  userId: string;
  excludeLogId: string;
}) {
  if (env.aiReuseWindowHours <= 0) return null;

  const since = new Date(Date.now() - env.aiReuseWindowHours * 60 * 60 * 1000);

  return prisma.logAnalysis.findFirst({
    where: {
      updatedAt: { gte: since },
      log: {
        id: { not: params.excludeLogId },
        fingerprint: params.fingerprint,
        project: { userId: params.userId },
      },
    },
    orderBy: { updatedAt: "desc" },
  });
}

export async function markLogProcessing(id: string) {
  return prisma.log.update({
    where: { id },
    data: {
      status: "processing",
      errorMessage: null,
    },
  });
}

export async function markLogCompleted(id: string) {
  return prisma.log.update({
    where: { id },
    data: {
      status: "completed",
      processedAt: new Date(),
      errorMessage: null,
    },
  });
}

export async function markLogFailed(id: string, errorMessage: string) {
  return prisma.log.update({
    where: { id },
    data: {
      status: "failed",
      errorMessage,
      processedAt: new Date(),
    },
  });
}

type SaveLogAnalysisInput = {
  logId: string;
  severity: string;
  category: string;
  summary: string;
  possibleCause: string;
  suggestedFix: string;
  confidenceScore: number;
  reusedFromLogId?: string | null;
};

export async function saveLogAnalysis(data: SaveLogAnalysisInput) {
  const fields = {
    severity: data.severity,
    category: data.category,
    summary: data.summary,
    possibleCause: data.possibleCause,
    suggestedFix: data.suggestedFix,
    confidenceScore: data.confidenceScore,
    reusedFromLogId: data.reusedFromLogId ?? null,
  };

  return prisma.logAnalysis.upsert({
    where: { logId: data.logId },
    update: fields,
    create: { logId: data.logId, ...fields },
  });
}
