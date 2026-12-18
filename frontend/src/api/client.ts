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

export type DeploymentStatus = "in_progress" | "succeeded" | "failed" | "reverted" | "rolled_back";

export interface Step {
  at: string;
  message: string;
  ok: boolean;
}

export interface Deployment {
  id: number;
  environment: string;
  commitSha: string;
  kind: "deploy" | "rollback";
  previousCommit: string | null;
  status: DeploymentStatus;
  actor: string;
  startedAt: string;
  finishedAt: string | null;
  detail: { steps: Step[] } | null;
}

export interface Environment {
  name: string;
  description: string;
  protected: boolean;
  currentCommit: string | null;
  /** What the running container reports; can differ from currentCommit. */
  liveCommit: string | null;
  healthy: boolean;
  lastDeployment: { id: number; status: DeploymentStatus; kind: string; startedAt: string } | null;
}

export interface Finding {
  severity: "block" | "warn";
  migration: string;
  statement: string;
  reason: string;
}

export interface Report {
  decision: "pass" | "warn" | "block";
  findings: Finding[];
  aheadMigrations: string[];
  pendingMigrations: string[];
}

export interface CheckResult {
  environment: string;
  commit: string;
  currentCommit: string | null;
  report: Report;
}

export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  environment: string | null;
  commitSha: string | null;
  result: string;
  timestamp: string;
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
  environments: () => request<Environment[]>("/environments"),
  deployments: (name: string) => request<Deployment[]>(`/environments/${encodeURIComponent(name)}/deployments`),
  candidates: (name: string) =>
    request<{ commitSha: string; startedAt: string }[]>(`/environments/${encodeURIComponent(name)}/candidates`),
  check: (environment: string, commit: string) => post<CheckResult>("/rollbacks/check", { environment, commit }),
  rollback: (environment: string, commit: string, confirm: string | undefined, acknowledgeWarnings: boolean) =>
    post<Deployment>("/rollbacks", { environment, commit, confirm, acknowledgeWarnings }),
  deploy: (environment: string, commit: string, confirm: string | undefined, acknowledgeWarnings = false) =>
    post<Deployment>("/deployments", { environment, commit, confirm, acknowledgeWarnings }),
  deployment: (id: number) => request<Deployment>(`/deployments/${id}`),
  audit: () => request<AuditEntry[]>("/audit?limit=100"),
};
