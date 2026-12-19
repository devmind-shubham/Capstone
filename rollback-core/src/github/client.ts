import type {
  AuthenticatedUser,
  BranchInfo,
  CommitDetail,
  CommitInfo,
  Comparison,
  FileChange,
  NewTreeEntry,
  PullInfo,
  RepoSummary,
  TreeEntry,
} from "./types.js";

export type GitHubErrorCode =
  | "bad_token"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "conflict"
  | "validation"
  | "network"
  | "unknown";

export class GitHubError extends Error {
  readonly status: number;
  readonly code: GitHubErrorCode;

  constructor(status: number, code: GitHubErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface GitHubClientOptions {
  token: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface GitHubClient {
  getUser(): Promise<AuthenticatedUser>;
  listRepos(): Promise<RepoSummary[]>;
  listBranches(repo: string): Promise<BranchInfo[]>;
  getBranch(repo: string, branch: string): Promise<BranchInfo>;
  getCommit(repo: string, ref: string): Promise<CommitDetail>;
  compare(repo: string, base: string, head: string): Promise<Comparison>;
  getTree(repo: string, treeSha: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  createTree(repo: string, baseTree: string, entries: NewTreeEntry[]): Promise<string>;
  createCommit(repo: string, message: string, treeSha: string, parents: string[]): Promise<string>;
  createRef(repo: string, ref: string, sha: string): Promise<void>;
  deleteRef(repo: string, ref: string): Promise<void>;
  findOpenPull(repo: string, headBranch: string): Promise<PullInfo | null>;
  createPull(repo: string, input: { title: string; head: string; base: string; body: string }): Promise<PullInfo>;
  getPull(repo: string, number: number): Promise<PullInfo>;
}

/** owner/name, using only characters GitHub allows. Blocks path tricks like "../". */
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function assertRepo(repo: string): void {
  if (!REPO_PATTERN.test(repo) || repo.includes("..")) throw new GitHubError(400, "validation", `invalid repository name: ${repo}`);
}

const PER_PAGE = 100;
const MAX_LIST_PAGES = 10;
const MAX_COMPARE_PAGES = 30;

interface RawCommit {
  sha: string;
  html_url: string;
  parents?: { sha: string }[];
  author?: { login?: string } | null;
  commit: { message: string; author?: { name?: string; date?: string }; tree?: { sha: string } };
}

const toCommit = (c: RawCommit): CommitInfo => ({
  sha: c.sha,
  message: c.commit.message,
  authorName: c.commit.author?.name ?? "unknown",
  authorLogin: c.author?.login ?? null,
  date: c.commit.author?.date ?? "",
  url: c.html_url,
  parents: (c.parents ?? []).map((p) => p.sha),
});

interface RawPull {
  number: number;
  state: "open" | "closed";
  merged?: boolean;
  merged_at: string | null;
  closed_at: string | null;
  html_url: string;
  title: string;
}

const toPull = (p: RawPull): PullInfo => ({
  number: p.number,
  state: p.state,
  merged: p.merged ?? p.merged_at !== null,
  mergedAt: p.merged_at,
  closedAt: p.closed_at,
  htmlUrl: p.html_url,
  title: p.title,
});

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/$/, "");
  const origin = new URL(baseUrl).origin;
  const fetchImpl = options.fetchImpl ?? fetch;
  const token = options.token;

  async function request(
    method: string,
    path: string,
    opts: { query?: Record<string, string | number>; body?: unknown; absoluteUrl?: string } = {},
  ): Promise<{ data: any; headers: Headers }> {
    const url = new URL(opts.absoluteUrl ?? `${baseUrl}${path}`);
    // The token must never be sent anywhere except the configured GitHub API host.
    if (url.origin !== origin) throw new GitHubError(400, "validation", "refusing to send the token to another host");
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v));

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "rollback-console",
          ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new GitHubError(0, "network", "could not reach GitHub");
    }

