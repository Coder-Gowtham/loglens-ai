import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getLogs, reanalyzeLog, type Log } from "../api/logs";
import { createProject, getProjects, type Project } from "../api/projects";
import { useAuth } from "../context/AuthContext";
import { useDebounce } from "../hooks/useDebounce";
import { LogCard } from "../components/LogCard";
import { LogCreateForm } from "../components/LogCreateForm";
import { LogFilters } from "../components/LogFilters";
import { ApiRequestError } from "../services/api";
import { subscribeToLogEvents } from "../services/logEvents";

const LIMIT = 5;
// Live updates arrive over Server-Sent Events. Polling is only a fallback for
// when the event stream is disconnected and some logs are still being analysed.
const FALLBACK_POLL_MS = 10000;
// Several events often arrive together (pending → processing → completed);
// refresh once for the whole burst.
const REFRESH_DEBOUNCE_MS = 250;
const REANALYZE_TIMEOUT_MS = 60000;
const FINISHED_STATUSES = new Set(["completed", "failed", "skipped", "deleted"]);

export function Dashboard() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [logs, setLogs] = useState<Log[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [severityFilter, setSeverityFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [reanalyzingId, setReanalyzingId] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [reanalyzeRequestPending, setReanalyzeRequestPending] = useState(false);

  const debouncedSearch = useDebounce(search, 400);

  const loadProjects = useCallback(async () => {
    const response = await getProjects();
    setProjects(response.data);
    return response.data;
  }, []);

  const loadLogs = useCallback(async () => {
    const result = await getLogs(
      page,
      LIMIT,
      debouncedSearch,
      severityFilter,
      selectedProjectId
    );
    setLogs(result.data);
    setTotalPages(result.pagination.totalPages || 1);
  }, [page, debouncedSearch, severityFilter, selectedProjectId]);

  // Lets the long-lived event subscription always call the latest loadLogs
  const loadLogsRef = useRef(loadLogs);
  useEffect(() => {
    loadLogsRef.current = loadLogs;
  }, [loadLogs]);

  const reanalyzingIdRef = useRef<string | null>(null);
  useEffect(() => {
    reanalyzingIdRef.current = reanalyzingId;
  }, [reanalyzingId]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, severityFilter, selectedProjectId]);

  // Live updates: refresh the current page whenever one of the user's logs changes
  useEffect(() => {
    let refreshTimer: number | undefined;

    const unsubscribe = subscribeToLogEvents({
      onEvent: (event) => {
        if (
          event.logId === reanalyzingIdRef.current &&
          FINISHED_STATUSES.has(event.status)
        ) {
          setReanalyzingId(null);
        }

        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          loadLogsRef.current().catch(() => undefined);
        }, REFRESH_DEBOUNCE_MS);
      },
      onConnectionChange: setLiveConnected,
    });

    return () => {
      window.clearTimeout(refreshTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    async function fetchData() {
      try {
        setLoading(true);
        setError("");
        const projectList = await loadProjects();
        const initialProjectId =
          selectedProjectId || projectList[0]?.id || "";

        if (!selectedProjectId && initialProjectId) {
          setSelectedProjectId(initialProjectId);
        }

        const result = await getLogs(
          page,
          LIMIT,
          debouncedSearch,
          severityFilter,
          initialProjectId
        );
        setLogs(result.data);
        setTotalPages(result.pagination.totalPages || 1);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          logout();
          navigate("/login");
          return;
        }
        setError("Could not load dashboard data");
      } finally {
        setLoading(false);
      }
    }

    fetchData();
  }, [loadLogs, loadProjects, logout, navigate, page, debouncedSearch, severityFilter, selectedProjectId]);

  // Fallback only: poll slowly while the live stream is down and work is in progress
  useEffect(() => {
    if (liveConnected) return;

    const hasPending = logs.some(
      (log) => log.status === "pending" || log.status === "processing"
    );

    if (!hasPending) return;

    const intervalId = window.setInterval(() => {
      loadLogs().catch(() => undefined);
    }, FALLBACK_POLL_MS);

    return () => window.clearInterval(intervalId);
  }, [liveConnected, logs, loadLogs]);

  // Safety net: never show "Analyzing..." forever if an update is missed
  useEffect(() => {
    if (!reanalyzingId) return;

    const timeout = window.setTimeout(() => setReanalyzingId(null), REANALYZE_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [reanalyzingId]);

  // A log counts as "being re-analysed" until its status shows it has finished
  // (from a live event or from fallback polling).
  const reanalyzingTarget = logs.find((log) => log.id === reanalyzingId);
  const activeReanalyzingId =
    reanalyzingId &&
    (reanalyzeRequestPending ||
      !reanalyzingTarget ||
      !FINISHED_STATUSES.has(reanalyzingTarget.status))
      ? reanalyzingId
      : null;

  async function handleReanalyze(logId: string) {
    setReanalyzingId(logId);
    setReanalyzeRequestPending(true);

    try {
      await reanalyzeLog(logId);
      await loadLogs();
    } catch {
      setError("Failed to re-analyze log");
      setReanalyzingId(null);
    } finally {
      setReanalyzeRequestPending(false);
    }
  }

  async function handleCreateProject(name: string) {
    const response = await createProject(name);
    await loadProjects();
    setSelectedProjectId(response.data.id);
    return { id: response.data.id };
  }

  function handleProjectChange(projectId: string) {
    setSelectedProjectId(projectId);
    setPage(1);
  }

  function handleLogout() {
    logout();
    navigate("/login");
  }

  return (
    <main className="app">
      <header className="app-header">
        <div>
          <p className="eyebrow">AI-powered log monitoring</p>
          <h1>LogLens AI</h1>
          <p className="subtitle">
            Welcome back, {user?.name}. Analyze logs, detect severity, and get
            AI-powered fixes.
          </p>
        </div>
        <button
          className="logout-button"
          onClick={handleLogout}
          title="Log out of LogLens AI"
          data-tooltip="Logout"
          aria-label="Log out"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <path
              d="M16 17L21 12L16 7"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M21 12H9"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M13 5H6C4.89543 5 4 5.89543 4 7V17C4 18.1046 4.89543 19 6 19H13"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </header>

      <section className="dashboard-card">
        <LogCreateForm
          projects={projects}
          selectedProjectId={selectedProjectId}
          onProjectChange={handleProjectChange}
          onCreated={loadLogs}
          onCreateProject={handleCreateProject}
        />

        <div className="section-header">
          <div>
            <h2>
              Logs{" "}
              <span
                className={`live-indicator ${liveConnected ? "live-on" : "live-off"}`}
                title={
                  liveConnected
                    ? "Live: updates appear as soon as analysis finishes"
                    : "Reconnecting to live updates…"
                }
              >
                {liveConnected ? "Live" : "Offline"}
              </span>
            </h2>
            <p>Search, filter, and re-analyze log intelligence.</p>
          </div>
          <button
            type="button"
            className="hint-button"
            onClick={() => setShowGuide((value) => !value)}
          >
            {showGuide ? "Hide Guide" : "Show Guide"}
          </button>
        </div>

        {showGuide && (
          <div className="dashboard-guide-card">
            <h3>How to use LogLens AI</h3>
            <ul>
              <li>Create a project first using the dropdown.</li>
              <li>Then submit a log with the message and optional source.</li>
              <li>Warning and error logs are analysed by AI automatically; results appear live.</li>
              <li>Info logs aren't analysed automatically. Open one and click Analyze if you need it.</li>
              <li>Repeats of an error you've already analysed reuse that analysis, at no AI cost.</li>
              <li>Only create a small number of logs — AI processing consumes credits.</li>
            </ul>
          </div>
        )}

        <LogFilters
          search={search}
          severityFilter={severityFilter}
          onSearchChange={setSearch}
          onSeverityChange={setSeverityFilter}
        />

        {loading && <p>Loading logs...</p>}
        {error && <p className="form-error">{error}</p>}

        {!loading && !error && logs.length === 0 && (
          <p className="empty-analysis">No matching logs found.</p>
        )}

        {!loading && !error && logs.length > 0 && (
          <ul className="logs-list">
            {logs.map((log) => (
              <LogCard
                key={log.id}
                log={log}
                reanalyzing={activeReanalyzingId === log.id}
                onReanalyze={handleReanalyze}
              />
            ))}
          </ul>
        )}

        <div className="pagination">
          <button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </button>
          <span>
            Page {page} of {totalPages}
          </span>
          <button
            disabled={page === totalPages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
        </div>
      </section>
    </main>
  );
}
