import { Suspense, lazy, useEffect, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { useIsFetching } from "@tanstack/react-query";
import { api, type Me } from "./api/client";
import { Avatar, BusyOverlay, Icon, Skeleton } from "./components/ui";
import { usePrRollbacks } from "./hooks/queries";
import { toggleTheme } from "./lib/theme";
import LoginPage from "./pages/LoginPage";

// Each page is loaded when first visited, so the first screen downloads less code.
const RollbacksPage = lazy(() => import("./pages/RollbacksPage"));
const NewRollbackPage = lazy(() => import("./pages/NewRollbackPage"));
const GithubPage = lazy(() => import("./pages/GithubPage"));
const AuditPage = lazy(() => import("./pages/AuditPage"));

const TITLES: [string, string][] = [
  ["/new", "New rollback"],
  ["/github", "GitHub"],
  ["/audit", "Audit log"],
];

function Shell({ me, onLogout }: { me: Me; onLogout: () => Promise<void> }) {
  const [leaving, setLeaving] = useState(false);
  const { pathname } = useLocation();
  const { data: rollbacks } = usePrRollbacks();
  const fetching = useIsFetching({ queryKey: ["pr-rollbacks"] }) > 0;
  const open = rollbacks?.filter((r) => r.status === "created" && r.prState === "open").length ?? 0;
  const title = TITLES.find(([p]) => pathname.startsWith(p))?.[1] ?? "Rollbacks";

  return (
    <div className="app">
      <BusyOverlay show={leaving} label="Signing out…" />
      <aside className="sidebar">
        <div className="logo">
          <i>
            <Icon name="undo" />
          </i>
          Rollback Console
        </div>
        <nav className="nav" aria-label="Main">
          <div className="nav-label">Workspace</div>
          <NavLink to="/" end>
            <Icon name="list" />
            Rollbacks {open > 0 && <span className="count" aria-label={`${open} open`}>{open}</span>}
          </NavLink>
          <NavLink to="/new">
            <Icon name="plus" />
            New rollback
          </NavLink>
          <NavLink to="/github">
            <Icon name="git" />
            GitHub
          </NavLink>
          <div className="nav-label">Records</div>
          <NavLink to="/audit">
            <Icon name="check" />
            Audit log
          </NavLink>
        </nav>
        <div className="grow" />
        <div className="user">
          <Avatar name={me.username} />
          <div>
            <b>{me.username}</b>
            <small>{me.role === "operator" ? "Operator · can create PRs" : "Viewer · read only"}</small>
          </div>
        </div>
        <button className="secondary" disabled={leaving} onClick={() => { setLeaving(true); void onLogout().finally(() => setLeaving(false)); }}>
          Log out
        </button>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="crumbs">
            <span>Rollback Console</span>
            <span>/</span>
            <b>{title}</b>
          </div>
          <div className="spacer" />
          <span className={`live${fetching ? " fetching" : ""}`}>Live</span>
          <button className="icon" aria-label="Toggle dark mode" onClick={() => toggleTheme()}>
            <Icon name="moon" />
          </button>
        </header>
        <main className="content">
          <Suspense fallback={<Skeleton />}>
            <Routes>
              <Route path="/" element={<RollbacksPage />} />
              <Route path="/new" element={<NewRollbackPage me={me} />} />
              <Route path="/github" element={<GithubPage me={me} />} />
              <Route path="/audit" element={<AuditPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    api.me().then(setMe).catch(() => setMe(null));
  }, []);

  if (me === undefined) return <p className="center muted">Loading…</p>;
  if (me === null) return <LoginPage onLogin={setMe} />;

  const logout = async () => {
    await api.logout();
    setMe(null);
  };
  return <Shell me={me} onLogout={logout} />;
}
