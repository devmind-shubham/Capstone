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
    <section>
      <h1>Audit log</h1>
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Environment</th>
            <th>Commit</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{new Date(r.timestamp).toLocaleString()}</td>
              <td>{r.actor}</td>
              <td>{r.action}</td>
              <td>{r.environment ?? "-"}</td>
              <td>{r.commitSha ? <code>{r.commitSha}</code> : "-"}</td>
              <td>{r.result}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
