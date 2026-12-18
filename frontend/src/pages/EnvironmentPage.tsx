import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, type Deployment, type Environment, type Me } from "../api/client";
import DeployPanel from "../components/DeployPanel";
import RollbackPanel from "../components/RollbackPanel";
import StatusBadge from "../components/StatusBadge";
import { formatDuration, shortSha } from "../lib/format";

export default function EnvironmentPage({ me }: { me: Me }) {
  const { name = "" } = useParams();
  const [env, setEnv] = useState<Environment | null>(null);
  const [history, setHistory] = useState<Deployment[]>([]);
  const [candidates, setCandidates] = useState<{ commitSha: string; startedAt: string }[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [envs, deployments, cands] = await Promise.all([api.environments(), api.deployments(name), api.candidates(name)]);
      setEnv(envs.find((e) => e.name === name) ?? null);
      setHistory(deployments);
      setCandidates(cands);
      setError(envs.some((e) => e.name === name) ? null : "Unknown environment");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load environment");
    }
  }, [name]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="error">{error}</p>;
  if (!env) return <p className="muted">Loading…</p>;

  const isOperator = me.role === "operator";
  const drift = env.liveCommit !== null && env.currentCommit !== null && env.liveCommit !== env.currentCommit;

  return (
    <section>
      <h1>
        {env.name} {env.protected && <span className="badge badge-protected">protected</span>}
      </h1>
      <p>
        Running <code>{shortSha(env.liveCommit ?? env.currentCommit)}</code>{" "}
        <span className={env.healthy ? "ok" : "error"}>{env.healthy ? "healthy" : "not healthy"}</span>
      </p>
      {drift && (
        <p className="error" role="alert">
          The running version ({shortSha(env.liveCommit)}) differs from the recorded one ({shortSha(env.currentCommit)}).
        </p>
      )}

      {!isOperator && <p className="muted">Viewer account: you can see this environment but not change it.</p>}

      {isOperator && (
        <>
          <RollbackPanel env={env} candidates={candidates} onChanged={load} />
          <DeployPanel env={env} onChanged={load} />
        </>
      )}

      <h2>History</h2>
      {history.length === 0 ? (
        <p className="muted">No deployments recorded yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Started</th>
              <th>Type</th>
              <th>Commit</th>
              <th>From</th>
              <th>By</th>
              <th>Status</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {history.map((d) => (
              <tr key={d.id}>
                <td>{new Date(d.startedAt).toLocaleString()}</td>
                <td>{d.kind}</td>
                <td><code>{shortSha(d.commitSha)}</code></td>
                <td>{d.previousCommit ? <code>{shortSha(d.previousCommit)}</code> : "-"}</td>
                <td>{d.actor}</td>
                <td><StatusBadge status={d.status} /></td>
                <td>{formatDuration(d.startedAt, d.finishedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
