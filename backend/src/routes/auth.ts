import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { SESSION_COOKIE, SESSION_MAX_AGE_MS, signSession, verifyPassword } from "../lib/auth.js";
import { writeAudit } from "../lib/audit.js";
import { requireAuth } from "../middleware/auth.js";
import type { Config } from "../config.js";

const loginBody = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200) });

export function authRouter(config: Pick<Config, "SESSION_SECRET" | "COOKIE_SECURE">): Router {
  const router = Router();

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    // Only failed attempts count, so normal use never locks anyone out.
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "too many login attempts, try again later" },
  });

  const cookieOptions = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: config.COOKIE_SECURE,
    maxAge: SESSION_MAX_AGE_MS,
    path: "/",
  };

  router.post("/login", loginLimiter, async (req, res) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "username and password are required" });
      return;
    }
    const { username, password } = parsed.data;
    const user = await prisma.user.findUnique({ where: { username } });
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;

    if (!user || !ok) {
      await writeAudit({ actor: username, action: "auth.login", result: "denied" });
      res.status(401).json({ error: "invalid username or password" });
      return;
    }

    const role = user.role;
    res.cookie(SESSION_COOKIE, signSession({ username, role }, config.SESSION_SECRET), cookieOptions);
    await writeAudit({ actor: username, action: "auth.login", result: "ok" });
    res.json({ username, role });
  });

  router.post("/logout", (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { ...cookieOptions, maxAge: undefined });
    res.status(204).end();
  });

  router.get("/me", requireAuth(config.SESSION_SECRET), (req, res) => {
    res.json(req.user);
  });

  return router;
}
