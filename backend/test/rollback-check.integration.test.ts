import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { createScratchDb, sampleMigrations, type ScratchDb } from "../../tests/support/scratch-db.js";
import { createTempRepo, type TempRepo } from "../../tests/support/temp-repo.js";
import { createGitSource } from "../src/lib/git.js";
import { runRollbackCheck, type CheckDeps } from "../src/services/rollback-check.js";

// End-to-end check of the git-reading path against real databases and a real git repository.
// Skipped when CONTROL_DATABASE_URL (a role that can create databases) is not set.
const ADMIN = process.env.CONTROL_DATABASE_URL;
const MIGRATIONS = resolve(__dirname, "../../app/prisma/migrations");

describe.skipIf(!ADMIN)("rollback check through git commits", () => {
  let repo: TempRepo;
  let allApplied: ScratchDb; // migrations 1-3 applied (production-like, after the destructive one)
  let twoApplied: ScratchDb; // migrations 1-2 applied

  beforeAll(async () => {
    repo = await createTempRepo(MIGRATIONS);
    const all = sampleMigrations(MIGRATIONS);
    allApplied = await createScratchDb(ADMIN!, MIGRATIONS, all);
    twoApplied = await createScratchDb(ADMIN!, MIGRATIONS, all.slice(0, 2));
  });

  afterAll(async () => {
    await Promise.all([allApplied?.drop(), twoApplied?.drop(), repo?.cleanup()]);
  });

  const deps = (opts: {
    db: ScratchDb;
    current: string | null;
    deployed: string[];
    /** Every commit ever tried here, including reverted ones. Defaults to `deployed`. */
    attempted?: string[];
    imageExists?: boolean;
  }): CheckDeps => ({
    findEnvironment: async () =>
      ({ name: "staging", description: "", healthUrl: "", databaseEnvVar: "DB", currentCommit: opts.current, protected: false }) as never,
    git: createGitSource(repo.dir),
    databaseUrl: () => opts.db.url,
    appDir: "app",
    imageExists: async () => opts.imageExists ?? true,
    deployedCommits: async () => opts.deployed,
    attemptedCommits: async () => opts.attempted ?? opts.deployed,
  });

  it("blocks rolling back to the version before the destructive migration", async () => {
    const r = await runRollbackCheck(deps({ db: allApplied, current: repo.v3, deployed: [repo.v3, repo.v2] }), "staging", repo.v2);
    expect(r.report.decision).toBe("block");
    expect(r.report.aheadMigrations.some((m) => m.endsWith("drop_item_description"))).toBe(true);
    expect(r.report.findings.some((f) => /drops a column/.test(f.reason))).toBe(true);
  });

  it("passes rolling back over a safe additive migration", async () => {
    const r = await runRollbackCheck(deps({ db: twoApplied, current: repo.v2, deployed: [repo.v2, repo.v1] }), "staging", repo.v1);
    expect(r.report.decision).toBe("pass");
    expect(r.report.aheadMigrations).toHaveLength(1);
  });

  it("accepts a short commit id and reports the full one", async () => {
    const r = await runRollbackCheck(deps({ db: twoApplied, current: repo.v2, deployed: [repo.v2, repo.v1] }), "staging", repo.v1.slice(0, 10));
    expect(r.commit).toBe(repo.v1);
  });

  it("finds an older migration's SQL in an earlier deployment when the running commit lacks it", async () => {
    // Running v1 after an earlier rollback, but the database still has migration 2 applied.
    // Rolling back further to v0 needs migration 2's SQL, which only v2 contains.
    const r = await runRollbackCheck(deps({ db: twoApplied, current: repo.v1, deployed: [repo.v1, repo.v2, repo.v0] }), "staging", repo.v0);
    expect(r.report.findings.some((f) => /cannot be read/.test(f.reason))).toBe(false);
    expect(r.report.decision).toBe("pass");
  });

  it("explains a destructive migration that only a reverted release ever carried", async () => {
    // Staging's database has migration 3 because a faulty v3 release applied it before it was reverted.
    // v3 never succeeded, so only the attempted list leads to its SQL. The reason must be the real one,
    // not "cannot be read".
    const r = await runRollbackCheck(
      deps({ db: allApplied, current: repo.v2, deployed: [repo.v2, repo.v1], attempted: [repo.v3, repo.v2, repo.v1] }),
      "staging",
      repo.v1,
    );
    expect(r.report.decision).toBe("block");
    expect(r.report.findings.some((f) => /drops a column/.test(f.reason))).toBe(true);
    expect(r.report.findings.some((f) => /cannot be read/.test(f.reason))).toBe(false);
  });

  it("blocks a commit that never ran in this environment", async () => {
    const r = await runRollbackCheck(deps({ db: twoApplied, current: repo.v2, deployed: [repo.v2] }), "staging", repo.v1);
    expect(r.report.decision).toBe("block");
    expect(r.report.findings.some((f) => /never deployed/.test(f.reason))).toBe(true);
  });

  it("blocks the commit that is already running", async () => {
    const r = await runRollbackCheck(deps({ db: twoApplied, current: repo.v2, deployed: [repo.v2] }), "staging", repo.v2);
    expect(r.report.decision).toBe("block");
    expect(r.report.findings[0].reason).toMatch(/already running/);
  });

  it("blocks when the image for the target is missing", async () => {
    const r = await runRollbackCheck(
      deps({ db: twoApplied, current: repo.v2, deployed: [repo.v2, repo.v1], imageExists: false }),
      "staging",
      repo.v1,
    );
    expect(r.report.decision).toBe("block");
    expect(r.report.findings.some((f) => /image/.test(f.reason))).toBe(true);
  });

  it("blocks an unknown commit id", async () => {
    const r = await runRollbackCheck(deps({ db: twoApplied, current: repo.v2, deployed: [] }), "staging", "deadbeef");
    expect(r.report.decision).toBe("block");
    expect(r.report.findings[0].reason).toMatch(/not found/);
  });
});

