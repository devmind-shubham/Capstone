import { useEffect, useRef, useState } from "react";
import { api, type Deployment } from "../api/client";
import { formatDuration, shortSha } from "../lib/format";
import StatusBadge from "./StatusBadge";

const POLL_MS = 1500;

/** Follows one deployment until it finishes and shows each step as it happens. */
export default function DeploymentProgress({ id, onDone }: { id: number; onDone?: (d: Deployment) => void }) {
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const tick = async () => {
      try {
        const d = await api.deployment(id);
        if (cancelled) return;
        setDeployment(d);
        setError(null);
        if (d.status === "in_progress") {
          timer = setTimeout(tick, POLL_MS);
        } else {
          onDoneRef.current?.(d);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Could not read progress");
        timer = setTimeout(tick, POLL_MS * 2);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id]);

  if (!deployment) return <p className="muted">{error ?? "Starting…"}</p>;

  return (
    <div className="card progress" aria-live="polite">
      <h2>
        {deployment.kind === "rollback" ? "Rollback" : "Deploy"} {shortSha(deployment.commitSha)} to {deployment.environment}{" "}
        <StatusBadge status={deployment.status} />
      </h2>
      <ol className="steps">
        {(deployment.detail?.steps ?? []).map((s, i) => (
          <li key={i} className={s.ok ? "step-ok" : "step-fail"}>
            {s.message}
          </li>
        ))}
        {deployment.status === "in_progress" && <li className="muted">working…</li>}
      </ol>
      <p className="muted">Time: {formatDuration(deployment.startedAt, deployment.finishedAt)}</p>
      {deployment.status === "reverted" && (
        <p>The new version failed its health checks, so the previous version was restored automatically.</p>
      )}
      {deployment.status === "failed" && <p className="error">The environment may need manual attention.</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
