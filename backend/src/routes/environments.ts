import { Router } from "express";
import type { LiveStatus } from "@capston/rollback-core";
import { prisma } from "../lib/prisma.js";
import { asyncHandler } from "../lib/async-handler.js";
import { requireAuth } from "../middleware/auth.js";
import type { Config } from "../config.js";

export function environmentsRouter(
  config: Pick<Config, "SESSION_SECRET">,
  liveStatus: (healthUrl: string) => Promise<LiveStatus>,
): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));

  router.get(
    "/",
    asyncHandler(async (_req, res) => {
      const envs = await prisma.environment.findMany({ orderBy: { name: "asc" } });
      const result = await Promise.all(
        envs.map(async (env) => {
          const live = await liveStatus(env.healthUrl);
          const last = await prisma.deployment.findFirst({
            where: { environment: env.name },
            orderBy: { startedAt: "desc" },
            select: { id: true, status: true, kind: true, startedAt: true },
          });
          return {
            name: env.name,
            description: env.description,
            protected: env.protected,
            currentCommit: env.currentCommit,
            // What the running container reports, which can differ from the recorded commit.
            liveCommit: live.commit,
            healthy: live.healthy,
            lastDeployment: last,
          };
        }),
      );
      res.json(result);
    }),
  );

  router.get(
    "/:name/deployments",
    asyncHandler(async (req, res) => {
      const deployments = await prisma.deployment.findMany({
        where: { environment: req.params.name },
        orderBy: { startedAt: "desc" },
        take: 50,
      });
      res.json(deployments);
    }),
  );

  // Commits that were deployed successfully here before, newest first, excluding the running one.
  router.get(
    "/:name/candidates",
    asyncHandler(async (req, res) => {
      const env = await prisma.environment.findUnique({ where: { name: req.params.name } });
      if (!env) {
        res.status(404).json({ error: "unknown environment" });
        return;
      }
      const rows = await prisma.deployment.findMany({
        where: { environment: env.name, status: "succeeded", NOT: { commitSha: env.currentCommit ?? "" } },
        orderBy: { startedAt: "desc" },
        select: { commitSha: true, startedAt: true },
        take: 200,
      });
      const seen = new Set<string>();
      res.json(rows.filter((r) => (seen.has(r.commitSha) ? false : (seen.add(r.commitSha), true))));
    }),
  );

  return router;
}
