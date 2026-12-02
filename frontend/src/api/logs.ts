import { apiRequest } from "../services/api";

export type LogAnalysis = {
  id: string;
  summary?: string;
  severity?: string;
  possibleCause?: string;
  suggestedFix?: string;
  category?: string;
  confidenceScore?: number;
  reusedFromLogId?: string | null;
  createdAt?: string;
};

export type LogLevel = "info" | "warning" | "error";

export type Log = {
  id: string;
  level: string;
  message: string;
  source?: string;
  // pending | processing | completed | failed | skipped
  status: string;
  errorMessage?: string | null;
  createdAt: string;
  processedAt?: string | null;
  analysis?: LogAnalysis | null;
};

type LogsResponse = {
  data: Log[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
};

type LogResponse = {
  data: Log;
};

export type LogFilter = "all" | "high" | "medium" | "low" | "skipped" | "failed";

export type LogStats = {
  total: number;
  status: Partial<Record<string, number>>;
  severity: Partial<Record<string, number>>;
};

export async function getLogs(params: {
  page: number;
  limit: number;
  search: string;
  filter: LogFilter;
  projectId?: string;
}) {
  const query = new URLSearchParams({
    page: String(params.page),
    limit: String(params.limit),
    search: params.search,
  });

  if (params.filter === "skipped" || params.filter === "failed") {
    query.set("status", params.filter);
  } else if (params.filter !== "all") {
    query.set("severity", params.filter);
  }

  if (params.projectId) {
    query.set("projectId", params.projectId);
  }

  return apiRequest<LogsResponse>(`/logs?${query.toString()}`);
}

export async function getLogStats(projectId?: string) {
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return apiRequest<{ data: LogStats }>(`/logs/stats${query}`);
}

export async function deleteLog(logId: string) {
  return apiRequest<{ message: string }>(`/logs/${logId}`, { method: "DELETE" });
}

export async function createLog(payload: {
  projectId: string;
  level?: LogLevel;
  message: string;
  source?: string;
}) {
  return apiRequest<LogResponse>("/logs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function reanalyzeLog(logId: string) {
  return apiRequest<{ message: string }>(`/logs/${logId}/reanalyze`, {
    method: "POST",
  });
}