    if (res.status === 204) return { data: null, headers: res.headers };
    const data = await res.json().catch(() => null);
    if (res.ok) return { data, headers: res.headers };
    throw toError(res, data);
  }

  async function paginate<T>(path: string, query: Record<string, string | number> = {}): Promise<any[]> {
    const items: any[] = [];
    let next: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const { data, headers } = next
        ? await request("GET", "", { absoluteUrl: next })
        : await request("GET", path, { query: { per_page: PER_PAGE, ...query } });
      items.push(...(Array.isArray(data) ? data : []));
      next = /<([^>]+)>;\s*rel="next"/.exec(headers.get("link") ?? "")?.[1];
      if (!next) break;
    }
    return items;
  }

  return {
    async getUser() {
      const { data, headers } = await request("GET", "/user");
      const expires = headers.get("github-authentication-token-expiration");
      return { login: data.login, tokenExpiresAt: expires ? new Date(expires.replace(" UTC", "Z").replace(" ", "T")).toISOString() : null };
    },

    async listRepos() {
      const raw = await paginate("/user/repos", { sort: "pushed", affiliation: "owner,collaborator,organization_member" });
      return raw.map((r) => ({
        fullName: r.full_name,
        defaultBranch: r.default_branch,
        private: !!r.private,
        pushedAt: r.pushed_at ?? null,
        canPush: !!(r.permissions?.push || r.permissions?.admin || r.permissions?.maintain),
      }));
    },

    async listBranches(repo) {
      assertRepo(repo);
      const raw = await paginate(`/repos/${repo}/branches`);
      return raw.map((b) => ({ name: b.name, sha: b.commit.sha, protected: !!b.protected }));
    },

    async getBranch(repo, branch) {
      assertRepo(repo);
      const { data } = await request("GET", `/repos/${repo}/branches/${encodeURIComponent(branch)}`);
      return { name: data.name, sha: data.commit.sha, protected: !!data.protected };
    },

    async getCommit(repo, ref) {
      assertRepo(repo);
      const { data } = await request("GET", `/repos/${repo}/commits/${encodeURIComponent(ref)}`);
      return { ...toCommit(data), treeSha: data.commit.tree.sha };
    },

    async compare(repo, base, head) {
      assertRepo(repo);
      const commits = new Map<string, CommitInfo>();
      const files = new Map<string, FileChange>();
      let meta: { status: Comparison["status"]; ahead_by: number; behind_by: number; total_commits: number } | undefined;

      for (let page = 1; page <= MAX_COMPARE_PAGES; page++) {
        const { data } = await request("GET", `/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`, {
          query: { per_page: PER_PAGE, page },
        });
        meta ??= data;
        let fresh = 0;
        for (const c of data.commits ?? []) {
          if (!commits.has(c.sha)) {
            commits.set(c.sha, toCommit(c));
            fresh++;
          }
        }
        for (const f of data.files ?? []) {
          if (!files.has(f.filename)) {
            files.set(f.filename, {
              path: f.filename,
              previousPath: f.previous_filename,
              status: f.status,
              additions: f.additions ?? 0,
              deletions: f.deletions ?? 0,
              patch: f.patch,
            });
            fresh++;
          }
        }
        if (fresh === 0) break;
      }

      const m = meta!;
      return {
        status: m.status,
        aheadBy: m.ahead_by,
        behindBy: m.behind_by,
        totalCommits: m.total_commits,
        commits: [...commits.values()],
        files: [...files.values()],
        commitsTruncated: commits.size < m.total_commits,
      };
    },

    async getTree(repo, treeSha) {
      assertRepo(repo);
      const { data } = await request("GET", `/repos/${repo}/git/trees/${encodeURIComponent(treeSha)}`, { query: { recursive: 1 } });
      return {
        entries: (data.tree as TreeEntry[]).filter((e) => e.type !== "tree"),
        truncated: !!data.truncated,
      };
    },

    async createTree(repo, baseTree, entries) {
      assertRepo(repo);
      const { data } = await request("POST", `/repos/${repo}/git/trees`, { body: { base_tree: baseTree, tree: entries } });
      return data.sha;
    },

    async createCommit(repo, message, treeSha, parents) {
      assertRepo(repo);
      const { data } = await request("POST", `/repos/${repo}/git/commits`, { body: { message, tree: treeSha, parents } });
      return data.sha;
    },

    async createRef(repo, ref, sha) {
      assertRepo(repo);
      await request("POST", `/repos/${repo}/git/refs`, { body: { ref, sha } });
    },

    async deleteRef(repo, ref) {
      assertRepo(repo);
      await request("DELETE", `/repos/${repo}/git/${ref.split("/").map(encodeURIComponent).join("/")}`);
    },

    async findOpenPull(repo, headBranch) {
      assertRepo(repo);
      const owner = repo.split("/")[0];
      const { data } = await request("GET", `/repos/${repo}/pulls`, { query: { head: `${owner}:${headBranch}`, state: "open" } });
      return Array.isArray(data) && data.length > 0 ? toPull(data[0]) : null;
    },

    async createPull(repo, input) {
      assertRepo(repo);
      const { data } = await request("POST", `/repos/${repo}/pulls`, { body: input });
      return toPull(data);
    },

    async getPull(repo, number) {
      assertRepo(repo);
      const { data } = await request("GET", `/repos/${repo}/pulls/${number}`);
      return toPull(data);
    },
  };
}

function toError(res: Response, data: any): GitHubError {
  const detail: string = typeof data?.message === "string" ? data.message : res.statusText;
  const remaining = res.headers.get("x-ratelimit-remaining");

  if (res.status === 401) return new GitHubError(401, "bad_token", "GitHub rejected the token. It may be expired or revoked.");
  if (res.status === 403 || res.status === 429) {
    if (remaining === "0" || /rate limit/i.test(detail)) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const when = reset ? ` Try again after ${new Date(reset * 1000).toLocaleTimeString()}.` : "";
      return new GitHubError(res.status, "rate_limited", `GitHub rate limit reached.${when}`);
    }
    return new GitHubError(403, "forbidden", `GitHub refused the request: ${detail}. Check the token's permissions and organization approval.`);
  }
  if (res.status === 404) return new GitHubError(404, "not_found", "GitHub says this does not exist, or the token has no access to it.");
  if (res.status === 409) return new GitHubError(409, "conflict", `GitHub reported a conflict: ${detail}`);
  if (res.status === 422) {
    const extra = Array.isArray(data?.errors) ? ` (${data.errors.map((e: any) => e.message ?? e.code).filter(Boolean).join("; ")})` : "";
    return new GitHubError(422, "validation", `GitHub rejected the request: ${detail}${extra}`);
  }
  return new GitHubError(res.status, "unknown", `GitHub returned ${res.status}: ${detail}`);
}
