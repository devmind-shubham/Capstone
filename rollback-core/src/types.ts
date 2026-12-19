export type Severity = "block" | "warn";

export interface Finding {
  severity: Severity;
  migration: string;
  statement: string;
  reason: string;
}
