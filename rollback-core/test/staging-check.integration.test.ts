import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { createScratchDb, sampleMigrations, type ScratchDb } from "../../tests/support/scratch-db.js";
import {
  checkRollback,
  readAppliedMigrations,
  readMigrationFolder,
  readMigrationSql,
} from "../src/index.js";

// Reads a real database and the sample app's real migration folder.
// Uses a scratch database; skipped when CONTROL_DATABASE_URL (a role that can create databases) is not set.
const admin = process.env.CONTROL_DATABASE_URL;
const migrationsDir = join(__dirname, "../../app/prisma/migrations");
const DESTRUCTIVE = "drop_item_description";

describe.skipIf(!admin)("rollback check against a database with all migrations applied", () => {
  let db: ScratchDb;

  beforeAll(async () => {
    db = await createScratchDb(admin!, migrationsDir, sampleMigrations(migrationsDir));
  });
  afterAll(async () => {
    await db?.drop();
  });

  const run = async (target: (all: string[]) => string[]) => {
    const applied = await readAppliedMigrations(db.url);
    const all = await readMigrationFolder(migrationsDir);
    const sql = new Map(await Promise.all(all.map(async (m) => [m, await readMigrationSql(migrationsDir, m)] as const)));
    return checkRollback({
      appliedMigrations: applied,
      targetMigrations: target(all),
      imageAvailable: true,
      readSql: (m) => sql.get(m) ?? (() => { throw new Error(`no SQL for ${m}`); })(),
    });
  };

  it("passes when the target already includes every applied migration", async () => {
    const report = await run((all) => all);
    expect(report.decision).toBe("pass");
    expect(report.aheadMigrations).toEqual([]);
  });

  it("blocks rolling back to a version that predates the destructive migration", async () => {
    const report = await run((all) => all.filter((m) => !m.endsWith(DESTRUCTIVE)));
    expect(report.decision).toBe("block");
    expect(report.aheadMigrations.some((m) => m.endsWith(DESTRUCTIVE))).toBe(true);
    const blocking = report.findings.filter((f) => f.severity === "block" && f.migration.endsWith(DESTRUCTIVE));
    expect(blocking[0].reason).toMatch(/drops a column/);
  });
});
