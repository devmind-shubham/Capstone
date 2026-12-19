export class ApiError extends Error {
  readonly status: number;
  /** Extra fields the server sent with the error, such as a safety report. */
  readonly body: Record<string, unknown>;

  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface Me {
  username: string;
  role: "viewer" | "operator";
}

export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  environment: string | null;
  repo?: string | null;
  commitSha: string | null;
  result: string;
  timestamp: string;
}

export interface GithubConnection {
  connected: boolean;
  login?: string;
  tokenExpiresAt?: string | null;
  lastVerifiedAt?: string;
}
export interface Repo {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  pushedAt: string | null;
  canPush: boolean;
}
export interface Branch {
  name: string;
  sha: string;
  protected: boolean;
}
export interface CommitRow {
  sha: string;
  message: string;
  authorName: string;
  authorLogin: string | null;
  date: string;
  url: string;
}
export interface PreviewWarning {
  kind: string;
  severity: "warn" | "info";
  message: string;
  paths?: string[];
}
export interface PreviewFile {
  path: string;
  status: string;
  effect: "delete" | "restore" | "revert" | "kept";
  additions: number;
  deletions: number;
}
export interface Preview {
  repo: string;
  branch: string;
  headSha: string;
  targetSha: string;
  target: CommitRow | null;
  commits: CommitRow[];
  files: PreviewFile[];
  stats: { commits: number; files: number; linesRestored: number; linesRemoved: number };
  warnings: PreviewWarning[];
  blocked: string | null;
  commitsTruncated: boolean;
  keepMigrations: boolean;
}
export type PrState = "open" | "merged" | "closed";
export interface PrRollback {
  id: number;
  actor: string;
  repo: string;
  branch: string;
  targetSha: string;
  title: string;
  status: "creating" | "created" | "failed";
  error: string | null;
  rollbackBranch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  prState: PrState;
  prMergedAt: string | null;
  prClosedAt: string | null;
  syncError: string | null;
  keepMigrations: boolean;
  commitCount: number;
  filesChanged: number;
  commitsTruncated: boolean;
  commits: CommitRow[];
  warnings: PreviewWarning[];
  createdAt: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    ...init,
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error, ...rest } = body as { error?: string };
    throw new ApiError(res.status, error ?? `request failed (${res.status})`, rest);
  }
  return body as T;
}

const post = <T>(path: string, body: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(body) });

export const api = {
  me: () => request<Me>("/auth/me"),
  login: (username: string, password: string) => post<Me>("/auth/login", { username, password }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  githubConnection: () => request<GithubConnection>("/github/connection"),
  connectGithub: (token: string) => request<GithubConnection>("/github/connection", { method: "PUT", body: JSON.stringify({ token }) }),
  disconnectGithub: () => request<GithubConnection>("/github/connection", { method: "DELETE" }),
  repos: () => request<Repo[]>("/github/repos"),
  branches: (repo: string) => request<Branch[]>(`/github/repos/${repo}/branches`),
  previewRollback: (repo: string, branch: string, commit: string, keepMigrations: boolean) =>
    post<Preview>("/pr-rollbacks/preview", { repo, branch, commit, keepMigrations }),
  createRollbackPr: (p: { repo: string; branch: string; commit: string; keepMigrations: boolean; title: string; expectedHeadSha: string }) =>
    post<PrRollback>("/pr-rollbacks", p),
  prRollbacks: () => request<PrRollback[]>("/pr-rollbacks"),
  audit: () => request<AuditEntry[]>("/audit?limit=100"),
};
