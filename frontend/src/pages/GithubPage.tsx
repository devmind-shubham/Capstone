import { useState } from "react";
import type { Me } from "../api/client";
import { Avatar, BusyOverlay, Skeleton } from "../components/ui";
import { useConnectGithub, useDisconnectGithub, useGithubConnection } from "../hooks/queries";

export default function GithubPage({ me }: { me: Me }) {
  const { data: conn, error: loadError } = useGithubConnection();
  const connect = useConnectGithub();
  const disconnect = useDisconnectGithub();
  const [token, setToken] = useState("");
  const canEdit = me.role === "operator";
  const error = (connect.error ?? disconnect.error ?? loadError) as Error | null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    connect.mutate(token.trim(), { onSuccess: () => setToken("") });
  };

  return (
    <section className="fade">
      <BusyOverlay show={connect.isPending} label="Verifying your token with GitHub…" />
      <div className="page-head">
        <div>
          <h1>GitHub connection</h1>
          <p>Connect once. Everything this tool does on GitHub is a pull request — it never merges or force-pushes.</p>
        </div>
      </div>
      {error && <p className="error" role="alert">{error.message}</p>}

      <div className="cols-2">
        {!conn ? (
          <Skeleton rows={1} />
        ) : (
          <div className="card flush">
            <div className="card-h">
              <h2>Personal access token</h2>
              <span className={`pill ${conn.connected ? "merged" : "closed"}`}>{conn.connected ? "Connected" : "Not connected"}</span>
            </div>
            <div className="card-b">
              {conn.connected && (
                <div className="row" style={{ gap: 14 }}>
                  <Avatar name={conn.login ?? "?"} />
                  <div>
                    <b>{conn.login}</b>
                    <div className="sub">
                      {conn.tokenExpiresAt ? `Token expires ${new Date(conn.tokenExpiresAt).toLocaleDateString()}` : "No expiry date reported"}. Stored
                      encrypted; never shown again.
                    </div>
                  </div>
                </div>
              )}
              {canEdit ? (
                <form className="stack" onSubmit={submit}>
                  <label>
                    {conn.connected ? "Replace token" : "Token"}
                    <input
                      type="password"
                      autoComplete="off"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      placeholder="github_pat_…"
                    />
                  </label>
                  <div className="row">
                    <button disabled={connect.isPending || token.trim().length < 20}>
                      {connect.isPending ? "Checking with GitHub…" : conn.connected ? "Save new token" : "Connect"}
                    </button>
                    {conn.connected && (
                      <button type="button" className="secondary" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>
                        Disconnect
                      </button>
                    )}
                  </div>
                </form>
              ) : (
                !conn.connected && <p className="muted">Not connected. Ask an operator to connect GitHub.</p>
              )}
            </div>
          </div>
        )}

        <div className="card flush">
          <div className="card-h">
            <h2>Required permissions</h2>
          </div>
          <div className="card-b">
            <p className="sub">Use a fine-grained token limited to the repositories you want to roll back.</p>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>Contents</span>
              <span className="pill open plain">Read &amp; write</span>
            </div>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>Pull requests</span>
              <span className="pill open plain">Read &amp; write</span>
            </div>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span>Metadata</span>
              <span className="pill closed plain">Read</span>
            </div>
            <p className="hint">Stored encrypted (AES-256-GCM).</p>
          </div>
        </div>
      </div>
    </section>
  );
}
