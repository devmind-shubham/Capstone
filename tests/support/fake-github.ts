import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A small in-memory stand-in for the parts of the GitHub REST API the rollback tool uses.
// It models commits, trees, branches, compare (with pagination), refs and pull requests, so the
// real client code runs unchanged against it. It is used only in tests.

interface Commit {
  sha: string;
  seq: number;
  message: string;
  authorName: string;
  authorLogin: string;
  date: string;
  parents: string[];
  tree: string;
}
type Entry = { mode: string; type: "blob" | "tree" | "commit"; sha: string };
interface Pull {
  number: number;
  title: string;
  head: string;
  base: string;
  state: "open" | "closed";
  merged: boolean;
  mergedAt: string | null;
  closedAt: string | null;
  body: string;
}

const sha1 = (s: string) => createHash("sha1").update(s).digest("hex");

export interface FakeOptions {
  token?: string;
  user?: string;
  /** Items per page for list endpoints; small values exercise pagination. */
  pageSize?: number;
}

export class FakeRepo {
  readonly commits = new Map<string, Commit>();
  readonly trees = new Map<string, Map<string, Entry>>();
  readonly blobs = new Map<string, string>();
  readonly branches = new Map<string, string>();
  readonly pulls: Pull[] = [];
  /** Paths whose patch GitHub would omit (large files). */
  omitPatchFor = new Set<string>();
  private seq = 0;
  private pullNumber = 0;

  constructor(readonly fullName: string) {}

  private blob(content: string): string {
    const sha = sha1(`blob:${content}`);
    this.blobs.set(sha, content);
    return sha;
  }

  private tree(entries: Map<string, Entry>): string {
    const sorted = [...entries.entries()].sort(([a], [b]) => a.localeCompare(b));
    const sha = sha1(`tree:${JSON.stringify(sorted)}`);
    this.trees.set(sha, new Map(sorted));
    return sha;
  }

  /** Adds a commit on `branch`. `files` maps path -> content, or null to delete the path. */
  commit(opts: { message: string; files: Record<string, string | null>; branch?: string; author?: string; date?: string }): string {
    const branch = opts.branch ?? "main";
    const parent = this.branches.get(branch);
    const base = parent ? new Map(this.trees.get(this.commits.get(parent)!.tree)!) : new Map<string, Entry>();
    for (const [path, content] of Object.entries(opts.files)) {
      if (content === null) base.delete(path);
      else base.set(path, { mode: "100644", type: "blob", sha: this.blob(content) });
    }
    return this.addCommit(opts.message, this.tree(base), parent ? [parent] : [], opts.author ?? "Dev One", opts.date, branch);
  }

  private addCommit(message: string, tree: string, parents: string[], author: string, date?: string, branch?: string): string {
    this.seq += 1;
    const sha = sha1(`commit:${this.fullName}:${this.seq}:${message}:${tree}:${parents.join(",")}`);
    this.commits.set(sha, {
      sha,
      seq: this.seq,
      message,
      authorName: author,
      authorLogin: author.toLowerCase().replace(/\s+/g, ""),
      date: date ?? new Date(Date.UTC(2026, 11, 1, 10, this.seq)).toISOString(),
      parents,
      tree,
    });
    if (branch) this.branches.set(branch, sha);
    return sha;
  }

  /** Commits made through the API (no branch): used by POST /git/commits. */
  createCommit(message: string, tree: string, parents: string[]): string {
    return this.addCommit(message, tree, parents, "Token Owner");
  }

  createTree(baseTree: string | undefined, items: { path: string; mode: string; type: "blob" | "tree" | "commit"; sha: string | null }[]): string {
    const entries = new Map(baseTree ? this.trees.get(baseTree) : []);
    for (const it of items) {
      if (it.sha === null) entries.delete(it.path);
      else entries.set(it.path, { mode: it.mode, type: it.type, sha: it.sha });
    }
    return this.tree(entries);
  }

  ancestors(sha: string): Set<string> {
    const seen = new Set<string>();
    const stack = [sha];
    while (stack.length) {
      const s = stack.pop()!;
      if (seen.has(s)) continue;
      seen.add(s);
      stack.push(...(this.commits.get(s)?.parents ?? []));
    }
    return seen;
  }

  content(sha: string): string {
    return this.blobs.get(sha) ?? "";
  }

  mergePull(number: number): void {
    const pr = this.pulls.find((p) => p.number === number)!;
    pr.state = "closed";
    pr.merged = true;
    pr.mergedAt = new Date().toISOString();
    pr.closedAt = pr.mergedAt;
    const headSha = this.branches.get(pr.head)!;
    this.branches.set(pr.base, headSha); // fast-forward is enough for tests
  }

  closePull(number: number): void {
    const pr = this.pulls.find((p) => p.number === number)!;
    pr.state = "closed";
    pr.closedAt = new Date().toISOString();
  }

  nextPullNumber(): number {
    this.pullNumber += 1;
    return this.pullNumber;
  }

