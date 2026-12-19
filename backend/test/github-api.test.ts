import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/lib/auth.js";
import { decryptToken } from "../src/lib/token-crypto.js";
import { createGitSource } from "../src/lib/git.js";
import { prisma } from "../src/lib/prisma.js";
import { startFakeGitHub, type FakeGitHub, type FakeRepo } from "../../tests/support/fake-github.js";

// End-to-end through the HTTP routes and the real database, with a fake GitHub server.
const TOKEN = "ghp_test_secret_token_0123456789";
const TEST_USER = "gh-test-operator";
let REPO = "octo/demo";
let n = 0;

let gh: FakeGitHub;
let repo: FakeRepo;
let app: ReturnType<typeof createApp>;
let config: ReturnType<typeof loadConfig>;
let c1: string, c2: string, c3: string;

const cookieFor = (username: string, role: "viewer" | "operator") =>
  `session=${signSession({ username, role }, config.SESSION_SECRET)}`;
let OP: string;
let VIEW: string;

async function connect() {
  return request(app).put("/api/github/connection").set("Cookie", OP).send({ token: TOKEN });
}
const body = (over = {}) => ({ repo: REPO, branch: "main", commit: c1.slice(0, 7), keepMigrations: true, ...over });

beforeAll(async () => {
  gh = await startFakeGitHub({ token: TOKEN, pageSize: 100 });
  config = loadConfig({ ...process.env, GITHUB_API_URL: gh.url, PR_SYNC_INTERVAL_MS: "1" } as NodeJS.ProcessEnv);
  app = createApp(config, {
    check: {} as never,
    deployments: {} as never,
    liveStatus: async () => ({ healthy: true, commit: null }),
  });
  // A dedicated user and "octo/*" repos keep these tests away from real data in the same database.
  await prisma.user.upsert({ where: { username: TEST_USER }, create: { username: TEST_USER, passwordHash: "x", role: "operator" }, update: {} });
  OP = cookieFor(TEST_USER, "operator");
  VIEW = cookieFor("viewer", "viewer");
  void createGitSource;
});
afterAll(async () => {
  await gh.stop();
  await prisma.prRollback.deleteMany({ where: { actor: TEST_USER } });
  await prisma.githubConnection.deleteMany({ where: { user: { username: TEST_USER } } });
  await prisma.repoSetting.deleteMany({ where: { repo: { startsWith: "octo/" } } });
  await prisma.user.deleteMany({ where: { username: TEST_USER } });
});

beforeEach(async () => {
  await prisma.prRollback.deleteMany({ where: { actor: TEST_USER } });
  await prisma.githubConnection.deleteMany({ where: { user: { username: TEST_USER } } });
  await prisma.repoSetting.deleteMany({ where: { repo: { startsWith: "octo/" } } });
  await prisma.auditLog.deleteMany({ where: { actor: TEST_USER } });
  REPO = `octo/demo${++n}`; // a fresh repository per test
  repo = gh.repo(REPO);
  c1 = repo.commit({ message: "Initial", files: { "a.txt": "1", "db/migrations/001.sql": "CREATE TABLE t (id INT);" } });
  c2 = repo.commit({ message: "Feature", files: { "a.txt": "2" } });
  c3 = repo.commit({ message: "Drop", files: { "db/migrations/002.sql": "ALTER TABLE t DROP COLUMN x;" } });
});

describe("GitHub connection", () => {
  it("requires login and the operator role", async () => {
    expect((await request(app).get("/api/github/connection")).status).toBe(401);
    expect((await request(app).put("/api/github/connection").set("Cookie", VIEW).send({ token: TOKEN })).status).toBe(403);
    expect((await request(app).get("/api/github/repos").set("Cookie", VIEW)).status).toBe(403);
  });

  it("verifies the token, stores it encrypted, and never returns it", async () => {
    const res = await connect();
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    const row = await prisma.githubConnection.findFirstOrThrow({ where: { user: { username: TEST_USER } } });
    expect(row.tokenEncrypted).not.toContain(TOKEN);
    expect(decryptToken(row.tokenEncrypted, config.TOKEN_ENCRYPTION_KEY)).toBe(TOKEN);
    const status = await request(app).get("/api/github/connection").set("Cookie", OP);
    expect(status.body).toMatchObject({ connected: true, login: "octo" });
    expect(JSON.stringify(status.body)).not.toContain("token_encrypted");
  });

  it("refuses a token GitHub rejects, and stores nothing", async () => {
    const res = await request(app).put("/api/github/connection").set("Cookie", OP).send({ token: "ghp_wrong_wrong_wrong_wrong" });
    expect(res.status).toBe(422);
    expect(await prisma.githubConnection.count({ where: { user: { username: TEST_USER } } })).toBe(0);
  });

  it("rejects values that are not tokens, such as pasted placeholder text", async () => {
    const res = await request(app).put("/api/github/connection").set("Cookie", OP).send({ token: "<fine-grained token limited to the demo repo>" });
    expect(res.status).toBe(400);
  });

  it("disconnects", async () => {
    await connect();
    await request(app).delete("/api/github/connection").set("Cookie", OP);
    expect((await request(app).get("/api/github/connection").set("Cookie", OP)).body.connected).toBe(false);
  });

  it("asks to connect first when there is no connection", async () => {
    const res = await request(app).get("/api/github/repos").set("Cookie", OP);
    expect(res.status).toBe(409);
    expect(res.body.github).toBe("not_connected");
  });

  it("lists repos and branches, and rejects bad repo names", async () => {
    await connect();
    const repos = await request(app).get("/api/github/repos").set("Cookie", OP);
    expect(repos.body.map((r: { fullName: string }) => r.fullName)).toContain(REPO);
    const branches = await request(app).get(`/api/github/repos/${REPO}/branches`).set("Cookie", OP);
    expect(branches.body[0].name).toBe("main");
    expect((await request(app).get("/api/github/repos/octo/..%2Fx/branches").set("Cookie", OP)).status).toBe(400);
  });

  it("saves per-repo migration patterns", async () => {
    await connect();
    const put = await request(app).put(`/api/github/repos/${REPO}/settings`).set("Cookie", OP).send({ migrationPatterns: ["sql/**"] });
    expect(put.body.migrationPatterns).toEqual(["sql/**"]);
    const get = await request(app).get(`/api/github/repos/${REPO}/settings`).set("Cookie", OP);
    expect(get.body.migrationPatterns).toEqual(["sql/**"]);
  });
});

