import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  deleteLog,
  getLogStats,
  getLogs,
  reanalyzeLog,
  type Log,
  type LogFilter,
  type LogStats,
} from "../api/logs";
import { createProject, getProjects, type Project } from "../api/projects";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/toast";
import { useDebounce } from "../hooks/useDebounce";
import { ApiRequestError } from "../services/api";
import { subscribeToLogEvents } from "../services/logEvents";
import { AppBar } from "../components/AppBar";
import { ConnectApp } from "../components/ConnectApp";
import { Dialog } from "../components/Dialog";
import { LogComposer } from "../components/LogComposer";
import { LogRow } from "../components/LogRow";
import { ProjectForm } from "../components/ProjectForm";
import { TriageBar } from "../components/TriageBar";

const PAGE_SIZE = 10;
// Live updates arrive over Server-Sent Events. Polling is only a fallback for
// when the event stream is disconnected and some logs are still being analyzed.
const FALLBACK_POLL_MS = 10000;
// Several events often arrive together (pending → processing → completed);
// refresh once for the whole burst.
const REFRESH_DEBOUNCE_MS = 250;
const REANALYZE_TIMEOUT_MS = 60000;
const FINISHED_STATUSES = new Set(["completed", "failed", "skipped", "deleted"]);
const PROJECT_STORAGE_KEY = "loglens:project";

