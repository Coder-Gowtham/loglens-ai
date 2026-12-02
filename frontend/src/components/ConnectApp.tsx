import type { Project } from "../api/projects";
import { API_URL } from "../services/api";
import { CopyButton } from "./CopyButton";

// Shows how to send logs to the selected project from another service.
export function ConnectApp({ project }: { project: Project }) {
  const snippet = `curl -X POST ${API_URL}/ingest/logs \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${project.apiKey}" \\
  -d '{"projectId":"${project.id}","level":"error","source":"my-service","message":"Something went wrong"}'`;

  return (
    <div className="connect">
      <p>
        Your services can send logs to <strong>{project.name}</strong> over HTTP. Keep the API key
        secret: anyone who has it can add logs to this project.
      </p>

      <div className="field">
        <span className="field-label">API key</span>
        <div className="secret-row">
          <code className="secret">{project.apiKey}</code>
          <CopyButton text={project.apiKey} copiedMessage="API key copied" />
        </div>
      </div>

      <div className="field">
        <span className="field-label">Project ID</span>
        <div className="secret-row">
          <code className="secret">{project.id}</code>
          <CopyButton text={project.id} copiedMessage="Project ID copied" />
        </div>
      </div>

      <div className="field">
        <div className="field-label-row">
          <span className="field-label">Example request</span>
          <CopyButton text={snippet} copiedMessage="Example request copied" />
        </div>
        <pre className="code-block">{snippet}</pre>
      </div>

      <p className="field-hint">
        Send <code>"level": "error"</code> or <code>"warning"</code> to have a log analyzed
        automatically. Info logs (and logs without a level) are stored without analysis.
      </p>
    </div>
  );
}
