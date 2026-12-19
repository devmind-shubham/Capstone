import { useEffect, useState } from "react";
import { api, type AuditEntry } from "../api/client";

export default function AuditPage() {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.audit().then(setRows).catch((e) => setError(e.message));
  }, []);

  if (error) return <p className="error">{error}</p>;
  if (!rows) return <p className="muted">Loading audit log…</p>;

  return (
    <section className="fade">
      <div className="page-head"><div><h1>Audit log</h1><p>Who did what, and when.</p></div></div>
      <div className="card flush"><table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Repo / environment</th>
            <th>Commit</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{new Date(r.timestamp).toLocaleString()}</td>
              <td>{r.actor}</td>
              <td><code>{r.action}</code></td>
              <td>{r.repo ?? r.environment ?? "-"}</td>
              <td>{r.commitSha ? <code>{r.commitSha}</code> : "-"}</td>
              <td><span className={`pill ${r.result === "ok" ? "merged" : r.result === "blocked" ? "warn" : "danger"}`}>{r.result}</span></td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </section>
  );
}
