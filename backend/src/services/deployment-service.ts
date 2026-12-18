import {
  analyzeSql,
  readAppliedMigrations,
  runDeploy,
  type DeployPorts,
  type DeployResult,
  type Finding,
  type Step,
} from "@capston/rollback-core";
import type { Deployment, Environment, Prisma } from "../generated/prisma/index.js";
import { writeAudit } from "../lib/audit.js";
import { prisma } from "../lib/prisma.js";
import { assertCommit, type GitSource } from "../lib/git.js";
import { HttpError, runRollbackCheck, type CheckDeps } from "./rollback-check.js";

export type DeploymentKind = "deploy" | "rollback";

export interface StartRequest {
  kind: DeploymentKind;
  environment: string;
  commit: string;
  actor: string;
  /** Must equal the environment name when the environment is protected. */
  confirm?: string;
  /**
   * Required to proceed past warnings: for a rollback, risky migrations the old code must cope with;
   * for a deploy, migrations that will make a later rollback unsafe.
   */
  acknowledgeWarnings?: boolean;
}

export interface DeploymentService {
  start(req: StartRequest): Promise<Deployment>;
  /** Resolves when no background deployment is running. Used by tests and shutdown. */
  idle(): Promise<void>;
  /** Marks deployments left in progress by a crashed process as failed. */
  recoverInterrupted(): Promise<number>;
}

export interface DeploymentDeps {
  checkDeps: CheckDeps;
  git: GitSource;
  ports: DeployPorts;
}

const STATUS_FOR: Record<DeployResult["outcome"], "succeeded" | "reverted" | "failed"> = {
  succeeded: "succeeded",
  reverted: "reverted",
  failed: "failed",
};

const toJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

