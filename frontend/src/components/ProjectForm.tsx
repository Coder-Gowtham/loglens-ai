import { useState, type FormEvent } from "react";
import { ApiRequestError } from "../services/api";

type ProjectFormProps = {
  onCreate: (name: string) => Promise<void>;
  submitLabel?: string;
  autoFocus?: boolean;
};

export function ProjectForm({ onCreate, submitLabel = "Create project", autoFocus = false }: ProjectFormProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;

    setSaving(true);
    setError("");

    try {
      await onCreate(trimmed);
      setName("");
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Couldn't create the project. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="project-form" onSubmit={handleSubmit}>
      <div className="field">
        <label htmlFor="project-name">Project name</label>
        <input
          id="project-name"
          type="text"
          placeholder="e.g. checkout-api"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          autoFocus={autoFocus}
          required
        />
        <p className="field-hint">Usually the name of the service or app whose logs you'll send.</p>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button type="submit" className="button button-primary" disabled={saving || !name.trim()}>
        {saving ? "Creating…" : submitLabel}
      </button>
    </form>
  );
}
