import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startFakeGitHub, type FakeGitHub, type FakeRepo } from "../../tests/support/fake-github.js";
import {
  buildPrBody,
  createGitHubClient,
  createRollbackPr,
  DEFAULT_MIGRATION_PATTERNS,
  GitHubError,
  previewRollback,
  RollbackConflict,
  type GitHubClient,
} from "../src/index.js";

const TOKEN = "ghp_test_secret_token";
const REPO = "octo/demo";
const SQL_SAFE = "ALTER TABLE t ADD COLUMN x TEXT;";
const SQL_DROP = "ALTER TABLE t DROP COLUMN x;";

let gh: FakeGitHub;
let repo: FakeRepo;
let client: GitHubClient;
let c1: string, c2: string, c3: string, c4: string;

async function setup(pageSize = 100) {
  gh = await startFakeGitHub({ token: TOKEN, pageSize });
  repo = gh.repo(REPO);
  c1 = repo.commit({ message: "Initial app", files: { "README.md": "hello", "src/app.js": "v1", "db/migrations/001_init.sql": "CREATE TABLE t (id INT);" } });
  c2 = repo.commit({ message: "Add feature", files: { "src/app.js": "v2", "src/feature.js": "feature" }, author: "Priya" });
  c3 = repo.commit({ message: "Add column", files: { "db/migrations/002_add.sql": SQL_SAFE }, author: "Meera" });
  c4 = repo.commit({ message: "Drop column @bob | risky", files: { "db/migrations/003_drop.sql": SQL_DROP, ".github/workflows/ci.yml": "on: push" }, author: "Arjun" });
  client = createGitHubClient({ token: TOKEN, baseUrl: gh.url });
}

const input = (over: Partial<Parameters<typeof previewRollback>[1]> = {}) => ({
  repo: REPO,
  branch: "main",
  target: c1,
  keepMigrations: true,
  migrationPatterns: DEFAULT_MIGRATION_PATTERNS,
  ...over,
});

beforeEach(() => setup());
afterEach(() => gh.stop());

describe("GitHub client", () => {
  it("reads the user and the token expiry", async () => {
    const u = await client.getUser();
    expect(u.login).toBe("octo");
    expect(u.tokenExpiresAt).toBe("2027-03-01T00:00:00.000Z");
  });

  it("reports a rejected token without leaking it", async () => {
    const bad = createGitHubClient({ token: "ghp_wrong_value", baseUrl: gh.url });
    const err = await bad.getUser().catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.code).toBe("bad_token");
    expect(err.message).not.toContain("ghp_wrong_value");
  });

  it("follows pagination for repositories", async () => {
    await gh.stop();
    await setup(2);
    for (const n of ["a", "b", "c", "d"]) gh.repo(`octo/${n}`).commit({ message: "x", files: { f: "1" } });
    const repos = await client.listRepos();
    expect(repos.map((r) => r.fullName).sort()).toEqual(["octo/a", "octo/b", "octo/c", "octo/d", REPO]);
    expect(repos.every((r) => r.canPush)).toBe(true);
  });

  it("reads every page of a comparison", async () => {
    await gh.stop();
    await setup(2); // 3 commits and 5 files across several pages
    const cmp = await client.compare(REPO, c1, c4);
    expect(cmp.status).toBe("ahead");
    expect(cmp.commits).toHaveLength(3);
    expect(cmp.files.map((f) => f.path).sort()).toEqual([
      ".github/workflows/ci.yml",
      "db/migrations/002_add.sql",
      "db/migrations/003_drop.sql",
      "src/app.js",
      "src/feature.js",
    ]);
    expect(cmp.commitsTruncated).toBe(false);
  });

  it("maps rate limiting and missing access to clear errors", async () => {
    gh.rateLimited = true;
    expect((await client.getUser().catch((e) => e)).code).toBe("rate_limited");
    gh.rateLimited = false;
    expect((await client.getBranch("octo/missing", "main").catch((e) => e)).code).toBe("not_found");
  });

  it("rejects repository names that could change the request path", async () => {
    for (const bad of ["../etc/passwd", "owner", "a/b/c", "o/r?x=1", "o/.."]) {
      expect((await client.listBranches(bad).catch((e) => e)).code, bad).toBe("validation");
    }
  });

  it("never sends the token to a different host, even if a response points there", async () => {
    const hostile: typeof fetch = async () =>
      new Response("[]", { status: 200, headers: { link: '<https://evil.example/steal>; rel="next"' } });
    const c = createGitHubClient({ token: TOKEN, baseUrl: "https://api.github.com", fetchImpl: hostile });
    const err = await c.listRepos().catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.message).toMatch(/another host/);
  });
});

