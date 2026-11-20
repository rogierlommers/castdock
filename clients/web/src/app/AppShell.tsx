import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";

import { useAuth } from "../auth/AuthProvider";
import { PlayerChrome } from "../player/PlayerSurface";
import { destinations, routePresentation } from "./router";

function PrimaryLinks() {
  return destinations.map((destination) => (
    <NavLink
      className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}
      end={destination.path === "/"}
      key={destination.path}
      to={destination.path}
    >
      {destination.label}
    </NavLink>
  ));
}

export function AppShell() {
  const { signOut } = useAuth();
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const previousPathname = useRef(location.pathname);
  const [signOutError, setSignOutError] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const presentation = routePresentation(location.pathname);

  useEffect(() => {
    document.title = `${presentation.title} — CastDock`;
    if (location.pathname !== previousPathname.current) {
      if (document.querySelector('[role="dialog"]') === null) {
        mainRef.current?.querySelector<HTMLElement>("h1")?.focus();
      }
    }
    previousPathname.current = location.pathname;
  }, [location.pathname, presentation.title]);

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError("");
    try {
      await signOut();
    } catch {
      setSignOutError("We couldn’t sign you out. Check the connection and try again.");
      setSigningOut(false);
    }
  }

  function skipToContent(event: React.MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    mainRef.current?.focus();
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={skipToContent}>Skip to content</a>

      <aside className="sidebar">
        <Link className="brand" to="/" aria-label="CastDock Listen">CastDock</Link>
        <nav className="primary-nav" aria-label="Sidebar"><PrimaryLinks /></nav>
        <div className="sidebar-footer">
          {signOutError !== "" && <p className="form-error" role="alert">{signOutError}</p>}
          <button
            className="control secondary-button"
            disabled={signingOut}
            type="button"
            onClick={() => void handleSignOut()}
          >
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </aside>

      <main
        aria-labelledby={presentation.headingId}
        className="app-main shell-main"
        id="main-content"
        ref={mainRef}
        tabIndex={-1}
      >
        <Outlet />
      </main>

      <PlayerChrome />

      <nav className="mobile-tabs" aria-label="Tabs"><PrimaryLinks /></nav>
    </div>
  );
}
