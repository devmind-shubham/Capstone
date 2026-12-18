import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Only hex commit IDs (7 to 40 chars) are accepted. This also blocks
// option injection and path tricks, since the value is passed to git directly.
export const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;

export function assertCommit(sha: string): void {
  if (!COMMIT_PATTERN.test(sha)) throw new Error("invalid commit id");
}

const FULL_SHA = /^[0-9a-f]{40}$/;

export interface GitSource {
  commitExists(sha: string): Promise<boolean>;
  /** Expands a short commit id to the full 40-character id, or null if unknown or ambiguous. */
  resolveCommit(ref: string): Promise<string | null>;
  listMigrations(ref: string, migrationsPath: string): Promise<string[]>;
  readFile(ref: string, path: string): Promise<string>;
}

export function createGitSource(repoDir: string): GitSource {
  const git = (args: string[]) =>
    run("git", ["-C", repoDir, ...args], { maxBuffer: 10 * 1024 * 1024 }).then((r) => r.stdout);

  return {
    async commitExists(sha) {
      assertCommit(sha);
      try {
        await git(["cat-file", "-e", `${sha}^{commit}`]);
        return true;
      } catch {
        return false;
      }
    },
    async resolveCommit(ref) {
      assertCommit(ref);
      try {
        const full = (await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
        return FULL_SHA.test(full) ? full : null;
      } catch {
        return null;
      }
    },
    async listMigrations(ref, migrationsPath) {
      assertCommit(ref);
      const out = await git(["ls-tree", "--name-only", `${ref}:${migrationsPath}`]);
      return out
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s !== "migration_lock.toml")
        .sort();
    },
    async readFile(ref, path) {
      assertCommit(ref);
      return git(["show", `${ref}:${path}`]);
    },
  };
}
