export { checkRollback } from "./checks/rollback-check.js";
export type { RollbackCheckInput } from "./checks/rollback-check.js";
export { analyzeSql, splitStatements, stripComments, RULES } from "./checks/analyze-sql.js";
export type { RollbackReport, Finding, Severity } from "./types.js";
export { readAppliedMigrations, readMigrationFolder, readMigrationSql } from "./state/applied-migrations.js";
export { runDeploy } from "./deploy/orchestrate.js";
export type { DeployInput, DeployOutcome, DeployPorts, DeployResult, HealthResult, Step } from "./deploy/orchestrate.js";
export { waitForHealthy, readLiveStatus } from "./deploy/health.js";
export type { HealthOptions, LiveStatus } from "./deploy/health.js";
export { createDockerPorts, createDeployPorts, FULL_SHA } from "./deploy/docker.js";
export type { DockerConfig, DockerPorts, HealthConfig } from "./deploy/docker.js";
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
