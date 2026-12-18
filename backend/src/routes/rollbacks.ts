import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { asyncHandler } from "../lib/async-handler.js";
import { writeAudit } from "../lib/audit.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { runRollbackCheck, type CheckDeps } from "../services/rollback-check.js";
import type { DeploymentService } from "../services/deployment-service.js";
import type { Config } from "../config.js";

const commitField = z.string().regex(/^[0-9a-f]{7,40}$/, "commit must be 7-40 lowercase hex characters");

const checkBody = z.object({
  environment: z.string().min(1).max(64),
  commit: commitField,
});

const rollbackBody = checkBody.extend({
  confirm: z.string().max(64).optional(),
  acknowledgeWarnings: z.boolean().optional(),
});

const BAD_BODY = "environment and a commit id (7-40 lowercase hex chars) are required";

export function rollbacksRouter(
  config: Pick<Config, "SESSION_SECRET">,
  checkDeps: CheckDeps,
  deployments: DeploymentService,
): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));
  router.use(requireRole("operator"));

  // Check only. Changes nothing.
  router.post(
    "/check",
    asyncHandler(async (req, res) => {
      const parsed = checkBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: BAD_BODY });
        return;
      }
      const { environment, commit } = parsed.data;
      const result = await runRollbackCheck(checkDeps, environment, commit);
      await writeAudit({
        actor: req.user!.username,
        action: "rollback.check",
        environment,
        commitSha: result.commit,
        result: result.report.decision === "block" ? "blocked" : "ok",
        detail: JSON.parse(JSON.stringify({ decision: result.report.decision, findings: result.report.findings })),
      });
      res.json(result);
    }),
  );

  // Runs the safety check again, then rolls back in the background. Poll GET /api/deployments/:id.
  router.post(
    "/",
    asyncHandler(async (req, res) => {
      const parsed = rollbackBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: BAD_BODY });
        return;
      }
      const deployment = await deployments.start({ kind: "rollback", ...parsed.data, actor: req.user!.username });
      res.status(202).json(deployment);
    }),
  );

  return router;
}

const deployBody = z.object({
  environment: z.string().min(1).max(64),
  commit: commitField,
  confirm: z.string().max(64).optional(),
  acknowledgeWarnings: z.boolean().optional(),
});

export function deploymentsRouter(config: Pick<Config, "SESSION_SECRET">, deployments: DeploymentService): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));

  // Deploy a commit (builds its image first). Operators only.
  router.post(
    "/",
    requireRole("operator"),
    asyncHandler(async (req, res) => {
      const parsed = deployBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: BAD_BODY });
        return;
      }
      const deployment = await deployments.start({ kind: "deploy", ...parsed.data, actor: req.user!.username });
      res.status(202).json(deployment);
    }),
  );

  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) {
        res.status(400).json({ error: "invalid deployment id" });
        return;
      }
      const deployment = await prisma.deployment.findUnique({ where: { id } });
      if (!deployment) {
        res.status(404).json({ error: "deployment not found" });
        return;
      }
      res.json(deployment);
    }),
  );

  return router;
}

export function auditRouter(config: Pick<Config, "SESSION_SECRET">): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const limit = Math.min(Number(req.query.limit) || 100, 500);
      const entries = await prisma.auditLog.findMany({ orderBy: { timestamp: "desc" }, take: limit });
      res.json(entries);
    }),
  );
  return router;
}
