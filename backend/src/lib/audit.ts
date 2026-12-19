import { prisma } from "./prisma.js";
import type { Prisma } from "../generated/prisma/index.js";

export interface AuditEntry {
  actor: string;
  action: string;
  environment?: string;
  repo?: string;
  commitSha?: string;
  result: "ok" | "blocked" | "error" | "denied";
  detail?: Prisma.InputJsonValue;
}

export async function writeAudit(entry: AuditEntry): Promise<void> {
  await prisma.auditLog.create({
    data: {
      actor: entry.actor,
      action: entry.action,
      environment: entry.environment,
      repo: entry.repo,
      commitSha: entry.commitSha,
      result: entry.result,
      detail: entry.detail,
    },
  });
}
