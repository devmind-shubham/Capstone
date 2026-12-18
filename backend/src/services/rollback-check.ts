import { checkRollback, readAppliedMigrations, type Finding, type RollbackReport } from "@capston/rollback-core";
import type { Environment } from "../generated/prisma/index.js";
import { assertCommit, type GitSource } from "../lib/git.js";

export class HttpError extends Error {
  readonly status: number;
  readonly body: Record<string, unknown>;

  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface CheckDeps {
  findEnvironment(name: string): Promise<Environment | null>;
  git: GitSource;
  /** Maps an environment's configured variable name to its database URL. */
  databaseUrl(envVar: string): string | undefined;
  /** Path of the sample app inside the repository, e.g. "app". */
  appDir: string;
  /** Whether the image for a full commit id exists. */
  imageExists(sha: string): Promise<boolean>;
  /** Commits that were deployed to this environment successfully, newest first. */
  deployedCommits(environment: string): Promise<string[]>;
  /**
   * Every commit that was ever started in this environment, including reverted and failed ones,
   * newest first. A failed release may have applied migrations before it was reverted.
   */
  attemptedCommits(environment: string): Promise<string[]>;
}

export interface CheckResult {
  environment: string;
  /** Full commit id the check resolved to. */
  commit: string;
  currentCommit: string | null;
  report: RollbackReport;
}

const blockReport = (reason: string, migration: string): RollbackReport => ({
  decision: "block",
  findings: [{ severity: "block", migration, statement: "", reason }],
  aheadMigrations: [],
  pendingMigrations: [],
});

/**
 * Runs the safety check for rolling `environment` back to `commit`.
 * Reads state only: no deploy and no database change.
 */
export async function runRollbackCheck(deps: CheckDeps, environment: string, commitRef: string): Promise<CheckResult> {
  assertCommit(commitRef);

  const env = await deps.findEnvironment(environment);
  if (!env) throw new HttpError(404, `unknown environment: ${environment}`);

  const dbUrl = deps.databaseUrl(env.databaseEnvVar);
  if (!dbUrl) throw new HttpError(500, `database URL for ${environment} is not configured`);

  const commit = await deps.git.resolveCommit(commitRef);
  if (!commit) {
    return {
      environment,
      commit: commitRef,
      currentCommit: env.currentCommit,
      report: blockReport("commit not found in repository", "(commit)"),
    };
  }

  if (commit === env.currentCommit) {
    return {
      environment,
      commit,
      currentCommit: env.currentCommit,
      report: blockReport("this commit is already running in the environment", "(commit)"),
    };
  }

  const migrationsPath = `${deps.appDir}/prisma/migrations`;
  const applied = await readAppliedMigrations(dbUrl);
  const targetMigrations = await deps.git.listMigrations(commit, migrationsPath);
  const deployedBefore = await deps.deployedCommits(environment);
  const attempted = await deps.attemptedCommits(environment);

  // "Ahead" migrations are applied but missing from the target, so their SQL must
  // come from a commit that has them. Try the running commit first, then every commit
  // ever tried here: after a rollback or a reverted release the running commit does not
  // have every migration the database has.
  const targetSet = new Set(targetMigrations);
  const ahead = applied.filter((m) => !targetSet.has(m));
  const sourceRefs = [...new Set([env.currentCommit, ...attempted].filter((r): r is string => !!r))];

  const sqlByMigration = new Map<string, string>();
  for (const migration of ahead) {
    for (const ref of sourceRefs) {
      try {
        sqlByMigration.set(migration, await deps.git.readFile(ref, `${migrationsPath}/${migration}/migration.sql`));
        break;
      } catch {
        // Try the next commit; if none has it, checkRollback reports it as unreadable (a block).
      }
    }
  }

  const base = checkRollback({
    appliedMigrations: applied,
    targetMigrations,
    imageAvailable: await deps.imageExists(commit),
    readSql: (migration) => {
      const sql = sqlByMigration.get(migration);
      if (sql === undefined) throw new Error(`SQL for ${migration} is not readable`);
      return sql;
    },
  });

  // A rollback goes back to a version that ran here before, not to an arbitrary commit.
  const extra: Finding[] = deployedBefore.includes(commit)
    ? []
    : [{ severity: "block", migration: "(history)", statement: "", reason: "this commit was never deployed to this environment" }];

  const findings = [...base.findings, ...extra];
  const decision = findings.some((f) => f.severity === "block") ? "block" : base.decision;

  return {
    environment,
    commit,
    currentCommit: env.currentCommit,
    report: { ...base, decision, findings },
  };
}
