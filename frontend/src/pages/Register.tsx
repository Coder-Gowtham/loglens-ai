import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { ApiRequestError } from "../services/api";
import { AuthLayout } from "../components/AuthLayout";

export function Register() {
  const { register, token } = useAuth();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  if (token) {
    return <Navigate to="/" replace />;
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      await register(name, email, password);
      navigate("/dashboard");
    } catch (err) {
      setError(
        err instanceof ApiRequestError ? err.message : "Couldn't create the account. Check your connection and try again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={handleSubmit}>
        <h1>Create an account</h1>
        <p className="auth-subtitle">Free to try. You'll set up your first project next.</p>

        {error && <p className="form-error" role="alert">{error}</p>}

        <div className="field">
          <label htmlFor="register-name" className="field-label">Name</label>
          <input
            id="register-name"
            type="text"
            autoComplete="name"
            value={name}
            minLength={2}
            onChange={(e) => setName(e.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="register-email" className="field-label">Email</label>
          <input
            id="register-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="register-password" className="field-label">Password</label>
          <input
            id="register-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            aria-describedby="register-password-hint"
            required
          />
          <p id="register-password-hint" className="field-hint">At least 8 characters.</p>
        </div>

        <button type="submit" className="button button-primary button-block" disabled={submitting}>
          {submitting ? "Creating your account…" : "Create account"}
        </button>

        <p className="auth-switch">
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      </form>
    </AuthLayout>
  );
}
