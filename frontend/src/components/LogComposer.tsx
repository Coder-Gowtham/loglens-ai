import { useEffect, useRef, useState, type FormEvent } from "react";
import { createLog, type LogLevel } from "../api/logs";
import { ApiRequestError } from "../services/api";
import { useToast } from "../context/toast";

type LogComposerProps = {
  projectId: string;
  projectName?: string;
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
};

const LEVELS: { value: LogLevel; label: string; hint: string }[] = [
  { value: "error", label: "Error", hint: "Analyzed automatically" },
  { value: "warning", label: "Warning", hint: "Analyzed automatically" },
  { value: "info", label: "Info", hint: "Saved without analysis. Analyze it later if needed" },
];

export function LogComposer({ projectId, projectName, open, onClose, onCreated }: LogComposerProps) {
  const { notify } = useToast();
  const [message, setMessage] = useState("");
  const [source, setSource] = useState("");
  const [level, setLevel] = useState<LogLevel>("error");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const messageRef = useRef<HTMLTextAreaElement>(null);

  // On small screens the composer opens as a sheet: put the cursor in the message box
  useEffect(() => {
    if (open) messageRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!message.trim()) return;

    setError("");
    setSubmitting(true);

    try {
      await createLog({ projectId, level, message, source: source.trim() || undefined });
      setMessage("");
      notify(level === "info" ? "Log added without analysis" : "Log added. Analysis has started.");
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Couldn't add the log. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const levelHint = LEVELS.find((item) => item.value === level)?.hint;

  return (
    <>
      <div className={`sheet-backdrop ${open ? "is-open" : ""}`} onClick={onClose} aria-hidden="true" />
      <aside className={`composer ${open ? "is-open" : ""}`} aria-labelledby="composer-title">
        <header className="composer-header">
          <h2 id="composer-title">Add a log</h2>
          <button type="button" className="icon-button composer-close" onClick={onClose} aria-label="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        {projectName && <p className="composer-context">Goes to {projectName}</p>}

        <form onSubmit={handleSubmit} className="composer-form">
          <fieldset className="field">
            <legend className="field-label">Level</legend>
            <div className="segmented">
              {LEVELS.map((item) => (
                <label key={item.value} className={`segment level-${item.value}`}>
                  <input
                    type="radio"
                    name="level"
                    value={item.value}
                    checked={level === item.value}
                    onChange={() => setLevel(item.value)}
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
            <p className="field-hint">{levelHint}</p>
          </fieldset>

          <div className="field">
            <label htmlFor="log-message" className="field-label">
              Message
            </label>
            <textarea
              id="log-message"
              ref={messageRef}
              className="mono"
              placeholder="Paste a log line or stack trace"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              rows={7}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="log-source" className="field-label">
              Source <span className="optional">optional</span>
            </label>
            <input
              id="log-source"
              type="text"
              placeholder="Service or file, e.g. order-service"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </div>

          {error && <p className="form-error" role="alert">{error}</p>}

          <div className="composer-submit">
            <button type="submit" className="button button-primary" disabled={submitting || !message.trim() || !projectId}>
              {submitting ? "Adding…" : "Add log"}
            </button>
            <span className="kbd-hint">or Ctrl + Enter</span>
          </div>
        </form>

        <details className="how-it-works">
          <summary>How analysis works</summary>
          <ul>
            <li>Error and warning logs are sent to the AI, which returns a severity, the likely cause and a suggested fix.</li>
            <li>Results show up in the list as soon as they're ready. There's no need to refresh.</li>
            <li>If the same error was analyzed recently, that result is reused at no AI cost.</li>
            <li>Each analysis uses AI credits, so add a handful of logs rather than hundreds.</li>
          </ul>
        </details>
      </aside>
    </>
  );
}
