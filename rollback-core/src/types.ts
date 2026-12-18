export type Severity = "block" | "warn";

export interface Finding {
  severity: Severity;
  migration: string;
  statement: string;
  reason: string;
}

export interface RollbackReport {
  decision: "pass" | "warn" | "block";
  findings: Finding[];
  /** Migrations applied in the database that the target version does not contain. */
  aheadMigrations: string[];
  /** Migrations the target version contains that the database has not applied. */
  pendingMigrations: string[];
}
