import { memo, useCallback, useDeferredValue, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { PrRollback } from "../api/client";
import { Icon, Skeleton } from "../components/ui";
import { POLL_MS, usePrRollbacks } from "../hooks/queries";
import { shortSha } from "../lib/format";

type Filter = "all" | "open" | "merged" | "closed";
const FILTERS: Filter[] = ["all", "open", "merged", "closed"];
const LABEL = { open: "Waiting for review", merged: "Merged", closed: "Closed" } as const;
const stateOf = (r: PrRollback) => (r.status === "failed" ? "failed" : r.status === "creating" ? "creating" : r.prState);

export default function RollbacksPage() {
  const { data: rows, error, isLoading } = usePrRollbacks();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  // Typing stays responsive: the table filters from a deferred copy of the text.
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const toggle = useCallback((id: number) => setOpen((cur) => (cur === id ? null : id)), []);

  const stats = useMemo(() => {
    const list = rows ?? [];
    const month = new Date().getMonth();
    return {
      waiting: list.filter((r) => r.status === "created" && r.prState === "open").length,
      merged: list.filter((r) => r.prState === "merged" && r.prMergedAt && new Date(r.prMergedAt).getMonth() === month).length,
      closed: list.filter((r) => r.prState === "closed").length,
      repos: new Set(list.map((r) => r.repo)).size,
    };
  }, [rows]);

  const visible = useMemo(
    () =>
      (rows ?? []).filter(
        (r) =>
          (filter === "all" || (r.status === "created" && r.prState === filter)) &&
          (!deferred || r.repo.toLowerCase().includes(deferred) || r.targetSha.startsWith(deferred) || r.commits.some((c) => c.sha.startsWith(deferred))),
      ),
    [rows, filter, deferred],
  );

  return (
    <section className="fade">
      <div className="page-head">
        <div>
          <h1>Rollbacks</h1>
          <p>Every rollback pull request, with the commits it undid.</p>
        </div>
        <Link to="/new" className="btn" style={{ display: "inline-flex", alignItems: "center", gap: 8, background: "var(--brand)", color: "var(--on-brand)", padding: "0 14px", height: 36, borderRadius: 7, fontWeight: 600, textDecoration: "none" }}>
          <Icon name="plus" />
          New rollback
        </Link>
      </div>

      {isLoading && <Skeleton />}
      {error && <p className="error" role="alert">{error.message}{rows ? " (showing last known data)" : ""}</p>}

      {rows && (
        <>
          <div className="stats">
            <div className="stat"><b>{stats.waiting}</b><span>waiting for review</span></div>
            <div className="stat"><b>{stats.merged}</b><span>merged this month</span></div>
            <div className="stat"><b>{stats.closed}</b><span>closed without merging</span></div>
            <div className="stat"><b>{stats.repos}</b><span>{stats.repos === 1 ? "repository" : "repositories"}</span></div>
          </div>

          {rows.length === 0 ? (
            <div className="card">
              <p className="muted">
                No rollbacks yet. <Link to="/new">Create one</Link>.
              </p>
            </div>
          ) : (
            <>
              <div className="toolbar">
                <input type="search" aria-label="Search" placeholder="Search repository or commit…" value={query} onChange={(e) => setQuery(e.target.value)} />
                <div className="seg" role="group" aria-label="Status filter">
                  {FILTERS.map((f) => (
                    <button key={f} className={filter === f ? "on" : ""} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                      {f[0].toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="card flush">
                <table>
                  <thead>
                    <tr><th>Repository</th><th>Went back to</th><th>Commits undone</th><th>Started by</th><th>Pull request</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {visible.map((r) => (
                      <RollbackRow key={r.id} r={r} expanded={open === r.id} onToggle={toggle} />
                    ))}
                    {visible.length === 0 && <tr><td colSpan={6} className="muted">Nothing matches.</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <p className="hint">Status refreshes every {POLL_MS / 1000} seconds from GitHub. “Merged” means merged on GitHub — the tool cannot see whether it has been deployed.</p>
        </>
      )}
    </section>
  );
}

// Memoised: a refresh that changes one rollback re-renders only that row.
const RollbackRow = memo(function RollbackRow({ r, expanded, onToggle }: { r: PrRollback; expanded: boolean; onToggle: (id: number) => void }) {
  const state = stateOf(r);
  const pending = state === "creating";
  return (
    <>
      <tr className={pending ? "pending" : undefined}>
        <td>
          <b>{r.repo.split("/")[1] ?? r.repo}</b>
          <div className="muted"><code>{r.branch}</code></div>
        </td>
        <td><code>{shortSha(r.targetSha)}</code></td>
        <td>
          <button className="disclose" onClick={() => onToggle(r.id)} aria-expanded={expanded}>
            <Icon name="chev" />
            {r.commitCount} commit{r.commitCount === 1 ? "" : "s"}
          </button>
        </td>
        <td>
          {r.actor}
          <div className="muted">{new Date(r.createdAt).toLocaleString()}</div>
        </td>
        <td>{r.prUrl ? <a href={r.prUrl} target="_blank" rel="noreferrer">#{r.prNumber} <Icon name="ext" /></a> : "—"}</td>
        <td>
          {state === "failed" || state === "creating" ? (
            <span className={`pill ${state === "failed" ? "danger" : "open"}`}>{state === "failed" ? "Failed" : "Creating…"}</span>
          ) : (
            <span className={`pill ${state}`}>{LABEL[state]}</span>
          )}
          {state === "merged" && r.prMergedAt && <div className="muted">{new Date(r.prMergedAt).toLocaleString()}</div>}
          {r.syncError && <div className="muted" title={r.syncError}>status may be out of date</div>}
          {r.error && <div className="error">{r.error}</div>}
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={6}>
            {r.commitsTruncated && <p className="muted">Only the most recent commits were recorded.</p>}
            <ul className="commit-list">
              {r.commits.map((c) => (
                <li key={c.sha}>
                  <a href={c.url} target="_blank" rel="noreferrer"><code>{shortSha(c.sha)}</code></a> {c.message.split("\n")[0]}{" "}
                  <span className="muted">— {c.authorLogin ?? c.authorName}</span>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
});