export function Dashboard() {
  const { user, logout } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [projects, setProjects] = useState<Project[] | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [logs, setLogs] = useState<Log[] | null>(null);
  const [stats, setStats] = useState<LogStats | null>(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState<LogFilter>("all");
  const [search, setSearch] = useState("");
  const [loadError, setLoadError] = useState("");
  const [liveConnected, setLiveConnected] = useState(false);
  const [reanalyzingId, setReanalyzingId] = useState<string | null>(null);
  const [reanalyzeRequestPending, setReanalyzeRequestPending] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);

  const debouncedSearch = useDebounce(search, 350);
  const selectedProject = projects?.find((project) => project.id === selectedProjectId);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiRequestError && err.status === 401) {
        logout();
        navigate("/login");
        return true;
      }
      return false;
    },
    [logout, navigate]
  );

  // ---- Projects
  useEffect(() => {
    let cancelled = false;

    getProjects()
      .then((response) => {
        if (cancelled) return;
        const list = response.data;
        const saved = localStorage.getItem(PROJECT_STORAGE_KEY);
        const initial = list.find((project) => project.id === saved)?.id ?? list[0]?.id ?? "";
        setProjects(list);
        setSelectedProjectId(initial);
      })
      .catch((err) => {
        if (cancelled || handleAuthError(err)) return;
        setProjects([]);
        setLoadError("Couldn't load your projects. Check that the API is running, then reload the page.");
      });

    return () => {
      cancelled = true;
    };
  }, [handleAuthError]);

  // ---- Logs and counts for the current view
  type ViewData = {
    logs: Awaited<ReturnType<typeof getLogs>>;
    stats: Awaited<ReturnType<typeof getLogStats>>;
  };

  const fetchView = useCallback(async (): Promise<ViewData | null> => {
    if (!selectedProjectId) return null;

    const [logsResponse, statsResponse] = await Promise.all([
      getLogs({ page, limit: PAGE_SIZE, search: debouncedSearch, filter, projectId: selectedProjectId }),
      getLogStats(selectedProjectId),
    ]);

    return { logs: logsResponse, stats: statsResponse };
  }, [selectedProjectId, page, debouncedSearch, filter]);

  const applyView = useCallback((view: ViewData | null) => {
    if (!view) return;
    setLogs(view.logs.data);
    setTotal(view.logs.pagination.total);
    setTotalPages(view.logs.pagination.totalPages || 1);
    setStats(view.stats.data);
    setLoadError("");
  }, []);

  const handleLoadError = useCallback(
    (err: unknown) => {
      if (handleAuthError(err)) return;
      setLoadError("Couldn't load logs. Check that the API is running, then try again.");
    },
    [handleAuthError]
  );

  const refresh = useCallback(async () => {
    try {
      applyView(await fetchView());
    } catch (err) {
      handleLoadError(err);
    }
  }, [fetchView, applyView, handleLoadError]);

  // Load whenever the project, page, filter or search changes. A response that
  // arrives after the view has changed again is ignored.
  useEffect(() => {
    let current = true;

    fetchView()
      .then((view) => {
        if (current) applyView(view);
      })
      .catch((err) => {
        if (current) handleLoadError(err);
      });

    return () => {
      current = false;
    };
  }, [fetchView, applyView, handleLoadError]);

  // Lets the long-lived event subscription always call the latest refresh
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  const reanalyzingIdRef = useRef<string | null>(null);
  useEffect(() => {
    reanalyzingIdRef.current = reanalyzingId;
  }, [reanalyzingId]);

  // ---- Live updates
  useEffect(() => {
    let refreshTimer: number | undefined;

    const unsubscribe = subscribeToLogEvents({
      onEvent: (event) => {
        if (event.logId === reanalyzingIdRef.current && FINISHED_STATUSES.has(event.status)) {
          setReanalyzingId(null);
        }

        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          void refreshRef.current();
        }, REFRESH_DEBOUNCE_MS);
      },
      onConnectionChange: setLiveConnected,
    });

    return () => {
      window.clearTimeout(refreshTimer);
      unsubscribe();
    };
  }, []);

  // Fallback only: poll slowly while the live stream is down and work is in progress
  const hasWorkInProgress = (stats?.status.pending ?? 0) + (stats?.status.processing ?? 0) > 0;
  useEffect(() => {
    if (liveConnected || !hasWorkInProgress) return;

    const intervalId = window.setInterval(() => void refreshRef.current(), FALLBACK_POLL_MS);
    return () => window.clearInterval(intervalId);
  }, [liveConnected, hasWorkInProgress]);

  // Safety net: never show "Analyzing…" forever if an update is missed
  useEffect(() => {
    if (!reanalyzingId) return;
    const timeout = window.setTimeout(() => setReanalyzingId(null), REANALYZE_TIMEOUT_MS);
    return () => window.clearTimeout(timeout);
  }, [reanalyzingId]);

  const reanalyzingTarget = logs?.find((log) => log.id === reanalyzingId);
  const activeReanalyzingId =
    reanalyzingId &&
    (reanalyzeRequestPending || !reanalyzingTarget || !FINISHED_STATUSES.has(reanalyzingTarget.status))
      ? reanalyzingId
      : null;

  // ---- Actions
  function selectProject(projectId: string) {
    setSelectedProjectId(projectId);
    localStorage.setItem(PROJECT_STORAGE_KEY, projectId);
    setLogs(null);
    setStats(null);
    setPage(1);
  }

  function changeFilter(next: LogFilter) {
    setFilter(next);
    setPage(1);
  }

  function changeSearch(value: string) {
    setSearch(value);
    setPage(1);
  }

  function clearFilters() {
    setFilter("all");
    setSearch("");
    setPage(1);
  }

  async function handleCreateProject(name: string) {
    const response = await createProject(name);
    setProjects((current) => [response.data, ...(current ?? [])]);
    selectProject(response.data.id);
    setNewProjectOpen(false);
    notify(`Project "${response.data.name}" created`);
  }

  async function handleAnalyze(logId: string) {
    setReanalyzingId(logId);
    setReanalyzeRequestPending(true);

    try {
      await reanalyzeLog(logId);
      await refresh();
    } catch (err) {
      if (!handleAuthError(err)) notify("Couldn't start the analysis. Try again.", "error");
      setReanalyzingId(null);
    } finally {
      setReanalyzeRequestPending(false);
    }
  }

  async function handleDelete(logId: string) {
    try {
      await deleteLog(logId);
      notify("Log deleted");
      // Step back a page if this was the last row on it
      if (logs?.length === 1 && page > 1) setPage((p) => p - 1);
      else await refresh();
    } catch (err) {
      if (!handleAuthError(err)) notify("Couldn't delete the log. Try again.", "error");
    }
  }

  function handleSignOut() {
    logout();
    navigate("/login");
  }

  const closeComposer = useCallback(() => setComposerOpen(false), []);

  // Opens the sheet on small screens; on wide screens the form is always
  // visible, so just move the cursor into it.
  function openComposer() {
    setComposerOpen(true);
    window.requestAnimationFrame(() => document.getElementById("log-message")?.focus());
  }
  const isFiltered = filter !== "all" || debouncedSearch.trim() !== "";
  const firstShown = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastShown = Math.min(page * PAGE_SIZE, total);

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to logs
      </a>

      <AppBar
        userName={user?.name}
        projects={projects ?? []}
        selectedProjectId={selectedProjectId}
        onProjectChange={selectProject}
        onNewProject={() => setNewProjectOpen(true)}
        onConnect={() => setConnectOpen(true)}
        onSignOut={handleSignOut}
      />

      {projects === null ? (
        <main id="main" className="page">
          <p className="loading-line">Loading your projects…</p>
        </main>
      ) : projects.length === 0 ? (
        <main id="main" className="page page-narrow">
          <section className="onboarding">
            <h1>Create your first project</h1>
            <p>
              A project collects the logs of one service or app. Once it exists you can paste logs in
              here or send them from your code, and the AI will explain each error and how to fix it.
            </p>
            {loadError && <p className="form-error" role="alert">{loadError}</p>}
            <ProjectForm onCreate={handleCreateProject} autoFocus />
          </section>
        </main>
      ) : (
        <div className="workspace">
          <main id="main" className="page">
            <div className="page-heading">
              <h1>{selectedProject?.name ?? "Logs"}</h1>
              <button type="button" className="button button-primary add-log-mobile" onClick={openComposer}>
                Add a log
              </button>
            </div>

            <TriageBar
              stats={stats}
              filter={filter}
              onFilterChange={changeFilter}
              search={search}
              onSearchChange={changeSearch}
              liveConnected={liveConnected}
            />

            {loadError && (
              <div className="notice notice-error" role="alert">
                <span>{loadError}</span>
                <button type="button" className="button button-quiet button-small" onClick={() => void refresh()}>
                  Try again
                </button>
              </div>
            )}

            {logs === null ? (
              <ul className="log-list" aria-busy="true" aria-label="Loading logs">
                {Array.from({ length: 4 }, (_, i) => (
                  <li key={i} className="log-row skeleton" />
                ))}
              </ul>
            ) : logs.length === 0 ? (
              stats?.total === 0 && !isFiltered ? (
                <section className="empty">
                  <h2>No logs in this project yet</h2>
                  <p>
                    Paste an error into <strong>Add a log</strong> to see an analysis in a few seconds,
                    or connect an app to send logs automatically.
                  </p>
                  <div className="empty-actions">
                    <button type="button" className="button button-primary add-log-mobile-inline" onClick={openComposer}>
                      Add a log
                    </button>
                    <button type="button" className="button button-quiet" onClick={() => setConnectOpen(true)}>
                      Connect an app
                    </button>
                  </div>
                </section>
              ) : (
                <section className="empty">
                  <h2>No logs match</h2>
                  <p>Nothing in this project matches the current filter{debouncedSearch.trim() ? " and search" : ""}.</p>
                  <div className="empty-actions">
                    <button type="button" className="button button-quiet" onClick={clearFilters}>
                      Show all logs
                    </button>
                  </div>
                </section>
              )
            ) : (
              <>
                <ul className="log-list">
                  {logs.map((log) => (
                    <LogRow
                      key={log.id}
                      log={log}
                      analyzing={activeReanalyzingId === log.id}
                      onAnalyze={handleAnalyze}
                      onDelete={handleDelete}
                    />
                  ))}
                </ul>

                <nav className="pager" aria-label="Pages">
                  <span>
                    {firstShown}–{lastShown} of {total}
                  </span>
                  <div>
                    <button
                      type="button"
                      className="button button-quiet"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => p - 1)}
                    >
                      Newer
                    </button>
                    <button
                      type="button"
                      className="button button-quiet"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Older
                    </button>
                  </div>
                </nav>
              </>
            )}
          </main>

          <LogComposer
            projectId={selectedProjectId}
            projectName={selectedProject?.name}
            open={composerOpen}
            onClose={closeComposer}
            onCreated={() => void refresh()}
          />
        </div>
      )}

      <Dialog open={newProjectOpen} title="New project" onClose={() => setNewProjectOpen(false)}>
        <ProjectForm onCreate={handleCreateProject} autoFocus />
      </Dialog>

      <Dialog open={connectOpen} title="Connect an app" onClose={() => setConnectOpen(false)} wide>
        {selectedProject && <ConnectApp project={selectedProject} />}
      </Dialog>
    </div>
  );
}
