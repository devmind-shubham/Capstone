import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/lib/auth.js";

// Authentication and access control. GitHub-specific routes are covered in github-api.test.ts.
const config = loadConfig(process.env);
const app = createApp(config);
const cookieFor = (username: string, role: "viewer" | "operator") => `session=${signSession({ username, role }, config.SESSION_SECRET)}`;
const OPERATOR = cookieFor("operator", "operator");
const VIEWER = cookieFor("viewer", "viewer");

describe("API access control", () => {
  it("rejects anonymous requests to every protected route", async () => {
    for (const path of ["/api/audit", "/api/github/connection", "/api/github/repos", "/api/pr-rollbacks"]) {
      await request(app).get(path).expect(401);
    }
    await request(app).post("/api/pr-rollbacks").send({}).expect(401);
    await request(app).put("/api/github/connection").send({}).expect(401);
  });

  it("lets a viewer read the audit log and rollbacks but change nothing", async () => {
    await request(app).get("/api/audit").set("Cookie", VIEWER).expect(200);
    await request(app).get("/api/pr-rollbacks").set("Cookie", VIEWER).expect(200);
    await request(app).post("/api/pr-rollbacks").set("Cookie", VIEWER).send({}).expect(403);
    await request(app).post("/api/pr-rollbacks/preview").set("Cookie", VIEWER).send({}).expect(403);
    await request(app).put("/api/github/connection").set("Cookie", VIEWER).send({}).expect(403);
    await request(app).delete("/api/github/connection").set("Cookie", VIEWER).expect(403);
  });

  it("rejects a forged token signed with another secret", async () => {
    const forged = signSession({ username: "operator", role: "operator" }, "x".repeat(40));
    await request(app).get("/api/audit").set("Cookie", `session=${forged}`).expect(401);
  });

  it("refuses a login with a wrong password", async () => {
    await request(app).post("/api/auth/login").send({ username: "viewer", password: "definitely-wrong" }).expect(401);
  });

  it("answers unknown routes with 404 and no internals", async () => {
    const res = await request(app).get("/api/nope").set("Cookie", OPERATOR).expect(404);
    expect(JSON.stringify(res.body)).not.toMatch(/stack|at /);
  });
});

describe("API input validation", () => {
  it.each(["--output=x", "ABCDEF1", "abc", "g".repeat(10), "a".repeat(41)])("rejects malformed commit id %s", async (commit) => {
    const body = { repo: "o/r", branch: "main", commit, keepMigrations: true, title: "t", expectedHeadSha: "b".repeat(40) };
    await request(app).post("/api/pr-rollbacks/preview").set("Cookie", OPERATOR).send(body).expect(400);
    await request(app).post("/api/pr-rollbacks").set("Cookie", OPERATOR).send(body).expect(400);
  });

  it.each(["../x", "a/b/c", "no-slash", "o/r;rm"])("rejects malformed repository %s", async (repo) => {
    const body = { repo, branch: "main", commit: "abc1234", keepMigrations: true };
    await request(app).post("/api/pr-rollbacks/preview").set("Cookie", OPERATOR).send(body).expect(400);
  });

  it("rejects a non-numeric rollback id", async () => {
    await request(app).get("/api/pr-rollbacks/abc").set("Cookie", VIEWER).expect(400);
  });

  it("returns 404 for a rollback that does not exist", async () => {
    await request(app).get("/api/pr-rollbacks/999999999").set("Cookie", VIEWER).expect(404);
  });
});
