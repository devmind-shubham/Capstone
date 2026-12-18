import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signSession } from "../src/lib/auth.js";
import { createGitSource } from "../src/lib/git.js";
import { prisma } from "../src/lib/prisma.js";
import { HttpError } from "../src/services/rollback-check.js";
import type { DeploymentService, StartRequest } from "../src/services/deployment-service.js";

// Route-level tests for authentication, roles, and input validation.
// They use the control database but never start a real deployment.
const config = loadConfig({
  ...process.env,
  CONTROL_DATABASE_URL: process.env.CONTROL_DATABASE_URL,
  SESSION_SECRET: process.env.SESSION_SECRET,
} as NodeJS.ProcessEnv);

const started: StartRequest[] = [];
const deployments: DeploymentService = {
  start: async (req) => {
    started.push(req);
    if (req.environment === "blocked") throw new HttpError(422, "rollback blocked by safety checks", { report: { decision: "block" } });
    return { id: 1, environment: req.environment, commitSha: req.commit, status: "in_progress" } as never;
  },
  idle: async () => {},
  recoverInterrupted: async () => 0,
};

const app = createApp(config, {
  check: {
    findEnvironment: (name) => prisma.environment.findUnique({ where: { name } }),
    git: createGitSource(config.REPO_DIR),
    databaseUrl: () => undefined,
    appDir: config.APP_DIR,
    imageExists: async () => true,
    deployedCommits: async () => [],
    attemptedCommits: async () => [],
  },
  deployments,
  liveStatus: async () => ({ healthy: true, commit: null }),
});

const cookieFor = (username: string, role: "viewer" | "operator") =>
  `session=${signSession({ username, role }, config.SESSION_SECRET)}`;
const OPERATOR = cookieFor("operator", "operator");
const VIEWER = cookieFor("viewer", "viewer");
const COMMIT = "abc1234";

describe("API access control", () => {
  it("rejects anonymous requests to every protected route", async () => {
    await request(app).get("/api/environments").expect(401);
    await request(app).get("/api/audit").expect(401);
    await request(app).get("/api/deployments/1").expect(401);
    await request(app).post("/api/deployments").send({ environment: "staging", commit: COMMIT }).expect(401);
    await request(app).post("/api/rollbacks").send({ environment: "staging", commit: COMMIT }).expect(401);
  });

  it("lets a viewer read but not change anything", async () => {
    await request(app).get("/api/environments").set("Cookie", VIEWER).expect(200);
    await request(app).get("/api/audit").set("Cookie", VIEWER).expect(200);
    for (const path of ["/api/rollbacks/check", "/api/rollbacks", "/api/deployments"]) {
      await request(app).post(path).set("Cookie", VIEWER).send({ environment: "staging", commit: COMMIT }).expect(403);
    }
    expect(started).toEqual([]);
  });

  it("rejects a forged token signed with another secret", async () => {
    const forged = signSession({ username: "operator", role: "operator" }, "x".repeat(40));
    await request(app).get("/api/environments").set("Cookie", `session=${forged}`).expect(401);
  });

  it("refuses a login with a wrong password", async () => {
    await request(app).post("/api/auth/login").send({ username: "viewer", password: "definitely-wrong" }).expect(401);
  });
});

describe("API input validation", () => {
  it.each(["--output=x", "ABCDEF1", "abc", "g".repeat(10), "a".repeat(41)])("rejects malformed commit id %s", async (commit) => {
    for (const path of ["/api/rollbacks/check", "/api/rollbacks", "/api/deployments"]) {
      await request(app).post(path).set("Cookie", OPERATOR).send({ environment: "staging", commit }).expect(400);
    }
    expect(started).toEqual([]);
  });

  it("rejects a missing environment", async () => {
    await request(app).post("/api/rollbacks").set("Cookie", OPERATOR).send({ commit: COMMIT }).expect(400);
  });

  it("rejects a non-numeric deployment id", async () => {
    await request(app).get("/api/deployments/abc").set("Cookie", VIEWER).expect(400);
  });

  it("returns 404 for a deployment that does not exist", async () => {
    await request(app).get("/api/deployments/999999999").set("Cookie", VIEWER).expect(404);
  });
});

describe("API deployment and rollback endpoints", () => {
  it("passes the acting user and options to the service and answers 202", async () => {
    const res = await request(app)
      .post("/api/rollbacks")
      .set("Cookie", OPERATOR)
      .send({ environment: "staging", commit: COMMIT, confirm: "staging", acknowledgeWarnings: true })
      .expect(202);
    expect(res.body.status).toBe("in_progress");
    expect(started.at(-1)).toMatchObject({ kind: "rollback", actor: "operator", acknowledgeWarnings: true, confirm: "staging" });
  });

  it("starts a deployment as kind deploy", async () => {
    await request(app).post("/api/deployments").set("Cookie", OPERATOR).send({ environment: "staging", commit: COMMIT }).expect(202);
    expect(started.at(-1)).toMatchObject({ kind: "deploy", actor: "operator" });
  });

  it("returns the service's status code and report when a rollback is blocked", async () => {
    const res = await request(app).post("/api/rollbacks").set("Cookie", OPERATOR).send({ environment: "blocked", commit: COMMIT }).expect(422);
    expect(res.body.error).toMatch(/blocked/);
    expect(res.body.report.decision).toBe("block");
  });

  it("does not leak internal errors", async () => {
    const boom = createApp(config, {
      check: {
        findEnvironment: async () => {
          throw new Error("password=secret at /home/x/db.ts");
        },
        git: createGitSource(config.REPO_DIR),
        databaseUrl: () => undefined,
        appDir: config.APP_DIR,
        imageExists: async () => true,
        deployedCommits: async () => [],
        attemptedCommits: async () => [],
    attemptedCommits: async () => [],
      },
      deployments,
      liveStatus: async () => ({ healthy: true, commit: null }),
    });
    const res = await request(boom).post("/api/rollbacks/check").set("Cookie", OPERATOR).send({ environment: "staging", commit: COMMIT }).expect(500);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|home/);
  });
});
