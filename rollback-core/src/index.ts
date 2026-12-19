export { analyzeSql, splitStatements, stripComments, RULES } from "./checks/analyze-sql.js";
export type { Finding, Severity } from "./types.js";
export { createGitHubClient, GitHubError, assertRepo } from "./github/client.js";
export type { GitHubClient, GitHubClientOptions, GitHubErrorCode } from "./github/client.js";
export { previewRollback } from "./github/preview.js";
export type { PreviewInput, PreviewFile, PreviewWarning, RollbackPreview, WarningKind, FileEffect } from "./github/preview.js";
export { createRollbackPr, buildPrBody, RollbackConflict } from "./github/pr.js";
export type { CreatePrInput, CreatedPr, ConflictKind } from "./github/pr.js";
export { matchesAny, globToRegExp, DEFAULT_MIGRATION_PATTERNS } from "./github/glob.js";
export type {
  AuthenticatedUser, BranchInfo, CommitDetail, CommitInfo, Comparison, FileChange, PullInfo, RepoSummary, TreeEntry, NewTreeEntry,
} from "./github/types.js";
