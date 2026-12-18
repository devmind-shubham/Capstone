import { execFile } from "node:child_process";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeployPorts } from "./orchestrate.js";
import { waitForHealthy } from "./health.js";

/** Image tags are the full commit id, so a tag always means exactly one commit. */
export const FULL_SHA = /^[0-9a-f]{40}$/;

export interface DockerConfig {
  /** Command prefix, e.g. ["docker"] or ["sudo", "-n", "-u", "me", "docker"]. */
  command: string[];
  composeFile: string;
  /** Static env files for Compose, e.g. the repository .env with database passwords. */
  envFiles: string[];
  /** Generated file that records which commit each environment should run. */
  stateFile: string;
  projectName: string;
  imageName: string;
  repoDir: string;
  /** Folder of the sample app inside the repository, e.g. "app". */
  appDir: string;
  /** Environment name -> Compose service and the variable that holds its image tag. */
  environments: Record<string, { service: string; tagVar: string }>;
  buildTimeoutMs?: number;
}

interface RunOptions {
  timeoutMs?: number;
}

function run(command: string[], args: string[], opts: RunOptions = {}): Promise<string> {
  const [bin, ...prefix] = command;
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...prefix, ...args],
      { timeout: opts.timeoutMs ?? 120_000, maxBuffer: 20 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || err.message).toString().trim();
          reject(new Error(detail.slice(-1500)));
        } else {
          resolve(stdout.toString());
        }
      },
    );
  });
}

function assertSha(sha: string): void {
  if (!FULL_SHA.test(sha)) throw new Error("expected a full 40-character commit id");
}

export interface DockerPorts {
  imageExists(sha: string): Promise<boolean>;
  buildImage(sha: string): Promise<void>;
  start(environment: string, sha: string): Promise<void>;
}

export function createDockerPorts(cfg: DockerConfig): DockerPorts {
  const imageRef = (sha: string) => `${cfg.imageName}:${sha}`;

  // The state file is shared by all environments, so writes are serialized.
  let stateLock: Promise<void> = Promise.resolve();
  const updateState = (tagVar: string, sha: string) => {
    const next = stateLock.then(async () => {
      let existing = "";
      try {
        existing = await readFile(cfg.stateFile, "utf8");
      } catch {
        existing = "";
      }
      const lines = existing.split("\n").filter((l) => l.length > 0 && !l.startsWith(`${tagVar}=`));
      lines.push(`${tagVar}=${sha}`);
      const tmp = `${cfg.stateFile}.${process.pid}.tmp`;
      await writeFile(tmp, lines.join("\n") + "\n", { mode: 0o600 });
      await rename(tmp, cfg.stateFile);
    });
    stateLock = next.catch(() => undefined);
    return next;
  };

  return {
    async imageExists(sha) {
      assertSha(sha);
      try {
        await run(cfg.command, ["image", "inspect", imageRef(sha)]);
        return true;
      } catch (err) {
        if (/no such image/i.test(err instanceof Error ? err.message : "")) return false;
        throw err;
      }
    },

    async buildImage(sha) {
      assertSha(sha);
      const dir = await mkdtemp(join(tmpdir(), "rollback-build-"));
      try {
        // Build from the exact files in that commit, not from the working tree.
        const tarball = join(dir, "source.tar");
        await run(["git"], ["-C", cfg.repoDir, "archive", "--format=tar", "-o", tarball, sha, cfg.appDir]);
        await run(["tar"], ["-xf", tarball, "-C", dir]);
        await run(
          cfg.command,
          [
            "build",
            "-t",
            imageRef(sha),
            "--build-arg",
            `APP_VERSION=${sha.slice(0, 7)}`,
            "--build-arg",
            `GIT_SHA=${sha}`,
            join(dir, cfg.appDir),
          ],
          { timeoutMs: cfg.buildTimeoutMs ?? 600_000 },
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },

    async start(environment, sha) {
      assertSha(sha);
      const target = cfg.environments[environment];
      if (!target) throw new Error(`unknown environment: ${environment}`);
      await updateState(target.tagVar, sha);
      await run(cfg.command, [
        "compose",
        "-p",
        cfg.projectName,
        "-f",
        cfg.composeFile,
        ...cfg.envFiles.flatMap((f) => ["--env-file", f]),
        "--env-file",
        cfg.stateFile,
        "up",
        "-d",
        "--no-deps",
        target.service,
      ]);
    },
  };
}

export interface HealthConfig {
  /** Environment name -> health URL. */
  healthUrls: Record<string, string>;
  timeoutMs: number;
  intervalMs: number;
  stablePasses: number;
}

/** Combines the Docker adapter with health polling into the ports the orchestration uses. */
export function createDeployPorts(docker: DockerPorts, health: HealthConfig): DeployPorts {
  return {
    ...docker,
    async waitHealthy(environment, sha) {
      const healthUrl = health.healthUrls[environment];
      if (!healthUrl) return { healthy: false, reason: `no health URL configured for ${environment}` };
      return waitForHealthy({
        healthUrl,
        expectedCommit: sha,
        timeoutMs: health.timeoutMs,
        intervalMs: health.intervalMs,
        stablePasses: health.stablePasses,
      });
    },
  };
}

