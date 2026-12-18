import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

export interface ScratchDb {
  url: string;
  drop(): Promise<void>;
}

/**
 * Creates a throwaway database with some of the sample app's migrations applied,
 * recorded the same way Prisma records them. Lets tests start from a known state
 * without touching the real staging or prod databases.
 *
 * `adminUrl` must belong to a role that may create databases.
 */
export async function createScratchDb(adminUrl: string, migrationsDir: string, apply: string[]): Promise<ScratchDb> {
  const name = `rb_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${name}"`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;

  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(`CREATE TABLE _prisma_migrations (
      id VARCHAR(36) PRIMARY KEY,
      checksum VARCHAR(64) NOT NULL,
      finished_at TIMESTAMPTZ,
      migration_name VARCHAR(255) NOT NULL,
      logs TEXT,
      rolled_back_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      applied_steps_count INTEGER NOT NULL DEFAULT 0
    )`);
    for (const [i, migration] of apply.entries()) {
      await client.query(readFileSync(join(migrationsDir, migration, "migration.sql"), "utf8"));
      await client.query(
        `INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, started_at, applied_steps_count)
         VALUES ($1, 'x', now(), $2, now() + ($3 || ' milliseconds')::interval, 1)`,
        [randomBytes(8).toString("hex"), migration, String(i)],
      );
    }
  } finally {
    await client.end();
    await admin.end();
  }

  return {
    url: url.toString(),
    async drop() {
      const a = new pg.Client({ connectionString: adminUrl });
      await a.connect();
      try {
        await a.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await a.end();
      }
    },
  };
}

/** Migration folder names of the sample app, oldest first. */
export function sampleMigrations(migrationsDir: string): string[] {
  return readdirSync(migrationsDir)
    .filter((n) => n !== "migration_lock.toml")
    .sort();
}
