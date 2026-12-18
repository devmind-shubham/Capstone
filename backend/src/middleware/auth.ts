import type { NextFunction, Request, Response } from "express";
import { SESSION_COOKIE, verifySession, type Role, type SessionUser } from "../lib/auth.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: SessionUser;
  }
}

const ROLE_RANK: Record<Role, number> = { viewer: 1, operator: 2 };

export function requireAuth(secret: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const token: string | undefined = req.cookies?.[SESSION_COOKIE];
    const user = token ? verifySession(token, secret) : null;
    if (!user) {
      res.status(401).json({ error: "not logged in" });
      return;
    }
    req.user = user;
    next();
  };
}

/** Enforced on the server. The frontend hiding a button is not a security control. */
export function requireRole(role: Role) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || ROLE_RANK[req.user.role] < ROLE_RANK[role]) {
      res.status(403).json({ error: `requires role ${role}` });
      return;
    }
    next();
  };
}
