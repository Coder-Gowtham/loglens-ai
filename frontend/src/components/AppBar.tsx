import type { Project } from "../api/projects";

type AppBarProps = {
  userName?: string;
  projects: Project[];
  selectedProjectId: string;
  onProjectChange: (projectId: string) => void;
  onNewProject: () => void;
  onConnect: () => void;
  onSignOut: () => void;
};

export function LensMark() {
  return (
    <svg className="lens-mark" width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="13.5" cy="13.5" r="9" fill="none" stroke="currentColor" strokeWidth="3" />
      <path d="M9 12h9M9 16h6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M20.5 20.5L28 28" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
    </svg>
  );
}

export function AppBar({
  userName,
  projects,
  selectedProjectId,
  onProjectChange,
  onNewProject,
  onConnect,
  onSignOut,
}: AppBarProps) {
  return (
    <header className="app-bar">
      <div className="app-bar-inner">
        <a className="brand" href="/dashboard" aria-label="LogLens AI home">
          <LensMark />
          <span>LogLens</span>
        </a>

        {projects.length > 0 && (
          <div className="project-switcher">
            <label htmlFor="project-select" className="visually-hidden">
              Project
            </label>
            <select
              id="project-select"
              value={selectedProjectId}
              onChange={(e) => onProjectChange(e.target.value)}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <button type="button" className="button button-quiet" onClick={onNewProject}>
              New project
            </button>
            <button type="button" className="button button-quiet" onClick={onConnect}>
              Connect an app
            </button>
          </div>
        )}

        <div className="account">
          {userName && <span className="account-name">{userName}</span>}
          <button type="button" className="button button-quiet" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