  /** Files at a branch head as path -> content. */
  filesAt(branch: string): Record<string, string> {
    const sha = this.branches.get(branch);
    if (!sha) return {};
    const out: Record<string, string> = {};
    for (const [path, e] of this.trees.get(this.commits.get(sha)!.tree)!) out[path] = this.content(e.sha);
    return out;
  }
}

export class FakeGitHub {
  readonly repos = new Map<string, FakeRepo>();
  readonly requests: { method: string; path: string }[] = [];
  /** Failure switches for tests. */
  denyWrites = false;
  failPullCreate = false;
  rateLimited = false;
  private server: Server;
  url = "";

  constructor(private opts: Required<FakeOptions>) {
    this.server = createServer((req, res) => void this.handle(req, res));
  }

  repo(fullName: string): FakeRepo {
    let r = this.repos.get(fullName);
    if (!r) {
      r = new FakeRepo(fullName);
      this.repos.set(fullName, r);
    }
    return r;
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body === null ? undefined : JSON.stringify(body));
  }

  private async readBody(req: IncomingMessage): Promise<any> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString();
    return text ? JSON.parse(text) : {};
  }

  private page<T>(items: T[], url: URL, res: ServerResponse): T[] {
    const per = Math.min(Number(url.searchParams.get("per_page") ?? this.opts.pageSize), this.opts.pageSize);
    const page = Number(url.searchParams.get("page") ?? 1);
    const slice = items.slice((page - 1) * per, page * per);
    if (page * per < items.length) {
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      next.searchParams.set("per_page", String(per));
      res.setHeader("link", `<${next.toString()}>; rel="next"`);
    }
    return slice;
  }

  private toCommitJson(repo: FakeRepo, c: Commit) {
    return {
      sha: c.sha,
      html_url: `https://github.test/${repo.fullName}/commit/${c.sha}`,
      parents: c.parents.map((sha) => ({ sha })),
      author: { login: c.authorLogin },
      commit: { message: c.message, author: { name: c.authorName, date: c.date }, tree: { sha: c.tree } },
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", this.url);
    const path = decodeURIComponent(url.pathname);
    const method = req.method ?? "GET";
    this.requests.push({ method, path });

    if (req.headers.authorization !== `Bearer ${this.opts.token}`) return this.send(res, 401, { message: "Bad credentials" });
    if (this.rateLimited) {
      return this.send(res, 403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) });
    }
    if (this.denyWrites && method !== "GET") {
      return this.send(res, 403, { message: "Resource not accessible by personal access token" });
    }

    try {
      if (path === "/user") {
        return this.send(res, 200, { login: this.opts.user }, { "github-authentication-token-expiration": "2027-03-01 00:00:00 UTC" });
      }
      if (path === "/user/repos") {
        const list = [...this.repos.values()].map((r) => ({
          full_name: r.fullName,
          default_branch: "main",
          private: true,
          pushed_at: "2026-12-01T00:00:00Z",
          permissions: { push: true },
        }));
        return this.send(res, 200, this.page(list, url, res));
      }

      const m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path);
      if (!m) return this.send(res, 404, { message: "Not Found" });
      const repo = this.repos.get(m[1]);
      if (!repo) return this.send(res, 404, { message: "Not Found" });
      const rest = m[2];

      if (rest === "branches" && method === "GET") {
        const list = [...repo.branches].map(([name, sha]) => ({ name, commit: { sha }, protected: name === "main" }));
        return this.send(res, 200, this.page(list, url, res));
      }
      let g: RegExpExecArray | null;
      if ((g = /^branches\/(.+)$/.exec(rest))) {
        const sha = repo.branches.get(g[1]);
        if (!sha) return this.send(res, 404, { message: "Branch not found" });
        return this.send(res, 200, { name: g[1], commit: { sha }, protected: g[1] === "main" });
      }
      if ((g = /^commits\/(.+)$/.exec(rest))) {
        const ref = g[1];
        const found = repo.commits.get(ref) ?? [...repo.commits.values()].find((c) => ref.length >= 7 && c.sha.startsWith(ref));
        if (!found) return this.send(res, 422, { message: `No commit found for SHA: ${ref}` });
        return this.send(res, 200, this.toCommitJson(repo, found));
      }
      if ((g = /^compare\/(.+)\.\.\.(.+)$/.exec(rest))) return this.compare(repo, g[1], g[2], url, res);

      if ((g = /^git\/trees\/(.+)$/.exec(rest)) && method === "GET") {
        const t = repo.trees.get(g[1]);
        if (!t) return this.send(res, 404, { message: "Not Found" });
        return this.send(res, 200, { sha: g[1], truncated: false, tree: [...t].map(([p, e]) => ({ path: p, ...e })) });
      }
      if (rest === "git/trees" && method === "POST") {
        const b = await this.readBody(req);
        if (b.base_tree && !repo.trees.has(b.base_tree)) return this.send(res, 422, { message: "base tree not found" });
        return this.send(res, 201, { sha: repo.createTree(b.base_tree, b.tree) });
      }
      if (rest === "git/commits" && method === "POST") {
        const b = await this.readBody(req);
        if (!repo.trees.has(b.tree)) return this.send(res, 422, { message: "Tree does not exist" });
        return this.send(res, 201, { sha: repo.createCommit(b.message, b.tree, b.parents) });
      }
      if (rest === "git/refs" && method === "POST") {
        const b = await this.readBody(req);
        const name = String(b.ref).replace(/^refs\/heads\//, "");
        if (repo.branches.has(name)) return this.send(res, 422, { message: "Reference already exists" });
        repo.branches.set(name, b.sha);
        return this.send(res, 201, { ref: b.ref });
      }
      if ((g = /^git\/refs\/heads\/(.+)$/.exec(rest)) && method === "DELETE") {
        repo.branches.delete(g[1]);
        return this.send(res, 204, null);
      }

      if (rest === "pulls" && method === "GET") {
        const head = url.searchParams.get("head")?.split(":")[1];
        const state = url.searchParams.get("state") ?? "open";
        const list = repo.pulls.filter((p) => p.head === head && (state === "all" || p.state === state));
        return this.send(res, 200, list.map((p) => this.pullJson(repo, p)));
      }
      if (rest === "pulls" && method === "POST") {
        const b = await this.readBody(req);
        if (this.failPullCreate) return this.send(res, 422, { message: "Validation Failed", errors: [{ message: "simulated failure" }] });
        if (!repo.branches.has(b.head) || !repo.branches.has(b.base)) return this.send(res, 422, { message: "Validation Failed" });
        const pr: Pull = {
          number: repo.nextPullNumber(), title: b.title, head: b.head, base: b.base, state: "open",
          merged: false, mergedAt: null, closedAt: null, body: b.body,
        };
        repo.pulls.push(pr);
        return this.send(res, 201, this.pullJson(repo, pr));
      }
      if ((g = /^pulls\/(\d+)$/.exec(rest))) {
        const pr = repo.pulls.find((p) => p.number === Number(g![1]));
        return pr ? this.send(res, 200, this.pullJson(repo, pr)) : this.send(res, 404, { message: "Not Found" });
      }
      return this.send(res, 404, { message: "Not Found" });
    } catch (err) {
      return this.send(res, 500, { message: String(err) });
    }
  }

  private pullJson(repo: FakeRepo, p: Pull) {
    return {
      number: p.number, title: p.title, state: p.state, merged: p.merged, merged_at: p.mergedAt, closed_at: p.closedAt,
      html_url: `https://github.test/${repo.fullName}/pull/${p.number}`,
    };
  }

  private compare(repo: FakeRepo, baseRef: string, headRef: string, url: URL, res: ServerResponse) {
    const resolve = (r: string) => repo.branches.get(r) ?? (repo.commits.has(r) ? r : undefined);
    const base = resolve(baseRef);
    const head = resolve(headRef);
    if (!base || !head) return this.send(res, 404, { message: "Not Found" });

    const baseAnc = repo.ancestors(base);
    const headAnc = repo.ancestors(head);
    const status = base === head ? "identical" : headAnc.has(base) ? "ahead" : baseAnc.has(head) ? "behind" : "diverged";
    const ahead = [...headAnc].filter((s) => !baseAnc.has(s)).map((s) => repo.commits.get(s)!).sort((a, b) => a.seq - b.seq);
    const behind = [...baseAnc].filter((s) => !headAnc.has(s));

    const t1 = repo.trees.get(repo.commits.get(base)!.tree)!;
    const t2 = repo.trees.get(repo.commits.get(head)!.tree)!;
    const files: any[] = [];
    for (const path of [...new Set([...t1.keys(), ...t2.keys()])].sort()) {
      const a = t1.get(path);
      const b = t2.get(path);
      if (a?.sha === b?.sha) continue;
      const oldLines = a ? repo.content(a.sha).split("\n") : [];
      const newLines = b ? repo.content(b.sha).split("\n") : [];
      const removedLines = oldLines.filter((l) => !newLines.includes(l));
      const addedLines = newLines.filter((l) => !oldLines.includes(l));
      files.push({
        filename: path,
        status: !a ? "added" : !b ? "removed" : "modified",
        additions: addedLines.length,
        deletions: removedLines.length,
        ...(repo.omitPatchFor.has(path) ? {} : { patch: ["@@", ...removedLines.map((l) => `-${l}`), ...addedLines.map((l) => `+${l}`)].join("\n") }),
      });
    }

    const per = Math.min(Number(url.searchParams.get("per_page") ?? 30), this.opts.pageSize);
    const page = Number(url.searchParams.get("page") ?? 1);
    const slice = <T>(xs: T[]) => xs.slice((page - 1) * per, page * per);
    return this.send(res, 200, {
      status,
      ahead_by: ahead.length,
      behind_by: behind.length,
      total_commits: ahead.length,
      commits: slice(ahead).map((c) => this.toCommitJson(repo, c)),
      files: slice(files),
    });
  }
}

export async function startFakeGitHub(opts: FakeOptions = {}): Promise<FakeGitHub> {
  return new FakeGitHub({ token: opts.token ?? "test-token", user: opts.user ?? "octo", pageSize: opts.pageSize ?? 100 }).start();
}