export function createDeploymentService(deps: DeploymentDeps): DeploymentService {
  // One change per environment at a time. The database check below also covers
  // deployments started by another process; this set closes the gap between
  // the check and the insert within this process.
  const busy = new Set<string>();
  const running = new Set<Promise<void>>();

  async function start(req: StartRequest): Promise<Deployment> {
    assertCommit(req.commit);

    const env = await deps.checkDeps.findEnvironment(req.environment);
    if (!env) throw new HttpError(404, `unknown environment: ${req.environment}`);

    if (env.protected && req.confirm !== env.name) {
      throw new HttpError(400, `type the environment name "${env.name}" to confirm`);
    }

    const commit = await deps.git.resolveCommit(req.commit);
    if (!commit) throw new HttpError(422, "commit not found in repository");

    if (busy.has(env.name)) throw new HttpError(409, `a change to ${env.name} is already in progress`);
    busy.add(env.name);
    try {
      const inProgress = await prisma.deployment.count({ where: { environment: env.name, status: "in_progress" } });
      if (inProgress > 0) throw new HttpError(409, `a change to ${env.name} is already in progress`);

      let appliedBefore: string[] | undefined;
      if (req.kind === "rollback") await gateRollback(req, env, commit);
      if (req.kind === "deploy") {
        if (commit === env.currentCommit) throw new HttpError(422, "this commit is already running in the environment");
        appliedBefore = await gateDeploy(req, env, commit);
      }

      const deployment = await prisma.deployment.create({
        data: {
          environment: env.name,
          commitSha: commit,
          kind: req.kind,
          previousCommit: env.currentCommit,
          status: "in_progress",
          actor: req.actor,
          detail: toJson({ steps: [] }),
        },
      });
      await writeAudit({
        actor: req.actor,
        action: `${req.kind}.start`,
        environment: env.name,
        commitSha: commit,
        result: "ok",
        detail: toJson({ deploymentId: deployment.id, previousCommit: env.currentCommit }),
      });

      const job = execute(deployment, env, req, appliedBefore).finally(() => {
        busy.delete(env.name);
        running.delete(job);
      });
      running.add(job);
      return deployment;
    } catch (err) {
      busy.delete(env.name);
      throw err;
    }
  }

  async function gateRollback(req: StartRequest, env: Environment, commit: string): Promise<void> {
    const result = await runRollbackCheck(deps.checkDeps, env.name, commit);
    const { report } = result;

    if (report.decision === "block") {
      await writeAudit({
        actor: req.actor,
        action: "rollback.start",
        environment: env.name,
        commitSha: commit,
        result: "blocked",
        detail: toJson({ findings: report.findings }),
      });
      throw new HttpError(422, "rollback blocked by safety checks", { report });
    }
    if (report.decision === "warn" && !req.acknowledgeWarnings) {
      throw new HttpError(409, "the safety check returned warnings; acknowledge them to continue", { report });
    }
  }

  /**
   * Looks at the migrations a forward deploy would apply. A destructive one cannot be undone by a
   * later rollback, so the operator must acknowledge it first. Returns what is applied now.
   */
  async function gateDeploy(req: StartRequest, env: Environment, commit: string): Promise<string[]> {
    const dbUrl = deps.checkDeps.databaseUrl(env.databaseEnvVar);
    if (!dbUrl) throw new HttpError(500, `database URL for ${env.name} is not configured`);
    const migrationsPath = `${deps.checkDeps.appDir}/prisma/migrations`;

    const applied = await readAppliedMigrations(dbUrl);
    const target = await deps.git.listMigrations(commit, migrationsPath);
    const appliedSet = new Set(applied);
    const targetSet = new Set(target);
    const pending = target.filter((m) => !appliedSet.has(m));

    // A "deploy" of a commit that lacks migrations the database already has is a rollback in
    // effect. It gets the same safety check, so choosing Deploy instead of Roll back cannot
    // bypass it.
    if (applied.some((m) => !targetSet.has(m))) await gateRollback(req, env, commit);

    const findings: Finding[] = [];
    for (const migration of pending) {
      let sql: string;
      try {
        sql = await deps.git.readFile(commit, `${migrationsPath}/${migration}/migration.sql`);
      } catch {
        findings.push({ severity: "warn", migration, statement: "", reason: "migration SQL cannot be read, so its safety cannot be verified" });
        continue;
      }
      for (const f of analyzeSql(migration, sql)) {
        findings.push({ ...f, severity: "warn", reason: `${f.reason}; a later rollback past this migration will be blocked` });
      }
    }

    if (findings.length > 0 && !req.acknowledgeWarnings) {
      throw new HttpError(409, "this release changes the database in a way a rollback cannot undo; acknowledge to continue", {
        report: { decision: "warn", findings, aheadMigrations: [], pendingMigrations: pending },
      });
    }
    return applied;
  }

  /** After a failed release: tells the operator which database changes the old code cannot undo. */
  async function leftoverNote(env: Environment, appliedBefore: string[]): Promise<Step | null> {
    try {
      const dbUrl = deps.checkDeps.databaseUrl(env.databaseEnvVar);
      if (!dbUrl) return null;
      const before = new Set(appliedBefore);
      const appliedNow = (await readAppliedMigrations(dbUrl)).filter((m) => !before.has(m));
      if (appliedNow.length === 0) return null;
      return {
        at: new Date().toISOString(),
        ok: false,
        message: `Note: the failed release changed the database (${appliedNow.join(", ")}). The restored version does not undo that.`,
      };
    } catch {
      return null;
    }
  }

  async function execute(deployment: Deployment, env: Environment, req: StartRequest, appliedBefore?: string[]): Promise<void> {
    const startedAt = deployment.startedAt.getTime();
    let steps: Step[] = [];
    try {
      const result = await runDeploy({
        environment: env.name,
        targetSha: deployment.commitSha,
        previousSha: deployment.previousCommit,
        buildIfMissing: req.kind === "deploy",
        ports: deps.ports,
        onStep: async (s) => {
          steps = s;
          await prisma.deployment.update({ where: { id: deployment.id }, data: { detail: toJson({ steps: s }) } });
        },
      });
      steps = result.steps;
      if (result.outcome !== "succeeded" && deployment.previousCommit && appliedBefore) {
        const note = await leftoverNote(env, appliedBefore);
        if (note) steps = [...steps, note];
      }
      await finish(deployment, env, req, STATUS_FOR[result.outcome], steps, startedAt);
    } catch (err) {
      // runDeploy reports expected failures as steps. This covers unexpected ones (database down, etc.).
      const message = err instanceof Error ? err.message : String(err);
      steps = [...steps, { at: new Date().toISOString(), message: `Unexpected error: ${message}`, ok: false }];
      await finish(deployment, env, req, "failed", steps, startedAt).catch((e) => console.error("could not record failure", e));
    }
  }

  async function finish(
    deployment: Deployment,
    env: Environment,
    req: StartRequest,
    status: "succeeded" | "reverted" | "failed",
    steps: Step[],
    startedAt: number,
  ): Promise<void> {
    const finishedAt = new Date();
    await prisma.$transaction([
      prisma.deployment.update({
        where: { id: deployment.id },
        data: { status, finishedAt, detail: toJson({ steps }) },
      }),
      ...(status === "succeeded"
        ? [prisma.environment.update({ where: { name: env.name }, data: { currentCommit: deployment.commitSha } })]
        : []),
    ]);
    await writeAudit({
      actor: req.actor,
      action: `${req.kind}.finish`,
      environment: env.name,
      commitSha: deployment.commitSha,
      result: status === "succeeded" ? "ok" : "error",
      detail: toJson({ deploymentId: deployment.id, status, seconds: Math.round((finishedAt.getTime() - startedAt) / 100) / 10 }),
    });
  }

  return {
    start,
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
    async recoverInterrupted() {
      const stuck = await prisma.deployment.findMany({ where: { status: "in_progress" } });
      for (const d of stuck) {
        const steps = ((d.detail as { steps?: Step[] } | null)?.steps ?? []).concat({
          at: new Date().toISOString(),
          message: "The server stopped while this was running; check the environment manually",
          ok: false,
        });
        await prisma.deployment.update({
          where: { id: d.id },
          data: { status: "failed", finishedAt: new Date(), detail: toJson({ steps }) },
        });
        await writeAudit({
          actor: "system",
          action: `${d.kind}.finish`,
          environment: d.environment,
          commitSha: d.commitSha,
          result: "error",
          detail: toJson({ deploymentId: d.id, status: "failed", reason: "interrupted" }),
        });
      }
      return stuck.length;
    },
  };
}
