import pg from "pg";

/**
 * Reads the migrations Prisma has recorded as applied in a database.
 * Prisma stores them in the _prisma_migrations table, ordered by start time.
 */
export async function readAppliedMigrations(databaseUrl: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ migration_name: string }>(
      `SELECT migration_name
         FROM _prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        ORDER BY started_at ASC, migration_name ASC`,
    );
    return rows.map((r) => r.migration_name);
  } catch (err) {
    // 42P01 = undefined_table: the database has never been migrated, so nothing is applied yet.
    if ((err as { code?: string }).code === "42P01") return [];
    throw err;
  } finally {
    await client.end();
  }
}

/**
 * Lists migration folders in a Prisma migrations directory, oldest first.
 * Each folder is one migration; migration_lock.toml is ignored.
 */
export async function readMigrationFolder(dir: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

export async function readMigrationSql(dir: string, migration: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  return readFile(join(dir, migration, "migration.sql"), "utf8");
}
