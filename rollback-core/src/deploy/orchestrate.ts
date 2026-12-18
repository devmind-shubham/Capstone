export interface HealthResult {
  healthy: boolean;
  /** Human-readable reason, shown in the step log when unhealthy. */
  reason: string;
}

/** Everything the orchestration needs from the outside world. Faked in unit tests. */
export interface DeployPorts {
  imageExists(sha: string): Promise<boolean>;
  buildImage(sha: string): Promise<void>;
  /** Makes the environment run the image for `sha`. */
  start(environment: string, sha: string): Promise<void>;
  /** Waits until the environment reports `sha` and stays healthy, or gives up. */
  waitHealthy(environment: string, sha: string): Promise<HealthResult>;
}

export interface Step {
  at: string;
  message: string;
  ok: boolean;
}

export type DeployOutcome = "succeeded" | "reverted" | "failed";

export interface DeployResult {
  outcome: DeployOutcome;
  steps: Step[];
}

export interface DeployInput {
  environment: string;
  targetSha: string;
  /** Version running now. Used to revert when the target is unhealthy. */
  previousSha: string | null;
  /** Forward deploys build a missing image; rollbacks must use an existing one. */
  buildIfMissing: boolean;
  ports: DeployPorts;
  /** Called after every step so the caller can persist progress. */
  onStep?: (steps: Step[]) => void | Promise<void>;
}

const short = (sha: string) => sha.slice(0, 7);
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Switches an environment to `targetSha`, checks it is healthy, and puts the
 * previous version back if it is not.
 *
 * Outcomes:
 *  - succeeded: target is running and healthy.
 *  - reverted:  target was unhealthy; the previous version is running again.
 *  - failed:    nothing healthy is guaranteed; a person must look at the environment.
 *
 * It never throws for expected failures; every problem becomes a failed step.
 */
export async function runDeploy(input: DeployInput): Promise<DeployResult> {
  const { environment, targetSha, previousSha, ports } = input;
  const steps: Step[] = [];

  const log = async (message: string, ok = true) => {
    steps.push({ at: new Date().toISOString(), message, ok });
    await input.onStep?.([...steps]);
  };
  const done = (outcome: DeployOutcome): DeployResult => ({ outcome, steps });

  // 1. Image
  try {
    if (await ports.imageExists(targetSha)) {
      await log(`Image for ${short(targetSha)} found`);
    } else if (input.buildIfMissing) {
      await log(`Building image for ${short(targetSha)}`);
      await ports.buildImage(targetSha);
      await log("Image built");
    } else {
      await log(`Image for ${short(targetSha)} is not available; rollback needs a previously built image`, false);
      return done("failed");
    }
  } catch (err) {
    await log(`Image step failed: ${messageOf(err)}`, false);
    return done("failed");
  }

  // 2. Start target and wait for health
  let targetHealthy = false;
  try {
    await log(`Starting ${short(targetSha)} in ${environment}`);
    await ports.start(environment, targetSha);
    const health = await ports.waitHealthy(environment, targetSha);
    targetHealthy = health.healthy;
    await log(health.healthy ? "Health checks passed" : `Health checks failed: ${health.reason}`, health.healthy);
  } catch (err) {
    await log(`Start failed: ${messageOf(err)}`, false);
  }
  if (targetHealthy) return done("succeeded");

  // 3. Revert
  if (!previousSha || previousSha === targetSha) {
    await log("No earlier version to return to; the environment needs manual attention", false);
    return done("failed");
  }

  try {
    await log(`Reverting to ${short(previousSha)}`);
    await ports.start(environment, previousSha);
    const back = await ports.waitHealthy(environment, previousSha);
    if (back.healthy) {
      await log(`Reverted: ${short(previousSha)} is running and healthy`);
      return done("reverted");
    }
    await log(`Revert did not recover the environment: ${back.reason}`, false);
  } catch (err) {
    await log(`Revert failed: ${messageOf(err)}`, false);
  }
  return done("failed");
}
