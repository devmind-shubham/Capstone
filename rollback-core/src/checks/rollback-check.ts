import { analyzeSql } from "./analyze-sql.js";
import type { Finding, RollbackReport } from "../types.js";

export interface RollbackCheckInput {
  /** Migrations recorded as applied in the target database, oldest first. */
  appliedMigrations: string[];
  /** Migrations included in the target version's code, oldest first. */
  targetMigrations: string[];
  /** Whether the image for the target commit exists in the registry. */
  imageAvailable: boolean;
  /** Returns the SQL text of a migration. Throws if the migration cannot be read. */
  readSql: (migration: string) => string;
}

/**
 * Decides whether rolling the running code back to the target version is safe.
 *
 * "Ahead" migrations are applied in the database but unknown to the target
 * version. Rolling back does not undo them, so the old code must cope with them:
 *  - any destructive ahead migration blocks the rollback;
 *  - a risky ahead migration gives a warning;
 *  - a migration whose SQL cannot be read blocks, because it cannot be verified.
 * "Pending" migrations exist in the target but not in the database. They are
 * reported so the deploy step knows to apply them.
 */
export function checkRollback(input: RollbackCheckInput): RollbackReport {
  const applied = new Set(input.appliedMigrations);
  const target = new Set(input.targetMigrations);

  const aheadMigrations = input.appliedMigrations.filter((m) => !target.has(m));
  const pendingMigrations = input.targetMigrations.filter((m) => !applied.has(m));

  const findings: Finding[] = [];

  if (!input.imageAvailable) {
    findings.push({
      severity: "block",
      migration: "(image)",
      statement: "",
      reason: "image for the target commit is not available in the registry",
    });
  }

  for (const migration of aheadMigrations) {
    let sql: string;
    try {
      sql = input.readSql(migration);
    } catch {
      findings.push({
        severity: "block",
        migration,
        statement: "",
        reason: "migration SQL cannot be read, so its safety cannot be verified",
      });
      continue;
    }
    findings.push(...analyzeSql(migration, sql));
  }

  const decision = findings.some((f) => f.severity === "block")
    ? "block"
    : findings.some((f) => f.severity === "warn")
      ? "warn"
      : "pass";

  return { decision, findings, aheadMigrations, pendingMigrations };
}