describe("previewRollback", () => {
  it("lists the commits undone, newest first, with accurate totals", async () => {
    const p = await previewRollback(client, input());
    expect(p.blocked).toBeNull();
    expect(p.headSha).toBe(c4);
    expect(p.targetSha).toBe(c1);
    expect(p.commits.map((c) => c.sha)).toEqual([c4, c3, c2]);
    expect(p.stats.commits).toBe(3);
    // Migrations are kept, so only app.js, feature.js and the workflow change.
    expect(p.stats.files).toBe(3);
    expect(p.files.find((f) => f.path === "src/feature.js")?.effect).toBe("delete");
    expect(p.files.find((f) => f.path === "src/app.js")?.effect).toBe("revert");
    expect(p.files.find((f) => f.path === "db/migrations/002_add.sql")?.effect).toBe("kept");
  });

  it("accepts a short commit id", async () => {
    const p = await previewRollback(client, input({ target: c1.slice(0, 8) }));
    expect(p.targetSha).toBe(c1);
  });

  it("warns about destructive SQL and workflow changes, and notes kept migrations", async () => {
    const p = await previewRollback(client, input());
    const kinds = p.warnings.map((w) => w.kind);
    expect(kinds).toContain("destructive_sql");
    expect(kinds).toContain("workflow_file");
    expect(kinds).toContain("migration_kept");
    expect(kinds).not.toContain("migration_deleted");
    const drop = p.warnings.find((w) => w.kind === "destructive_sql")!;
    expect(drop.message).toMatch(/003_drop\.sql.*drops a column.*will not come back/);
    // The safe ADD COLUMN migration raises nothing.
    expect(p.warnings.filter((w) => w.kind === "destructive_sql")).toHaveLength(1);
  });

  it("warns that migrations would be deleted when they are not kept", async () => {
    const p = await previewRollback(client, input({ keepMigrations: false }));
    const del = p.warnings.find((w) => w.kind === "migration_deleted")!;
    expect(del.severity).toBe("warn");
    expect(del.paths).toEqual(["db/migrations/002_add.sql", "db/migrations/003_drop.sql"]);
    expect(p.stats.files).toBe(5);
  });

  it("describes line counts from the rollback's point of view", async () => {
    const p = await previewRollback(client, input({ keepMigrations: false }));
    const app = p.files.find((f) => f.path === "src/app.js")!;
    // v1 -> v2 changed one line, so the rollback restores one line and removes one line.
    expect(app.additions).toBe(1);
    expect(app.deletions).toBe(1);
    const feature = p.files.find((f) => f.path === "src/feature.js")!;
    expect(feature.effect).toBe("delete");
    expect(p.stats.linesRemoved).toBeGreaterThanOrEqual(feature.additions);
    expect(p.stats.linesRestored).toBeGreaterThanOrEqual(app.deletions);
  });

  it("says when a SQL file was too large to scan", async () => {
    repo.omitPatchFor.add("db/migrations/003_drop.sql");
    const p = await previewRollback(client, input());
    expect(p.warnings.some((w) => w.kind === "unscanned" && w.paths?.includes("db/migrations/003_drop.sql"))).toBe(true);
    expect(p.warnings.some((w) => w.kind === "destructive_sql")).toBe(false);
  });

  it("blocks when the branch is already at that commit", async () => {
    expect((await previewRollback(client, input({ target: c4 }))).blocked).toMatch(/already at this commit/);
  });

  it("blocks an unknown commit", async () => {
    expect((await previewRollback(client, input({ target: "deadbeef" }))).blocked).toMatch(/not found/);
  });

  it("blocks a commit that is not in the branch's history", async () => {
    repo.branches.set("side", c1);
    const side = repo.commit({ message: "diverging", files: { "y.txt": "y" }, branch: "side" });
    const p = await previewRollback(client, input({ target: side }));
    expect(p.blocked).toMatch(/not part of main's history/);
  });

  it("blocks when the target is ahead of the chosen branch", async () => {
    repo.branches.set("old", c1);
    const p = await previewRollback(client, input({ branch: "old", target: c3 }));
    expect(p.blocked).toMatch(/not part of old's history/);
  });
});

describe("createRollbackPr", () => {
  const create = async (over: Partial<Parameters<typeof createRollbackPr>[1]> = {}, previewOver = {}) => {
    const preview = await previewRollback(client, input(previewOver));
    return createRollbackPr(client, {
      repo: REPO,
      branch: "main",
      targetSha: c1,
      expectedHeadSha: preview.headSha,
      keepMigrations: preview.keepMigrations,
      migrationPatterns: DEFAULT_MIGRATION_PATTERNS,
      title: "Roll back main",
      actor: "operator",
      preview,
      ...over,
    });
  };

  it("opens a PR whose branch restores the target's files and has the head as its parent", async () => {
    const pr = await create({ keepMigrations: false }, { keepMigrations: false });
    expect(pr.branchName).toBe(`rollback/main-to-${c1.slice(0, 7)}`);
    expect(repo.commits.get(pr.commitSha)!.parents).toEqual([c4]);
    expect(repo.filesAt(pr.branchName)).toEqual({
      "README.md": "hello",
      "src/app.js": "v1",
      "db/migrations/001_init.sql": "CREATE TABLE t (id INT);",
    });
    expect(repo.pulls[0]).toMatchObject({ head: pr.branchName, base: "main", state: "open", title: "Roll back main" });
    expect(repo.branches.get("main")).toBe(c4); // main itself is untouched
  });

  it("keeps migration files as they are on the branch when asked", async () => {
    const pr = await create();
    const files = repo.filesAt(pr.branchName);
    expect(files["src/app.js"]).toBe("v1");
    expect(files["src/feature.js"]).toBeUndefined();
    expect(files["db/migrations/002_add.sql"]).toBe(SQL_SAFE);
    expect(files["db/migrations/003_drop.sql"]).toBe(SQL_DROP);
  });

  it("leaves main identical to the PR branch once merged, and the client sees it as merged", async () => {
    const pr = await create({ keepMigrations: false }, { keepMigrations: false });
    repo.mergePull(pr.prNumber);
    expect(repo.filesAt("main")).toEqual(repo.filesAt(pr.branchName));
    expect((await client.getPull(REPO, pr.prNumber)).merged).toBe(true);
  });

  it("refuses a second PR for the same rollback and links the existing one", async () => {
    await create();
    const err = await create().catch((e) => e);
    expect(err).toBeInstanceOf(RollbackConflict);
    expect(err.kind).toBe("duplicate");
    expect(err.prUrl).toContain("/pull/1");
    expect(repo.pulls).toHaveLength(1);
  });

  it("uses a new branch name when an old one is left over from a closed PR", async () => {
    const first = await create();
    repo.closePull(first.prNumber);
    const second = await create();
    expect(second.branchName).toBe(`${first.branchName}-2`);
  });

  it("refuses when the branch moved after the preview, creating nothing", async () => {
    const preview = await previewRollback(client, input());
    repo.commit({ message: "someone pushed", files: { "z.txt": "z" } });
    const err = await createRollbackPr(client, {
      repo: REPO, branch: "main", targetSha: c1, expectedHeadSha: preview.headSha, keepMigrations: true,
      migrationPatterns: DEFAULT_MIGRATION_PATTERNS, title: "t", actor: "a", preview,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(RollbackConflict);
    expect(err.kind).toBe("branch_moved");
    expect([...repo.branches.keys()]).toEqual(["main"]);
    expect(repo.pulls).toHaveLength(0);
  });

  it("reports nothing to change when only kept migration files differ", async () => {
    const r2 = gh.repo("octo/small");
    const a = r2.commit({ message: "a", files: { "app.js": "1" } });
    r2.commit({ message: "b", files: { "db/migrations/001.sql": SQL_SAFE } });
    const preview = await previewRollback(client, { ...input(), repo: "octo/small", target: a });
    const err = await createRollbackPr(client, {
      repo: "octo/small", branch: "main", targetSha: a, expectedHeadSha: preview.headSha, keepMigrations: true,
      migrationPatterns: DEFAULT_MIGRATION_PATTERNS, title: "t", actor: "a", preview,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(RollbackConflict);
    expect(err.kind).toBe("nothing_to_change");
    expect(r2.pulls).toHaveLength(0);
  });

  it("deletes the branch it made when the PR cannot be opened", async () => {
    gh.failPullCreate = true;
    const err = await create().catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect([...repo.branches.keys()]).toEqual(["main"]);
  });

  it("explains a missing permission and creates nothing", async () => {
    const preview = await previewRollback(client, input());
    gh.denyWrites = true;
    const err = await createRollbackPr(client, {
      repo: REPO, branch: "main", targetSha: c1, expectedHeadSha: preview.headSha, keepMigrations: false,
      migrationPatterns: DEFAULT_MIGRATION_PATTERNS, title: "t", actor: "a", preview,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.code).toBe("forbidden");
    expect(err.message).toMatch(/permissions/);
    expect([...repo.branches.keys()]).toEqual(["main"]);
  });
});

describe("buildPrBody", () => {
  it("lists the commits and neutralises @mentions and table breakers", async () => {
    const preview = await previewRollback(client, input());
    const body = buildPrBody(preview, "operator");
    expect(body).toContain(`Roll back \`main\` to \`${c1.slice(0, 7)}\``);
    expect(body).toContain(c4.slice(0, 7));
    expect(body).toContain("Add feature");
    expect(body).not.toContain("@bob");
    expect(body).toContain("@\u200bbob");
    expect(body).toContain("\\|");
    expect(body).toMatch(/### Warnings/);
  });

  it("stays under GitHub's size limit for very long histories", async () => {
    const preview = await previewRollback(client, input());
    const big = {
      ...preview,
      commits: Array.from({ length: 3000 }, (_, i) => ({ ...preview.commits[0], sha: String(i).padStart(40, "0"), message: "m".repeat(100) })),
    };
    const body = buildPrBody(big, "operator");
    expect(body.length).toBeLessThan(65_536);
    expect(body).toMatch(/more commit\(s\) not listed/);
  });
});
