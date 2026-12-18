import { useState, type FormEvent } from "react";
import { api, ApiError, type CheckResult, type Environment, type Report } from "../api/client";
import { shortSha } from "../lib/format";
import DeploymentProgress from "./DeploymentProgress";

export function ReportView({ report }: { report: Report }) {
  return (
    <div className={`card verdict verdict-${report.decision}`}>
      <h2>Safety check: {report.decision.toUpperCase()}</h2>
      {report.findings.length === 0 && <p>No blocking issues found.</p>}
      <ul>
        {report.findings.map((f, i) => (
          <li key={i} className={`finding-${f.severity}`}>
            <strong>{f.severity}</strong> {f.migration}: {f.reason}
            {f.statement && <pre>{f.statement}</pre>}
          </li>
        ))}
      </ul>
      {report.aheadMigrations.length > 0 && (
        <p className="muted">Applied in the database but not in the target: {report.aheadMigrations.join(", ")}</p>
      )}
    </div>
  );
}

interface Props {
  env: Environment;
  candidates: { commitSha: string; startedAt: string }[];
  onChanged: () => void;
}

export default function RollbackPanel({ env, candidates, onChanged }: Props) {
  const [commit, setCommit] = useState("");
  const [result, setResult] = useState<CheckResult | null>(null);
  const [blockedReport, setBlockedReport] = useState<Report | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deploymentId, setDeploymentId] = useState<number | null>(null);

  const reset = (next: string) => {
    setCommit(next);
    setResult(null);
    setBlockedReport(null);
    setAcknowledged(false);
    setConfirm("");
    setError(null);
  };

  const runCheck = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setBlockedReport(null);
    setResult(null);
    try {
      setResult(await api.check(env.name, commit.trim()));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Check failed");
    } finally {
      setBusy(false);
    }
  };

  const decision = result?.report.decision;
  const needsAck = decision === "warn";
  const needsConfirm = env.protected;
  const canRollBack =
    !!result && decision !== "block" && (!needsAck || acknowledged) && (!needsConfirm || confirm === env.name) && !busy;

  const rollBack = async () => {
    if (!result) return;
    setBusy(true);
    setError(null);
    try {
      const d = await api.rollback(env.name, result.commit, needsConfirm ? confirm : undefined, acknowledged);
      setDeploymentId(d.id);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        const report = err.body.report as Report | undefined;
        if (report) setBlockedReport(report);
      } else {
        setError("Rollback failed to start");
      }
    } finally {
      setBusy(false);
    }
  };

  if (deploymentId !== null) {
    return (
      <>
        <DeploymentProgress id={deploymentId} onDone={onChanged} />
        <button className="secondary" onClick={() => { setDeploymentId(null); reset(""); }}>
          Start another
        </button>
      </>
    );
  }

  return (
    <section>
      <form className="card" onSubmit={runCheck}>
        <h2>Roll back {env.name}</h2>
        <p className="muted">
          Choose an earlier commit. The safety check runs first and changes nothing. Currently running:{" "}
          <code>{shortSha(env.currentCommit)}</code>
        </p>
        <label>
          Target commit
          <input
            value={commit}
            onChange={(e) => reset(e.target.value)}
            placeholder="e.g. 3f2a9c1"
            pattern="[0-9a-f]{7,40}"
            title="7 to 40 lowercase hex characters"
            required
          />
        </label>
        {candidates.length > 0 && (
          <p className="muted">
            Previously deployed here:{" "}
            {candidates.map((c) => (
              <button type="button" key={c.commitSha} className="link" onClick={() => reset(c.commitSha)}>
                {shortSha(c.commitSha)}
              </button>
            ))}
          </p>
        )}
        <button type="submit" disabled={busy}>
          {busy && !result ? "Checking…" : "Run safety check"}
        </button>
      </form>

      {error && <p className="error" role="alert">{error}</p>}
      {blockedReport && <ReportView report={blockedReport} />}

      {result && (
        <>
          <p>
            Rolling <code>{env.name}</code> from <code>{shortSha(result.currentCommit)}</code> to <code>{shortSha(result.commit)}</code>
          </p>
          <ReportView report={result.report} />

          {decision !== "block" && (
            <div className="card">
              {needsAck && (
                <label className="check">
                  <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
                  I understand these warnings and want to continue
                </label>
              )}
              {needsConfirm && (
                <label>
                  <span>Type <code>{env.name}</code> to confirm</span>
                  <input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
                </label>
              )}
              <button className="danger" disabled={!canRollBack} onClick={rollBack}>
                Roll back to {shortSha(result.commit)}
              </button>
            </div>
          )}
          {decision === "block" && <p className="error">This rollback is blocked and cannot be started.</p>}
        </>
      )}
    </section>
  );
}
