import { Router } from "express";
import { prisma } from "../lib/prisma.js";
import { asyncHandler } from "../lib/async-handler.js";
import { requireAuth } from "../middleware/auth.js";
import type { Config } from "../config.js";

export function auditRouter(config: Pick<Config, "SESSION_SECRET">): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));
  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const limit = Math.min(Number(req.query.limit) || 100, 500);
      res.json(await prisma.auditLog.findMany({ orderBy: { timestamp: "desc" }, take: limit }));
    }),
  );
  return router;
}
