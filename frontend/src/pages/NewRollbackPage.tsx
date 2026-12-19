import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, type Me, type PrRollback, type Preview } from "../api/client";
import { Alert, Avatar, BusyOverlay, Icon, Skeleton, Switch } from "../components/ui";
import { useBranches, useCreateRollbackPr, useGithubConnection, usePreviewRollback, useRepos } from "../hooks/queries";
import { shortSha } from "../lib/format";

const EFFECT: Record<string, { label: string; cls: string }> = {
  delete: { label: "removed", cls: "danger" },
  restore: { label: "restored", cls: "merged" },
  revert: { label: "changed back", cls: "closed" },
  kept: { label: "kept", cls: "merged" },
};
const COMMIT_RE = /^[0-9a-fA-F]{7,40}$/;

function Stepper({ step }: { step: 1 | 2 | 3 }) {
  const items = ["Choose commit", "Review impact", "Pull request"];
  return (
    <ol className="stepper" aria-label="Progress" style={{ listStyle: "none", padding: 0 }}>
      {items.map((label, i) => {
        const n = i + 1;
        const state = n < step ? "done" : n === step ? "on" : "";
        return (
          <li key={label} className={`step ${state}`} aria-current={n === step ? "step" : undefined}>
            <i>{n < step ? "✓" : n}</i>
            {label}
          </li>
        );
      })}
    </ol>
  );
}

