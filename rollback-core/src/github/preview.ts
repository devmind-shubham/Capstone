import { analyzeSql } from "../checks/analyze-sql.js";
import { GitHubError, type GitHubClient } from "./client.js";
import { matchesAny } from "./glob.js";
import type { CommitInfo, FileChange } from "./types.js";

export interface PreviewInput {
  repo: string;
  branch: string;
  /** Commit to go back to. Short ids are accepted. */
  target: string;
  /** Leave migration files as they are on the branch instead of deleting or reverting them. */
  keepMigrations: boolean;
  migrationPatterns: string[];
}

export type FileEffect = "delete" | "restore" | "revert" | "kept";

export interface PreviewFile extends FileChange {
  /** What the rollback PR does to this file. */
  effect: FileEffect;
}

export type WarningKind =
  | "migration_deleted"
  | "migration_restored"
  | "migration_reverted"
  | "migration_kept"
  | "destructive_sql"
  | "unscanned"
  | "workflow_file"
  | "truncated";

export interface PreviewWarning {
  kind: WarningKind;
  severity: "warn" | "info";
  message: string;
  paths?: string[];
}

export interface RollbackPreview {
  repo: string;
  branch: string;
  headSha: string;
  targetSha: string;
  target: CommitInfo | null;
  /** Commits the rollback undoes, newest first. */
  commits: PreviewCommit[];
  files: PreviewFile[];
  stats: { commits: number; files: number; linesRestored: number; linesRemoved: number };
  warnings: PreviewWarning[];
  /** Why a PR cannot be created, or null when it can. */
  blocked: string | null;
  commitsTruncated: boolean;
  keepMigrations: boolean;
}

export type PreviewCommit = CommitInfo;

const WORKFLOW_PREFIX = ".github/workflows/";

const effectOf = (file: FileChange): Exclude<FileEffect, "kept"> => {
  // The comparison runs target -> head, so the rollback does the opposite.
  if (file.status === "added") return "delete";
  if (file.status === "removed") return "restore";
  return "revert";
};

const empty = (input: PreviewInput, headSha: string, blocked: string, target: CommitInfo | null = null): RollbackPreview => ({
  repo: input.repo,
  branch: input.branch,
  headSha,
  targetSha: target?.sha ?? input.target,
  target,
  commits: [],
  files: [],
  stats: { commits: 0, files: 0, linesRestored: 0, linesRemoved: 0 },
  warnings: [],
  blocked,
  commitsTruncated: false,
  keepMigrations: input.keepMigrations,
});

/**
 * Works out what rolling `branch` back to `target` would do. Reads only; nothing is created.
 */
