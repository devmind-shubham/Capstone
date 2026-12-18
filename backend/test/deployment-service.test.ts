import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DeployPorts } from "@capston/rollback-core";
import { createScratchDb, sampleMigrations, type ScratchDb } from "../../tests/support/scratch-db.js";
import { createTempRepo, type TempRepo } from "../../tests/support/temp-repo.js";
import { createGitSource, type GitSource } from "../src/lib/git.js";
import { prisma } from "../src/lib/prisma.js";
import { createDeploymentService } from "../src/services/deployment-service.js";
import type { CheckDeps } from "../src/services/rollback-check.js";

// Runs the deployment service with real databases and git but fake Docker.
// Skipped when CONTROL_DATABASE_URL (a role that can create databases) is not set.
const ADMIN = process.env.CONTROL_DATABASE_URL;
const MIGRATIONS = resolve(__dirname, "../../app/prisma/migrations");
const ACTOR = `test-${randomBytes(3).toString("hex")}`;

describe.skipIf(!ADMIN)("deployment service", () => {
  let repo: TempRepo;
  let allApplied: ScratchDb;
  let twoApplied: ScratchDb;
  let emptyDb: ScratchDb; // never migrated: where a first deploy starts
  const created: string[] = [];
  const tmpDirs: string[] = [];

  beforeAll(async () => {
    repo = await createTempRepo(MIGRATIONS);
    const all = sampleMigrations(MIGRATIONS);
    allApplied = await createScratchDb(ADMIN!, MIGRATIONS, all);
    twoApplied = await createScratchDb(ADMIN!, MIGRATIONS, all.slice(0, 2));
    emptyDb = await createScratchDb(ADMIN!, MIGRATIONS, []);
  });

  afterAll(async () => {
    for (const name of created) {
      await prisma.deployment.deleteMany({ where: { environment: name } });
      await prisma.environment.deleteMany({ where: { name } });
    }
    await prisma.auditLog.deleteMany({ where: { actor: { in: [ACTOR, "system"] }, environment: { in: created } } });
    tmpDirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
    await Promise.all([allApplied?.drop(), twoApplied?.drop(), emptyDb?.drop(), repo?.cleanup()]);
  });

  async function makeEnv(opts: { current?: string | null; protected?: boolean; db?: ScratchDb } = {}) {
    const name = `t-${randomBytes(4).toString("hex")}`;
    created.push(name);
    const env = await prisma.environment.create({
      data: {
        name,
        description: "test",
        healthUrl: "http://127.0.0.1:1/health",
        databaseEnvVar: "DB",
        currentCommit: opts.current ?? null,
        protected: opts.protected ?? false,
      },
    });
    return { env, db: opts.db ?? emptyDb };
  }

  async function seedHistory(environment: string, commits: string[]) {
    for (const commit of commits) {
      await prisma.deployment.create({
        data: { environment, commitSha: commit, status: "succeeded", actor: ACTOR, startedAt: new Date(Date.now() - 60_000) },
      });
    }
  }

  const fakePorts = (opts: { unhealthy?: string[]; delayMs?: number } = {}) => {
    const started: string[] = [];
    const ports: DeployPorts = {
      imageExists: async () => true,
      buildImage: async () => {},
      start: async (_env, sha) => {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        started.push(sha);
      },
      waitHealthy: async (_env, sha) =>
        opts.unhealthy?.includes(sha) ? { healthy: false, reason: "503" } : { healthy: true, reason: "ok" },
    };
    return { ports, started };
  };

  function build(db: ScratchDb, ports: DeployPorts, git?: GitSource) {
    const realGit = git ?? createGitSource(repo.dir);
    const checkDeps: CheckDeps = {
      findEnvironment: (name) => prisma.environment.findUnique({ where: { name } }),
      git: realGit,
      databaseUrl: () => db.url,
      appDir: "app",
      imageExists: async () => true,
      deployedCommits: async (environment) => {
        const rows = await prisma.deployment.findMany({
          where: { environment, status: "succeeded" },
          orderBy: { startedAt: "desc" },
          select: { commitSha: true },
        });
        return [...new Set(rows.map((r) => r.commitSha))];
      },
      attemptedCommits: async (environment) => {
        const rows = await prisma.deployment.findMany({ where: { environment }, orderBy: { startedAt: "desc" }, select: { commitSha: true } });
        return [...new Set(rows.map((r) => r.commitSha))];
      },
    };
    return createDeploymentService({ checkDeps, git: realGit, ports });
  }

  const reload = (id: number) => prisma.deployment.findUniqueOrThrow({ where: { id } });
  const currentOf = async (name: string) => (await prisma.environment.findUniqueOrThrow({ where: { name } })).currentCommit;

  it("deploys a commit and records the result", async () => {
    const { env, db } = await makeEnv();
    const { ports, started } = fakePorts();
    const service = build(db, ports);

    const d = await service.start({ kind: "deploy", environment: env.name, commit: repo.v1.slice(0, 9), actor: ACTOR });
    expect(d.status).toBe("in_progress");
    expect(d.commitSha).toBe(repo.v1);
    await service.idle();

    expect((await reload(d.id)).status).toBe("succeeded");
    expect(await currentOf(env.name)).toBe(repo.v1);
    expect(started).toEqual([repo.v1]);
    const audit = await prisma.auditLog.findMany({ where: { actor: ACTOR, environment: env.name } });
    expect(audit.map((a) => a.action).sort()).toEqual(["deploy.finish", "deploy.start"]);
  });

  it("reverts an unhealthy deploy and keeps the recorded version", async () => {
    const { env, db } = await makeEnv({ current: repo.v1 });
    const { ports, started } = fakePorts({ unhealthy: [repo.v2] });
    const service = build(db, ports);

    const d = await service.start({ kind: "deploy", environment: env.name, commit: repo.v2, actor: ACTOR });
    await service.idle();

    const after = await reload(d.id);
    expect(after.status).toBe("reverted");
    expect(after.finishedAt).not.toBeNull();
    expect(started).toEqual([repo.v2, repo.v1]);
    expect(await currentOf(env.name)).toBe(repo.v1);
  });

  it("requires the environment name to confirm a change to a protected environment", async () => {
    const { env, db } = await makeEnv({ protected: true });
    const service = build(db, fakePorts().ports);

    await expect(service.start({ kind: "deploy", environment: env.name, commit: repo.v1, actor: ACTOR })).rejects.toMatchObject({ status: 400 });
    await expect(
      service.start({ kind: "deploy", environment: env.name, commit: repo.v1, actor: ACTOR, confirm: "wrong" }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await prisma.deployment.count({ where: { environment: env.name } })).toBe(0);

    await service.start({ kind: "deploy", environment: env.name, commit: repo.v1, actor: ACTOR, confirm: env.name });
    await service.idle();
    expect(await currentOf(env.name)).toBe(repo.v1);
  });

  it("rejects an unknown commit and an unknown environment", async () => {
    const { env, db } = await makeEnv();
    const service = build(db, fakePorts().ports);
    await expect(service.start({ kind: "deploy", environment: env.name, commit: "deadbeef", actor: ACTOR })).rejects.toMatchObject({ status: 422 });
    await expect(service.start({ kind: "deploy", environment: "nope", commit: repo.v1, actor: ACTOR })).rejects.toMatchObject({ status: 404 });
  });

  it("rolls back over a safe migration", async () => {
    const { env, db } = await makeEnv({ current: repo.v2, db: twoApplied });
    await seedHistory(env.name, [repo.v1, repo.v2]);
    const { ports, started } = fakePorts();
    const service = build(db, ports);

    const d = await service.start({ kind: "rollback", environment: env.name, commit: repo.v1, actor: ACTOR });
    await service.idle();

    const after = await reload(d.id);
    expect(after.status).toBe("succeeded");
    expect(after.kind).toBe("rollback");
    expect(after.previousCommit).toBe(repo.v2);
    expect(started).toEqual([repo.v1]);
    expect(await currentOf(env.name)).toBe(repo.v1);
  });

  it("blocks a rollback across a destructive migration and creates no deployment", async () => {
    const { env, db } = await makeEnv({ current: repo.v3, db: allApplied });
    await seedHistory(env.name, [repo.v2, repo.v3]);
    const { ports, started } = fakePorts();
    const service = build(db, ports);
    const before = await prisma.deployment.count({ where: { environment: env.name } });

    const err = await service.start({ kind: "rollback", environment: env.name, commit: repo.v2, actor: ACTOR }).catch((e) => e);
    expect(err.status).toBe(422);
    expect(JSON.stringify(err.body.report.findings)).toMatch(/drops a column/);
    expect(await prisma.deployment.count({ where: { environment: env.name } })).toBe(before);
    expect(started).toEqual([]);
    const audit = await prisma.auditLog.findMany({ where: { actor: ACTOR, environment: env.name, action: "rollback.start" } });
    expect(audit[0].result).toBe("blocked");
  });

  it("allows only one change per environment at a time", async () => {
    const { env, db } = await makeEnv();
    const service = build(db, fakePorts({ delayMs: 300 }).ports);

    const first = await service.start({ kind: "deploy", environment: env.name, commit: repo.v1, actor: ACTOR });
    await expect(service.start({ kind: "deploy", environment: env.name, commit: repo.v2, actor: ACTOR })).rejects.toMatchObject({ status: 409 });
    await service.idle();
    expect((await reload(first.id)).status).toBe("succeeded");

    // Free again afterwards.
    await service.start({ kind: "deploy", environment: env.name, commit: repo.v2, actor: ACTOR });
    await service.idle();
    expect(await currentOf(env.name)).toBe(repo.v2);
  });

  it("asks for acknowledgement before deploying a destructive migration, then proceeds", async () => {
    // Database with migrations 1-2 applied; v3 would drop a column.
    const { env } = await makeEnv({ current: repo.v2, db: twoApplied });
    const { ports, started } = fakePorts();
    const service = build(twoApplied, ports);

    const refused = await service.start({ kind: "deploy", environment: env.name, commit: repo.v3, actor: ACTOR }).catch((e) => e);
    expect(refused.status).toBe(409);
    expect(refused.body.report.pendingMigrations).toHaveLength(1);
    expect(JSON.stringify(refused.body.report.findings)).toMatch(/drops a column.*rollback.*blocked/);
    expect(started).toEqual([]);
    expect(await prisma.deployment.count({ where: { environment: env.name } })).toBe(0);

    await service.start({ kind: "deploy", environment: env.name, commit: repo.v3, actor: ACTOR, acknowledgeWarnings: true });
    await service.idle();
    expect(started).toEqual([repo.v3]);
  });

  it("deploys without a prompt when the new migrations are safe", async () => {
    const { env } = await makeEnv({ current: repo.v1, db: twoApplied });
    // twoApplied already has migration 2, so v2 has nothing pending; v1 -> v2 is safe either way.
    const service = build(twoApplied, fakePorts().ports);
    await service.start({ kind: "deploy", environment: env.name, commit: repo.v2, actor: ACTOR });
    await service.idle();
    expect(await currentOf(env.name)).toBe(repo.v2);
  });

  it("notes database changes a failed release leaves behind after reverting", async () => {
    // The database starts with migrations 1-2; the faulty v3 release applies migration 3 before failing.
    const db = await createScratchDb(ADMIN!, MIGRATIONS, sampleMigrations(MIGRATIONS).slice(0, 2));
    try {
      const { env } = await makeEnv({ current: repo.v2, db });
      const all = sampleMigrations(MIGRATIONS);
      const base = fakePorts({ unhealthy: [repo.v3] });
      const ports: DeployPorts = {
        ...base.ports,
        start: async (e, sha) => {
          await base.ports.start(e, sha);
          if (sha === repo.v3) {
            // What the container's `prisma migrate deploy` would have done on start.
            const { default: pg } = await import("pg");
            const c = new pg.Client({ connectionString: db.url });
            await c.connect();
            await c.query(`INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
                           VALUES ('z', 'x', now(), $1, now() + interval '1 hour', 1)`, [all[2]]);
            await c.end();
          }
        },
      };
      const service = build(db, ports);
      const d = await service.start({ kind: "deploy", environment: env.name, commit: repo.v3, actor: ACTOR, acknowledgeWarnings: true });
      await service.idle();

      const after = await reload(d.id);
      expect(after.status).toBe("reverted");
      expect(JSON.stringify(after.detail)).toMatch(/failed release changed the database.*drop_item_description/);
    } finally {
      await db.drop();
    }
  });

  it("treats a deploy of an older commit as a rollback, so Deploy cannot bypass the safety check", async () => {
    // Database has all three migrations; deploying v1 would run code that predates a dropped column.
    const { env } = await makeEnv({ current: repo.v3, db: allApplied });
    await seedHistory(env.name, [repo.v1, repo.v2, repo.v3]);
    const { ports, started } = fakePorts();
    const service = build(allApplied, ports);

    const err = await service.start({ kind: "deploy", environment: env.name, commit: repo.v1, actor: ACTOR, acknowledgeWarnings: true }).catch((e) => e);
    expect(err.status).toBe(422);
    expect(JSON.stringify(err.body.report.findings)).toMatch(/drops a column/);
    expect(started).toEqual([]);
  });

  it("lets a deploy of an older commit through when rolling back to it would be safe", async () => {
    const { env } = await makeEnv({ current: repo.v2, db: twoApplied });
    await seedHistory(env.name, [repo.v1, repo.v2]);
    const { ports, started } = fakePorts();
    const service = build(twoApplied, ports);

    await service.start({ kind: "deploy", environment: env.name, commit: repo.v1, actor: ACTOR });
    await service.idle();
    expect(started).toEqual([repo.v1]);
    expect(await currentOf(env.name)).toBe(repo.v1);
  });

  it("marks deployments left in progress by a crash as failed", async () => {
    const { env, db } = await makeEnv();
    const stuck = await prisma.deployment.create({
      data: { environment: env.name, commitSha: repo.v1, status: "in_progress", actor: ACTOR, detail: { steps: [] } },
    });
    const service = build(db, fakePorts().ports);

    expect(await service.recoverInterrupted()).toBeGreaterThanOrEqual(1);
    const after = await reload(stuck.id);
    expect(after.status).toBe("failed");
    expect(JSON.stringify(after.detail)).toMatch(/server stopped/);
  });

  describe("warnings", () => {
    // A tiny migration history whose second migration adds a NOT NULL column without a default:
    // rolling back past it is allowed only after the user acknowledges the warning.
    let warnDb: ScratchDb;
    const sha = "c".repeat(40);

    beforeAll(async () => {
      const dir = mkdtempSync(join(tmpdir(), "warn-migrations-"));
      tmpDirs.push(dir);
      for (const [name, sql] of [
        ["001_init", `CREATE TABLE t (id INT);`],
        ["002_required", `ALTER TABLE t ADD COLUMN code TEXT NOT NULL;`],
      ] as const) {
        mkdirSync(join(dir, name));
        writeFileSync(join(dir, name, "migration.sql"), sql);
      }
      warnDb = await createScratchDb(ADMIN!, dir, ["001_init", "002_required"]);
    });
    afterAll(async () => {
      await warnDb?.drop();
    });

    const stubGit = (): GitSource => ({
      commitExists: async () => true,
      resolveCommit: async (ref) => (ref === "c".repeat(7) ? sha : ref.length === 40 ? ref : null),
      listMigrations: async () => ["001_init"],
      readFile: async () => `ALTER TABLE t ADD COLUMN code TEXT NOT NULL;`,
    });

    it("asks for acknowledgement before rolling back past a warning, then proceeds", async () => {
      const { env } = await makeEnv({ current: "d".repeat(40) });
      await seedHistory(env.name, [sha]);
      const { ports, started } = fakePorts();
      const service = build(warnDb, ports, stubGit());

      const refused = await service.start({ kind: "rollback", environment: env.name, commit: sha, actor: ACTOR }).catch((e) => e);
      expect(refused.status).toBe(409);
      expect(refused.body.report.decision).toBe("warn");
      expect(started).toEqual([]);

      await service.start({ kind: "rollback", environment: env.name, commit: sha, actor: ACTOR, acknowledgeWarnings: true });
      await service.idle();
      expect(started).toEqual([sha]);
    });
  });
});