export default function NewRollbackPage({ me }: { me: Me }) {
  const operator = me.role === "operator";
  const { data: conn } = useGithubConnection();
  const connected = !!conn?.connected;
  const repos = useRepos(operator && connected);
  const [repo, setRepo] = useState("");
  const branches = useBranches(repo);
  const [branchChoice, setBranchChoice] = useState("");
  const [commit, setCommit] = useState("");
  const [keepMigrations, setKeepMigrations] = useState(true);
  const [title, setTitle] = useState("");
  const [ack, setAck] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [created, setCreated] = useState<PrRollback | null>(null);
  const previewMut = usePreviewRollback();
  const createMut = useCreateRollbackPr();

  // The branch is derived: the user's choice if it exists, else the repo's default branch.
  const branch = useMemo(() => {
    const list = branches.data ?? [];
    if (list.some((b) => b.name === branchChoice)) return branchChoice;
    const def = repos.data?.find((r) => r.fullName === repo)?.defaultBranch;
    return list.find((b) => b.name === def)?.name ?? list[0]?.name ?? "";
  }, [branches.data, branchChoice, repos.data, repo]);
  const branchInfo = branches.data?.find((b) => b.name === branch);

  useEffect(() => setPreview(null), [repo, branch, commit]);

  if (!operator) return <p className="muted">Only operators can create rollback pull requests.</p>;

  const err = (previewMut.error ?? createMut.error) as ApiError | null;
  const needsAck = !!preview?.warnings.some((w) => w.severity === "warn");
  const step: 1 | 2 | 3 = created ? 3 : preview ? 2 : 1;

  const runPreview = (keep: boolean) =>
    previewMut.mutate(
      { repo, branch, commit: commit.trim().toLowerCase(), keepMigrations: keep },
      {
        onSuccess: (p) => {
          setPreview(p);
          setTitle(`Roll back ${branch} to ${shortSha(p.targetSha)} (undo ${p.stats.commits} commit${p.stats.commits === 1 ? "" : "s"})`);
          setAck(false);
        },
      },
    );

  const create = () => {
    if (!preview) return;
    createMut.mutate(
      { repo, branch, commit: preview.targetSha, keepMigrations, title, expectedHeadSha: preview.headSha, preview, actor: me.username },
      { onSuccess: setCreated },
    );
  };

  if (created) {
    return (
      <section className="fade">
        <Stepper step={3} />
        <div className="card">
          <div className="success-hero">
            <div className="tick">
              <Icon name="check" />
            </div>
            <h1>Pull request created</h1>
            <p className="sub" style={{ margin: "6px 0 18px" }}>
              Nothing was merged. Your reviewers are in control.
            </p>
            <div className="row" style={{ justifyContent: "center" }}>
              <a className="btn" href={created.prUrl ?? "#"} target="_blank" rel="noreferrer" style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                View {created.repo} #{created.prNumber} on GitHub <Icon name="ext" />
              </a>
              <Link to="/">Go to dashboard</Link>
            </div>
          </div>
        </div>
        <div className="card flush">
          <div className="card-h">
            <h2>What happens next</h2>
          </div>
          <div className="card-b">
            <ol className="timeline">
              <li><i>1</i><b>Review</b><div className="sub">Reviewers approve the PR on GitHub. Your branch protection rules still apply.</div></li>
              <li><i>2</i><b>Merge</b><div className="sub">Someone merges it. The dashboard status changes to merged within seconds.</div></li>
              <li><i>3</i><b>Deploy</b><div className="sub">Your CI/CD deploys the branch as it does for any merge. This tool does not see that step.</div></li>
            </ol>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="fade">
      <BusyOverlay show={previewMut.isPending} label="Reading commits and files from GitHub…" />
      <BusyOverlay show={createMut.isPending} label="Opening the pull request on GitHub…" />
      <div className="page-head">
        <div>
          <h1>{preview ? `Roll back ${preview.branch} to ${shortSha(preview.targetSha)}` : "New rollback"}</h1>
          <p>{preview ? "Review what this pull request will change." : "Choose where to go back to. Nothing is created on GitHub until the final step."}</p>
        </div>
      </div>
      <Stepper step={step} />

      {conn && !connected && (
        <Alert kind="warn" title="GitHub is not connected">
          <Link to="/github">Connect GitHub</Link> to choose a repository.
        </Alert>
      )}
      {err && <Alert kind="danger" title="Could not continue">{err.message}</Alert>}

      {!preview && (
        <>
          <div className="card">
            <div className="stack">
              <div className="cols-3">
                <label>
                  Repository
                  <select value={repo} onChange={(e) => { setRepo(e.target.value); setBranchChoice(""); }} disabled={!connected}>
                    <option value="">{repos.isLoading ? "Loading…" : "Choose a repository"}</option>
                    {repos.data?.map((r) => (
                      <option key={r.fullName} value={r.fullName} disabled={!r.canPush}>
                        {r.fullName}
                        {r.private ? " (private)" : ""}
                        {r.canPush ? "" : " (no write access)"}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Branch
                  <select value={branch} onChange={(e) => setBranchChoice(e.target.value)} disabled={!repo || branches.isLoading}>
                    {branches.data?.map((b) => (
                      <option key={b.name} value={b.name}>
                        {b.name}
                        {b.protected ? " · protected" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Roll back to commit
                  <input className="mono" value={commit} onChange={(e) => setCommit(e.target.value)} placeholder="e.g. 3f2a9c1" spellCheck={false} />
                </label>
              </div>
              {branchInfo && (
                <p className="hint">
                  Branch <code>{branchInfo.name}</code> is at <code>{shortSha(branchInfo.sha)}</code>.
                </p>
              )}
            </div>
          </div>
          <Alert kind="info">The preview only reads from GitHub. You will see exactly which commits and files are affected before anything is created.</Alert>
          <div className="actions">
            <button onClick={() => runPreview(keepMigrations)} disabled={previewMut.isPending || !repo || !branch || !COMMIT_RE.test(commit.trim())}>
              {previewMut.isPending ? "Checking…" : "Preview impact"}
              <Icon name="chev" />
            </button>
          </div>
        </>
      )}

      {preview && (
        <>
          {preview.blocked ? (
            <Alert kind="danger" title="Cannot roll back">{preview.blocked}</Alert>
          ) : (
            <>
              <div className="stats">
                <div className="stat"><b>{preview.stats.commits}</b><span>commit{preview.stats.commits === 1 ? "" : "s"} undone</span></div>
                <div className="stat"><b>{preview.stats.files}</b><span>file{preview.stats.files === 1 ? "" : "s"} change</span></div>
                <div className="stat"><b className="add">+{preview.stats.linesRestored}</b><span>lines restored</span></div>
                <div className="stat"><b className="del">−{preview.stats.linesRemoved}</b><span>lines removed</span></div>
              </div>

              {preview.warnings.map((w, i) => (
                <Alert key={i} kind={w.severity === "warn" ? "warn" : "info"} title={w.severity === "warn" ? "Warning" : "Note"}>
                  {w.message}
                  {w.paths && w.paths.length > 0 && (
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {w.paths.slice(0, 10).map((p) => <li key={p}><code>{p}</code></li>)}
                    </ul>
                  )}
                </Alert>
              ))}

              <div className="card flush">
                <div className="card-h"><h2>Commits that will be undone</h2><span className="muted">Newest first{preview.commitsTruncated ? " · most recent only" : ""}</span></div>
                <table>
                  <thead><tr><th>Commit</th><th>Message</th><th>Author</th><th>Date</th></tr></thead>
                  <tbody>
                    {preview.commits.map((c) => (
                      <tr key={c.sha}>
                        <td><a href={c.url} target="_blank" rel="noreferrer"><code>{shortSha(c.sha)}</code></a></td>
                        <td>{c.message.split("\n")[0]}</td>
                        <td><span className="person"><Avatar small name={c.authorLogin ?? c.authorName} />{c.authorLogin ?? c.authorName}</span></td>
                        <td className="muted">{new Date(c.date).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="card flush">
                <div className="card-h"><h2>Files that change</h2><span className="muted">{preview.files.length} file{preview.files.length === 1 ? "" : "s"}</span></div>
                <table>
                  <tbody>
                    {preview.files.slice(0, 200).map((f) => (
                      <tr key={f.path}>
                        <td><code>{f.path}</code></td>
                        <td><span className={`pill plain ${EFFECT[f.effect]?.cls}`}>{EFFECT[f.effect]?.label}</span></td>
                        <td>{f.effect === "kept" ? <span className="muted">—</span> : <><span className="add">+{f.deletions}</span> <span className="del">−{f.additions}</span></>}</td>
                      </tr>
                    ))}
                    {preview.files.length > 200 && <tr><td colSpan={3} className="muted">+ {preview.files.length - 200} more files</td></tr>}
                  </tbody>
                </table>
              </div>

              <div className="card">
                <div className="stack">
                  <Switch
                    label="Keep database migration files"
                    checked={keepMigrations}
                    onChange={(v) => { setKeepMigrations(v); runPreview(v); }}
                  >
                    Recommended. Migrations stay as they are on the branch so environments that already applied them are not broken.
                  </Switch>
                  <label>
                    Pull request title
                    <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
                  </label>
                  <p className="hint">Opens a PR into <code>{preview.branch}</code> with one commit that makes the code identical to <code>{shortSha(preview.targetSha)}</code>. Nothing is merged or force-pushed.</p>
                  {needsAck && (
                    <label className="check">
                      <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I have read the warnings above
                    </label>
                  )}
                </div>
              </div>
            </>
          )}
          <div className="actions">
            <button className="secondary" onClick={() => setPreview(null)}>Back</button>
            {!preview.blocked && (
              <button onClick={create} disabled={createMut.isPending || !title.trim() || (needsAck && !ack)}>
                {createMut.isPending ? "Creating…" : "Create pull request"}
              </button>
            )}
          </div>
        </>
      )}
      {!repos.data && connected && repos.isLoading && <Skeleton rows={1} />}
    </section>
  );
}
