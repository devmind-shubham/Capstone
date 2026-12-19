import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import type { LiveStatus } from "@capston/rollback-core";
import type { Config } from "./config.js";
import type { CheckDeps } from "./services/rollback-check.js";
import { HttpError } from "./services/rollback-check.js";
import type { DeploymentService } from "./services/deployment-service.js";
import { authRouter } from "./routes/auth.js";
import { environmentsRouter } from "./routes/environments.js";
import { createGithubService, toHttpError, type ClientFactory, type GithubService } from "./services/github-service.js";
import { githubRouter, prRollbacksRouter } from "./routes/github.js";
import { auditRouter, deploymentsRouter, rollbacksRouter } from "./routes/rollbacks.js";

export interface AppDeps {
  check: CheckDeps;
  deployments: DeploymentService;
  liveStatus: (healthUrl: string) => Promise<LiveStatus>;
  /** Tests pass a fake. By default the real GitHub API at GITHUB_API_URL is used. */
  github?: GithubService;
  githubClientFactory?: ClientFactory;
}

export function createApp(config: Config, deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.use("/api/auth", authRouter(config));
  app.use("/api/environments", environmentsRouter(config, deps.liveStatus));
  app.use("/api/rollbacks", rollbacksRouter(config, deps.check, deps.deployments));
  app.use("/api/deployments", deploymentsRouter(config, deps.deployments));
  const github = deps.github ?? createGithubService(config, deps.githubClientFactory);
  app.use("/api/github", githubRouter(config, github));
  app.use("/api/pr-rollbacks", prRollbacksRouter(config, github));
  app.use("/api/audit", auditRouter(config));

  app.use((_req, res) => res.status(404).json({ error: "not found" }));

  // Central error handler: expected errors keep their status; anything else is a plain 500
  // so stack traces never reach clients.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message, ...err.body });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "internal error" });
  });

  return app;
}
