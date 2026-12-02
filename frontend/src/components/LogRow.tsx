import { useState } from "react";
import type { Log } from "../api/logs";
import { formatDateTime, timeAgo } from "../utils/time";
import { CopyButton } from "./CopyButton";

type LogRowProps = {
  log: Log;
  analyzing: boolean;
  onAnalyze: (logId: string) => void;
  onDelete: (logId: string) => Promise<void>;
};

const SEVERITY_LABEL: Record<string, string> = { high: "High", medium: "Medium", low: "Low" };
const STATUS_LABEL: Record<string, string> = {
  pending: "Queued",
  processing: "Analyzing",
  failed: "Analysis failed",
  skipped: "Not analyzed",
};

function rowTone(log: Log) {
  if (log.analysis?.severity && SEVERITY_LABEL[log.analysis.severity]) return log.analysis.severity;
  if (log.status === "failed") return "failed";
  return "none";
}

export function LogRow({ log, analyzing, onAnalyze, onDelete }: LogRowProps) {
  const [open, setOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const analysis = log.analysis;
  const tone = rowTone(log);
  const inProgress = log.status === "pending" || log.status === "processing";
  const detailId = `log-detail-${log.id}`;
  const confidence =
    typeof analysis?.confidenceScore === "number" ? Math.round(analysis.confidenceScore * 100) : null;

  async function handleDelete() {
    setDeleting(true);
    try {
      await onDelete(log.id);
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  return (
    <li className={`log-row tone-${tone} ${open ? "is-open" : ""}`}>
      <button
        type="button"
        className="log-row-head"
        aria-expanded={open}
        aria-controls={detailId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="log-severity">
          {analysis?.severity ? SEVERITY_LABEL[analysis.severity] ?? analysis.severity : "–"}
        </span>

        <span className="log-main">
          <span className="log-text">{log.message}</span>
          <span className="log-meta">
            {log.source && <span className="log-source">{log.source}</span>}
            <span className={`log-level level-${log.level}`}>{log.level}</span>
            <time dateTime={log.createdAt} title={formatDateTime(log.createdAt)}>
              {timeAgo(log.createdAt)}
            </time>
            {STATUS_LABEL[log.status] && (
              <span className={`log-status status-${log.status}`}>{STATUS_LABEL[log.status]}</span>
            )}
          </span>
        </span>

        <svg className="chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      <div id={detailId} className="log-detail" hidden={!open}>
        <div className="log-full">
          <div className="log-full-header">
            <span className="field-label">Full message</span>
            <CopyButton text={log.message} copiedMessage="Log message copied" />
          </div>
          <pre>{log.message}</pre>
        </div>

        {analysis ? (
          <section className="analysis" aria-label="AI analysis">
            <p className="analysis-summary">{analysis.summary}</p>

            <div className="analysis-facts">
              {analysis.category && <span className="fact">{analysis.category}</span>}
              {confidence !== null && <span className="fact">{confidence}% confidence</span>}
              {analysis.reusedFromLogId && (
                <span className="fact fact-reused" title="The same error was analyzed recently, so that result was reused instead of calling the AI again.">
                  Reused from an earlier identical error
                </span>
              )}
            </div>

            <div className="analysis-columns">
              <div>
                <h3>Likely cause</h3>
                <p>{analysis.possibleCause}</p>
              </div>
              <div>
                <div className="analysis-fix-header">
                  <h3>Suggested fix</h3>
                  {analysis.suggestedFix && (
                    <CopyButton text={analysis.suggestedFix} copiedMessage="Suggested fix copied" />
                  )}
                </div>
                <p>{analysis.suggestedFix}</p>
              </div>
            </div>
          </section>
        ) : (
          <p className="analysis-empty">
            {inProgress || analyzing
              ? "Analyzing this log. The result will appear here automatically."
              : log.status === "failed"
                ? `The analysis didn't finish${log.errorMessage ? `: ${log.errorMessage}` : "."} Try again.`
                : log.status === "skipped"
                  ? "Info logs aren't analyzed automatically, to save AI cost. Analyze this one if you need it."
                  : "This log hasn't been analyzed yet."}
          </p>
        )}

        <div className="log-actions">
          <button
            type="button"
            className={`button ${analysis ? "button-quiet" : "button-primary"}`}
            disabled={analyzing || inProgress}
            onClick={() => onAnalyze(log.id)}
          >
            {analyzing || inProgress
              ? "Analyzing…"
              : analysis
                ? "Analyze again"
                : log.status === "failed"
                  ? "Try again"
                  : "Analyze now"}
          </button>

          {confirmingDelete ? (
            <span className="confirm-delete" role="group" aria-label="Confirm deletion">
              <span>Delete this log and its analysis?</span>
              <button type="button" className="button button-danger" onClick={handleDelete} disabled={deleting}>
                {deleting ? "Deleting…" : "Delete"}
              </button>
              <button type="button" className="button button-quiet" onClick={() => setConfirmingDelete(false)}>
                Keep it
              </button>
            </span>
          ) : (
            <button type="button" className="button button-quiet" onClick={() => setConfirmingDelete(true)}>
              Delete log
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
