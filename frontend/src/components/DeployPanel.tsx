import { useState, type FormEvent } from "react";
import { api, ApiError, type Environment, type Report } from "../api/client";
import DeploymentProgress from "./DeploymentProgress";
import { ReportView } from "./RollbackPanel";

export default function DeployPanel({ env, onChanged }: { env: Environment; onChanged: () => void }) {
  const [commit, setCommit] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when the release changes the database in a way a later rollback cannot undo.
  const [report, setReport] = useState<Report | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [deploymentId, setDeploymentId] = useState<number | null>(null);

  const changeCommit = (value: string) => {
    setCommit(value);
    setReport(null);
    setAcknowledged(false);
    setError(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const d = await api.deploy(env.name, commit.trim(), env.protected ? confirm : undefined, acknowledged);
      setDeploymentId(d.id);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setReport((err.body.report as Report | undefined) ?? null);
      } else {
        setError("Deploy failed to start");
      }
    } finally {
      setBusy(false);
    }
  };

  if (deploymentId !== null) {
    return (
      <>
        <DeploymentProgress id={deploymentId} onDone={onChanged} />
        <button
          className="secondary"
          onClick={() => {
            setDeploymentId(null);
            changeCommit("");
            setConfirm("");
          }}
        >
          Start another
        </button>
      </>
    );
  }

  const needsAck = report !== null;
  const disabled = busy || (env.protected && confirm !== env.name) || (needsAck && !acknowledged);

  return (
    <form className="card" onSubmit={submit}>
      <h2>Deploy a new version to {env.name}</h2>
      <p className="muted">Builds an image from the commit, starts it, and reverts automatically if health checks fail.</p>
      <label>
        Commit to deploy
        <input value={commit} onChange={(e) => changeCommit(e.target.value)} pattern="[0-9a-f]{7,40}" placeholder="e.g. 3f2a9c1" required />
      </label>
      {env.protected && (
        <label>
          <span>Type <code>{env.name}</code> to confirm</span>
          <input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {report && <ReportView report={report} />}
      {needsAck && (
        <label className="check">
          <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
          I understand a later rollback past this change will be blocked
        </label>
      )}
      <button type="submit" disabled={disabled}>
        {busy ? "Starting…" : "Deploy"}
      </button>
    </form>
  );
}