describe("Rollback preview and PR", () => {
  it("previews without changing anything", async () => {
    await connect();
    const before = repo.filesAt("main");
    const res = await request(app).post("/api/pr-rollbacks/preview").set("Cookie", OP).send(body());
    expect(res.status).toBe(200);
    expect(res.body.stats.commits).toBe(2);
    expect(res.body.headSha).toBe(c3);
    expect(res.body.warnings.some((w: { kind: string }) => w.kind === "destructive_sql")).toBe(true);
    expect(repo.filesAt("main")).toEqual(before);
  });

  it("validates input", async () => {
    await connect();
    const res = await request(app).post("/api/pr-rollbacks/preview").set("Cookie", OP).send(body({ commit: "NOT-HEX" }));
    expect(res.status).toBe(400);
    expect((await request(app).post("/api/pr-rollbacks/preview").set("Cookie", VIEW).send(body())).status).toBe(403);
  });

  it("creates a PR, records the undone commits, and audits it", async () => {
    await connect();
    const res = await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "Roll back", expectedHeadSha: c3 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: "created", prState: "open", commitCount: 2, repo: REPO });
    expect(res.body.prNumber).toBeGreaterThan(0);
    expect(res.body.commits.map((c: { sha: string }) => c.sha)).toEqual([c3, c2]);
    expect(repo.filesAt("main")["a.txt"]).toBe("2"); // main untouched: only a PR exists
    const audit = await prisma.auditLog.findFirst({ where: { action: "rollback.pr_created" }, orderBy: { id: "desc" } });
    expect(audit).toMatchObject({ result: "ok", repo: REPO });
  });

  it("refuses when the branch moved since the preview", async () => {
    await connect();
    repo.commit({ message: "Surprise", files: { "b.txt": "x" } });
    const res = await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "t", expectedHeadSha: c3 });
    expect(res.status).toBe(409);
    expect(await prisma.prRollback.count({ where: { actor: TEST_USER } })).toBe(0);
  });

  it("refuses a duplicate and keeps a failed row for the audit trail", async () => {
    await connect();
    const first = await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "t", expectedHeadSha: c3 });
    expect(first.status).toBe(201);
    const second = await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "t", expectedHeadSha: c3 });
    expect(second.status).toBe(409);
    expect(second.body.conflict).toBe("duplicate");
    expect((await prisma.prRollback.findMany({ where: { status: "failed", actor: TEST_USER } })).length).toBe(1);
    const list = await request(app).get(`/api/pr-rollbacks?repo=${REPO}`).set("Cookie", VIEW);
    expect(list.body).toHaveLength(1); // the failed attempt is not listed
  });

  it("shows the PR as merged after it is merged on GitHub", async () => {
    await connect();
    const created = await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "t", expectedHeadSha: c3 });
    repo.mergePull(created.body.prNumber);
    const list = await request(app).get(`/api/pr-rollbacks?repo=${REPO}`).set("Cookie", VIEW);
    expect(list.status).toBe(200);
    expect(list.body[0]).toMatchObject({ prState: "merged" });
    expect(list.body[0].prMergedAt).not.toBeNull();
  });

  it("shows closed PRs and keeps the undone-commit snapshot", async () => {
    await connect();
    const created = await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "t", expectedHeadSha: c3 });
    repo.closePull(created.body.prNumber);
    const list = await request(app).get(`/api/pr-rollbacks?repo=${REPO}`).set("Cookie", VIEW);
    expect(list.body[0].prState).toBe("closed");
    expect(list.body[0].commits).toHaveLength(2);
  });

  it("records a sync problem instead of failing the dashboard when the token is gone", async () => {
    await connect();
    await request(app).post("/api/pr-rollbacks").set("Cookie", OP).send({ ...body(), title: "t", expectedHeadSha: c3 });
    await request(app).delete("/api/github/connection").set("Cookie", OP);
    const list = await request(app).get(`/api/pr-rollbacks?repo=${REPO}`).set("Cookie", VIEW);
    expect(list.status).toBe(200);
    expect(list.body[0].prState).toBe("open");
    expect(list.body[0].syncError).toMatch(/Connect your GitHub/);
  });
});
