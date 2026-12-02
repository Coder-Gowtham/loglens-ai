import type { LogFilter, LogStats } from "../api/logs";

type TriageBarProps = {
  stats: LogStats | null;
  filter: LogFilter;
  onFilterChange: (filter: LogFilter) => void;
  search: string;
  onSearchChange: (value: string) => void;
  liveConnected: boolean;
};

type Tab = { filter: LogFilter; label: string; count: (stats: LogStats) => number; hideWhenZero?: boolean };

const TABS: Tab[] = [
  { filter: "all", label: "All logs", count: (s) => s.total },
  { filter: "high", label: "High", count: (s) => s.severity.high ?? 0 },
  { filter: "medium", label: "Medium", count: (s) => s.severity.medium ?? 0 },
  { filter: "low", label: "Low", count: (s) => s.severity.low ?? 0 },
  { filter: "skipped", label: "Not analyzed", count: (s) => s.status.skipped ?? 0 },
  { filter: "failed", label: "Failed", count: (s) => s.status.failed ?? 0, hideWhenZero: true },
];

export function TriageBar({
  stats,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  liveConnected,
}: TriageBarProps) {
  const inProgress = stats ? (stats.status.pending ?? 0) + (stats.status.processing ?? 0) : 0;

  return (
    <section className="triage" aria-label="Filter logs">
      <div className="triage-tabs" role="group" aria-label="Show logs by severity">
        {TABS.map((tab) => {
          const count = stats ? tab.count(stats) : null;
          if (tab.hideWhenZero && !count && filter !== tab.filter) return null;

          return (
            <button
              key={tab.filter}
              type="button"
              className={`triage-tab tab-${tab.filter} ${count === 0 ? "is-zero" : ""}`}
              aria-pressed={filter === tab.filter}
              onClick={() => onFilterChange(tab.filter)}
            >
              <span className="triage-count">{count ?? "–"}</span>
              <span className="triage-label">{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="triage-tools">
        <div className="search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2" />
            <path d="M16 16l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <label htmlFor="log-search" className="visually-hidden">
            Search log messages
          </label>
          <input
            id="log-search"
            type="search"
            placeholder="Search messages"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </div>

        <p
          className={`live ${liveConnected ? "live-on" : "live-off"}`}
          title={
            liveConnected
              ? "New results appear as soon as analysis finishes"
              : "Live updates are reconnecting. The list still refreshes every 10 seconds."
          }
        >
          <span className="live-dot" aria-hidden="true" />
          <span>{liveConnected ? "Live" : "Reconnecting"}</span>
          {inProgress > 0 && (
            <span className="live-progress">
              Analyzing {inProgress} {inProgress === 1 ? "log" : "logs"}
            </span>
          )}
        </p>
      </div>
    </section>
  );
}
