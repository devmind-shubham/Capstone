import type { HealthResult } from "./orchestrate.js";

export interface HealthOptions {
  /** URL of the health endpoint, e.g. http://localhost:3101/health. */
  healthUrl: string;
  /** Commit the environment must report on /version. */
  expectedCommit: string;
  timeoutMs: number;
  intervalMs: number;
  /** Consecutive healthy answers required before the version counts as healthy. */
  stablePasses: number;
  fetchImpl?: typeof fetch;
}

const REQUEST_TIMEOUT_MS = 2000;

export interface LiveStatus {
  healthy: boolean;
  commit: string | null;
}

/** One-shot read of what an environment reports right now. Never throws. */
export async function readLiveStatus(healthUrl: string, fetchImpl: typeof fetch = fetch): Promise<LiveStatus> {
  let healthy = false;
  let commit: string | null = null;
  try {
    const res = await fetchImpl(healthUrl, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    healthy = res.ok;
  } catch {
    healthy = false;
  }
  try {
    const res = await fetchImpl(new URL("/version", healthUrl), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (res.ok) {
      const body = (await res.json()) as { commit?: unknown };
      commit = typeof body.commit === "string" ? body.commit : null;
    }
  } catch {
    commit = null;
  }
  return { healthy, commit };
}

/**
 * Polls until the environment reports the expected commit and answers healthy
 * `stablePasses` times in a row. A single early success is not enough: an app
 * that answers once and then crashes must still count as unhealthy.
 */
export async function waitForHealthy(opts: HealthOptions): Promise<HealthResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const deadline = Date.now() + opts.timeoutMs;
  let passes = 0;
  let lastReason = "no response yet";

  while (Date.now() < deadline) {
    const status = await readLiveStatus(opts.healthUrl, fetchImpl);
    if (!status.healthy) {
      passes = 0;
      lastReason = "health endpoint is not answering OK";
    } else if (status.commit !== opts.expectedCommit) {
      passes = 0;
      lastReason = `running commit is ${status.commit ?? "unknown"}, expected ${opts.expectedCommit.slice(0, 7)}`;
    } else {
      passes += 1;
      if (passes >= opts.stablePasses) return { healthy: true, reason: "ok" };
    }
    await new Promise((r) => setTimeout(r, opts.intervalMs));
  }
  return { healthy: false, reason: `${lastReason} (waited ${Math.round(opts.timeoutMs / 1000)}s)` };
}
