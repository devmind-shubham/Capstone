import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type Environment } from "../api/client";
import StatusBadge from "../components/StatusBadge";
import { shortSha } from "../lib/format";

export default function DashboardPage() {
  const [envs, setEnvs] = useState<Environment[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api.environments().then((e) => !cancelled && setEnvs(e)).catch((e) => !cancelled && setError(e.message));
    void load();
    const timer = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (error) return <p className="error">{error}</p>;
  if (!envs) return <p className="muted">Loading environments…</p>;

  return (
    <section>
      <h1>Environments</h1>
      <div className="grid">
        {envs.map((env) => (
          <Link key={env.name} to={`/environments/${env.name}`} className="card env">
            <h2>
              {env.name} {env.protected && <span className="badge badge-protected">protected</span>}
            </h2>
            <p className="muted">{env.description}</p>
            <p>
              Version: <code>{shortSha(env.liveCommit ?? env.currentCommit)}</code>{" "}
              <span className={env.healthy ? "ok" : "error"}>{env.healthy ? "healthy" : "not healthy"}</span>
            </p>
            {env.lastDeployment && (
              <p className="muted">
                Last change: {env.lastDeployment.kind} <StatusBadge status={env.lastDeployment.status} />
              </p>
            )}
          </Link>
        ))}
      </div>
    </section>
  );
}
