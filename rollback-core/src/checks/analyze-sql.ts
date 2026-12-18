import type { Finding } from "../types.js";

export interface SqlRule {
  severity: Finding["severity"];
  pattern: RegExp;
  reason: string;
}

// Rules are applied to each SQL statement after comments are removed.
// "block": rolling back past this change can lose data or break the old code.
// "warn": safe in most cases, but the old code may fail in specific situations.
export const RULES: SqlRule[] = [
  { severity: "block", pattern: /\bDROP\s+TABLE\b/i, reason: "drops a table and all its data" },
  { severity: "block", pattern: /\bDROP\s+COLUMN\b/i, reason: "drops a column and its data" },
  { severity: "block", pattern: /\bTRUNCATE\b/i, reason: "deletes all rows" },
  { severity: "block", pattern: /\bDROP\s+SCHEMA\b/i, reason: "drops a schema" },
  { severity: "block", pattern: /\bRENAME\s+(TO|COLUMN)\b/i, reason: "renames an object the old code still uses" },
  { severity: "block", pattern: /\bALTER\s+COLUMN\b[\s\S]*?\bTYPE\b/i, reason: "changes a column type; old code may read or write the wrong data" },
  { severity: "block", pattern: /\bDELETE\s+FROM\b/i, reason: "deletes rows" },
  { severity: "warn", pattern: /\bSET\s+NOT\s+NULL\b/i, reason: "old code may write NULL and fail" },
  { severity: "warn", pattern: /\bADD\s+COLUMN\b(?![\s\S]*?\bDEFAULT\b)(?=[\s\S]*?\bNOT\s+NULL\b)/i, reason: "new NOT NULL column without a default; old code inserts will fail" },
];

/** Removes SQL line and block comments so they cannot trigger or hide rules. */
export function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

/** Splits SQL into statements on semicolons, ignoring empty ones. */
export function splitStatements(sql: string): string[] {
  return stripComments(sql)
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Returns one finding per statement that matches a rule. */
export function analyzeSql(migration: string, sql: string): Finding[] {
  const findings: Finding[] = [];
  for (const statement of splitStatements(sql)) {
    for (const rule of RULES) {
      if (rule.pattern.test(statement)) {
        findings.push({
          severity: rule.severity,
          migration,
          statement: statement.replace(/\s+/g, " ").slice(0, 200),
          reason: rule.reason,
        });
      }
    }
  }
  return findings;
}
