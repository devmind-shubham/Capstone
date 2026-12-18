import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleMigrations } from "./scratch-db.js";

export interface TempRepo {
  dir: string;
  /** Full commit ids. v0 has no migrations; v1, v2, v3 add one each (v3 is destructive). */
  v0: string;
  v1: string;
  v2: string;
  v3: string;
  cleanup(): Promise<void>;
}

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  }).trim();

/** Builds a throwaway git repository whose history mirrors the sample app's migrations. */
export async function createTempRepo(sampleMigrationsDir: string): Promise<TempRepo> {
  const dir = await mkdtemp(join(tmpdir(), "rollback-repo-"));
  const target = join(dir, "app/prisma/migrations");
  await mkdir(target, { recursive: true });
  git(dir, ["init", "-q"]);

  const all = sampleMigrations(sampleMigrationsDir);
  const commit = (message: string) => {
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", message]);
    return git(dir, ["rev-parse", "HEAD"]);
  };

  await cp(join(sampleMigrationsDir, "migration_lock.toml"), join(target, "migration_lock.toml"));
  const v0 = commit("v0");
  const ids: string[] = [];
  for (const [i, m] of all.entries()) {
    await cp(join(sampleMigrationsDir, m), join(target, m), { recursive: true });
    ids.push(commit(`v${i + 1}`));
  }
  const [v1, v2, v3] = ids;
  return { dir, v0, v1, v2, v3, cleanup: () => rm(dir, { recursive: true, force: true }) };
}
