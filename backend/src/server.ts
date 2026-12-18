import "./lib/load-env.js";
import { resolve } from "node:path";
import { createDeployPorts, createDockerPorts, readLiveStatus } from "@capston/rollback-core";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { prisma } from "./lib/prisma.js";
import { createGitSource } from "./lib/git.js";
import { createDeploymentService } from "./services/deployment-service.js";
import type { CheckDeps } from "./services/rollback-check.js";

const config = loadConfig();

const projectRoot = resolve(config.PROJECT_ROOT);
const repoDir = resolve(config.REPO_DIR);
const git = createGitSource(repoDir);

const dbUrls: Record<string, string | undefined> = {
  STAGING_DATABASE_URL: config.STAGING_DATABASE_URL,
  PROD_DATABASE_URL: config.PROD_DATABASE_URL,
};

// Each environment maps to the Compose service "<name>-app" and the tag variable "<NAME>_TAG".
const environments = await prisma.environment.findMany();
const docker = createDockerPorts({
  command: config.DOCKER_COMMAND.split(/\s+/).filter(Boolean),
  composeFile: resolve(projectRoot, "envs/docker-compose.yml"),
  envFiles: [resolve(projectRoot, ".env")],
  stateFile: resolve(projectRoot, "envs/.deploy-state.env"),
  projectName: "rollback-envs",
  imageName: "sample-app",
  repoDir,
  appDir: config.APP_DIR,
  environments: Object.fromEntries(
    environments.map((e) => [e.name, { service: `${e.name}-app`, tagVar: `${e.name.toUpperCase()}_TAG` }]),
  ),
});
const ports = createDeployPorts(docker, {
  healthUrls: Object.fromEntries(environments.map((e) => [e.name, e.healthUrl])),
  timeoutMs: config.HEALTH_TIMEOUT_MS,
  intervalMs: config.HEALTH_INTERVAL_MS,
  stablePasses: config.HEALTH_STABLE_PASSES,
});

const check: CheckDeps = {
  findEnvironment: (name) => prisma.environment.findUnique({ where: { name } }),
  git,
  databaseUrl: (envVar) => dbUrls[envVar],
  appDir: config.APP_DIR,
  imageExists: (sha) => docker.imageExists(sha),
  deployedCommits: async (environment) => {
    const rows = await prisma.deployment.findMany({
      where: { environment, status: "succeeded" },
      orderBy: { startedAt: "desc" },
      select: { commitSha: true },
    });
    return [...new Set(rows.map((r) => r.commitSha))];
  },
  attemptedCommits: async (environment) => {
    const rows = await prisma.deployment.findMany({
      where: { environment },
      orderBy: { startedAt: "desc" },
      select: { commitSha: true },
    });
    return [...new Set(rows.map((r) => r.commitSha))];
  },
};

const deployments = createDeploymentService({ checkDeps: check, git, ports });
const interrupted = await deployments.recoverInterrupted();
if (interrupted > 0) console.warn(`marked ${interrupted} interrupted deployment(s) as failed`);

const app = createApp(config, { check, deployments, liveStatus: (url) => readLiveStatus(url) });

const server = app.listen(config.PORT, () => {
  console.log(`rollback API listening on http://localhost:${config.PORT}`);
});

const shutdown = async () => {
  server.close();
  await deployments.idle();
  await prisma.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
