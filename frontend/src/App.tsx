import { useEffect, useState } from "react";
import { Navigate, Route, Routes, Link } from "react-router-dom";
import { api, type Me } from "./api/client";
import LoginPage from "./pages/LoginPage";
import DashboardPage from "./pages/DashboardPage";
import EnvironmentPage from "./pages/EnvironmentPage";
import AuditPage from "./pages/AuditPage";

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

  return (
    <div className="layout">
      <header className="topbar">
        <strong>Rollback Console</strong>
        <nav>
          <Link to="/">Environments</Link>
          <Link to="/audit">Audit log</Link>
        </nav>
        <span className="muted">
          {me.username} ({me.role}){" "}
          <button className="link" onClick={logout}>
            Log out
          </button>
        </span>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/environments/:name" element={<EnvironmentPage me={me} />} />
          <Route path="/audit" element={<AuditPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
