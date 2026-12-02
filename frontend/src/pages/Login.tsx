import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { ApiRequestError } from "../services/api";
import { AuthLayout } from "../components/AuthLayout";

const DEMO_EMAIL = "gowtham@test.com";

export function Login() {
  const { login, token } = useAuth();
  const navigate = useNavigate();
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
      await login(email, password);
      navigate("/dashboard");
    } catch (err) {
      setError(
        err instanceof ApiRequestError ? err.message : "Couldn't sign in. Check your connection and try again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  function fillDemoAccount() {
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_EMAIL);
    setError("");
  }

  return (
    <AuthLayout>
      <form className="auth-form" onSubmit={handleSubmit}>
        <h1>Sign in</h1>
        <p className="auth-subtitle">Welcome back. Your projects and logs are waiting.</p>

        {error && <p className="form-error" role="alert">{error}</p>}

        <div className="field">
          <label htmlFor="login-email" className="field-label">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>

        <div className="field">
          <label htmlFor="login-password" className="field-label">Password</label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>

        <button type="submit" className="button button-primary button-block" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </button>

        <p className="auth-switch">
          New to LogLens? <Link to="/register">Create an account</Link>
        </p>

        <aside className="demo-note">
          <p>
            <strong>Just looking around?</strong> Use the demo account ({DEMO_EMAIL}, with the email as
            the password), or register with any email.
          </p>
          <button type="button" className="button button-quiet button-small" onClick={fillDemoAccount}>
            Fill in demo account
          </button>
          <p className="demo-fineprint">Each analysis uses AI credits, so please keep it to a few logs.</p>
        </aside>
      </form>
    </AuthLayout>
  );
}
