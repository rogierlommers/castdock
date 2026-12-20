import { type FormEvent, useEffect, useState } from "react";

import { APIClientError } from "../../api/client";
import { Button } from "../../components/Control";
import { useAuth } from "../../auth/AuthProvider";

export function SignInPage() {
  const { signIn } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    document.title = "Sign In — CastDock";
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    const signInRequest = signIn(username, password);
    setUsername("");
    setPassword("");
    try {
      await signInRequest;
    } catch (requestError) {
      if (requestError instanceof APIClientError && requestError.status === 401) {
        setError("Invalid username or password. Check both fields and try again.");
      } else if (requestError instanceof APIClientError && requestError.status === 429) {
        setError("Too many sign-in attempts. Wait a moment and try again.");
      } else {
        setError("We couldn’t sign you in. Check the connection and try again.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="sign-in-page" id="main-content">
      <form className="sign-in-card" aria-label="Sign in" onSubmit={(event) => void handleSubmit(event)}>
        <div>
          <p className="eyebrow">CastDock</p>
          <h1>Sign in</h1>
          <p className="secondary-text">Use the credentials configured for this server.</p>
        </div>

        <label className="field">
          <span>Username</span>
          <input
            autoComplete="username"
            disabled={submitting}
            name="username"
            required
            value={username}
            onChange={(event) => setUsername(event.currentTarget.value)}
          />
        </label>

        <label className="field">
          <span>Password</span>
          <input
            autoComplete="current-password"
            disabled={submitting}
            name="password"
            required
            type="password"
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        </label>

        {error !== "" && <p className="form-error" role="alert">{error}</p>}

        <Button disabled={submitting} type="submit">
          {submitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </main>
  );
}