export async function previewRollback(client: GitHubClient, input: PreviewInput): Promise<RollbackPreview> {
  const head = await client.getBranch(input.repo, input.branch);

  let target;
  try {
    target = await client.getCommit(input.repo, input.target);
  } catch (err) {
    if (err instanceof GitHubError && (err.code === "not_found" || err.code === "validation")) {
      return empty(input, head.sha, "that commit was not found in this repository");
    }
    throw err;
  }
  const { treeSha: _tree, ...targetInfo } = target;

  if (target.sha === head.sha) {
    return empty(input, head.sha, `${input.branch} is already at this commit`, targetInfo);
  }

  const cmp = await client.compare(input.repo, target.sha, head.sha);
  if (cmp.status !== "ahead") {
    const why =
      cmp.status === "identical"
        ? `${input.branch} is already at this commit`
        : `this commit is not part of ${input.branch}'s history (the branch has ${cmp.status === "behind" ? "not reached" : "diverged from"} it)`;
    return empty(input, head.sha, why, targetInfo);
  }

  const warnings: PreviewWarning[] = [];
  const isMigration = (p: string) => matchesAny(p, input.migrationPatterns);

  const files: PreviewFile[] = cmp.files.map((f) => ({
    ...f,
    effect: input.keepMigrations && isMigration(f.path) ? "kept" : effectOf(f),
  }));

  // Migration files
  const byKind = (status: FileChange["status"]) => files.filter((f) => isMigration(f.path) && f.status === status).map((f) => f.path);
  const added = byKind("added");
  const removed = byKind("removed");
  const modified = [...byKind("modified"), ...byKind("renamed")];
  if (input.keepMigrations) {
    const kept = [...added, ...removed, ...modified];
    if (kept.length > 0) {
      warnings.push({
        kind: "migration_kept",
        severity: "info",
        message: `${kept.length} migration file(s) changed since the target are left as they are on ${input.branch}.`,
        paths: kept,
      });
    }
  } else {
    if (added.length > 0) {
      warnings.push({
        kind: "migration_deleted",
        severity: "warn",
        message: `${added.length} migration file(s) added after the target would be deleted. This breaks any environment where they already ran.`,
        paths: added,
      });
    }
    if (removed.length > 0) {
      warnings.push({ kind: "migration_restored", severity: "warn", message: `${removed.length} deleted migration file(s) would be restored.`, paths: removed });
    }
    if (modified.length > 0) {
      warnings.push({ kind: "migration_reverted", severity: "warn", message: `${modified.length} migration file(s) edited since the target would be reverted.`, paths: modified });
    }
  }

  // Destructive SQL in anything added or changed after the target. This is true whether or not
  // migrations are kept: the damage was done when the migration ran, not by this PR.
  const unscanned: string[] = [];
  for (const f of cmp.files) {
    const inScope = isMigration(f.path) || f.path.toLowerCase().endsWith(".sql");
    if (!inScope || (f.status !== "added" && f.status !== "modified" && f.status !== "renamed")) continue;
    if (f.patch === undefined) {
      unscanned.push(f.path);
      continue;
    }
    const addedLines = f.patch
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"))
      .map((l) => l.slice(1))
      .join("\n");
    for (const finding of analyzeSql(f.path, addedLines)) {
      if (finding.severity !== "block") continue;
      warnings.push({
        kind: "destructive_sql",
        severity: "warn",
        message: `${f.path}: ${finding.reason}. Data it removed will not come back when the code is rolled back.`,
        paths: [f.path],
      });
    }
  }
  if (unscanned.length > 0) {
    warnings.push({
      kind: "unscanned",
      severity: "warn",
      message: `${unscanned.length} SQL or migration file(s) were too large for GitHub to show, so they were not checked for destructive statements.`,
      paths: unscanned,
    });
  }

  // Workflow files need an extra token permission to change.
  const workflows = files.filter((f) => f.path.startsWith(WORKFLOW_PREFIX) && f.effect !== "kept").map((f) => f.path);
  if (workflows.length > 0) {
    warnings.push({
      kind: "workflow_file",
      severity: "warn",
      message: "The rollback changes GitHub Actions workflow files. GitHub only accepts that if the token has the Workflows permission.",
      paths: workflows,
    });
  }

  if (cmp.commitsTruncated) {
    warnings.push({
      kind: "truncated",
      severity: "warn",
      message: `GitHub reported ${cmp.totalCommits} commits but only ${cmp.commits.length} could be listed. The list below is incomplete.`,
    });
  }

  const counted = files.filter((f) => f.effect !== "kept");
  return {
    repo: input.repo,
    branch: input.branch,
    headSha: head.sha,
    targetSha: target.sha,
    target: targetInfo,
    commits: [...cmp.commits].reverse(),
    files,
    stats: {
      commits: cmp.totalCommits,
      files: counted.length,
      // target -> head added N lines and removed M; rolling back removes N and restores M.
      linesRestored: counted.reduce((n, f) => n + f.deletions, 0),
      linesRemoved: counted.reduce((n, f) => n + f.additions, 0),
    },
    warnings,
    blocked: null,
    commitsTruncated: cmp.commitsTruncated,
    keepMigrations: input.keepMigrations,
  };
}
