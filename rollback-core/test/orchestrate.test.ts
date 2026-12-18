import { describe, expect, it, vi } from "vitest";
import { runDeploy, waitForHealthy, type DeployPorts } from "../src/index.js";

const NEW = "a".repeat(40);
const OLD = "b".repeat(40);

function ports(overrides: Partial<DeployPorts> = {}): DeployPorts & { started: string[] } {
  const started: string[] = [];
  return {
    started,
    imageExists: async () => true,
    buildImage: async () => {},
    start: async (_env, sha) => {
      started.push(sha);
    },
    waitHealthy: async () => ({ healthy: true, reason: "ok" }),
    ...overrides,
  };
}

describe("runDeploy", () => {
  it("succeeds when the target is healthy", async () => {
    const p = ports();
    const r = await runDeploy({ environment: "staging", targetSha: NEW, previousSha: OLD, buildIfMissing: false, ports: p });
    expect(r.outcome).toBe("succeeded");
    expect(p.started).toEqual([NEW]);
  });

  it("reverts to the previous version when the target is unhealthy", async () => {
    const p = ports({
      waitHealthy: async (_e, sha) => (sha === NEW ? { healthy: false, reason: "503" } : { healthy: true, reason: "ok" }),
    });
    const r = await runDeploy({ environment: "staging", targetSha: NEW, previousSha: OLD, buildIfMissing: false, ports: p });
    expect(r.outcome).toBe("reverted");
    expect(p.started).toEqual([NEW, OLD]);
    expect(r.steps.some((s) => !s.ok && /Health checks failed/.test(s.message))).toBe(true);
  });

  it("reports failed when the revert is also unhealthy", async () => {
    const p = ports({ waitHealthy: async () => ({ healthy: false, reason: "down" }) });
    const r = await runDeploy({ environment: "prod", targetSha: NEW, previousSha: OLD, buildIfMissing: false, ports: p });
    expect(r.outcome).toBe("failed");
    expect(r.steps.at(-1)?.ok).toBe(false);
  });

  it("fails without reverting when there is no earlier version", async () => {
    const p = ports({ waitHealthy: async () => ({ healthy: false, reason: "down" }) });
    const r = await runDeploy({ environment: "prod", targetSha: NEW, previousSha: null, buildIfMissing: false, ports: p });
    expect(r.outcome).toBe("failed");
    expect(p.started).toEqual([NEW]);
  });

  it("treats a start error as unhealthy and reverts", async () => {
    let calls = 0;
    const p = ports({
      start: async (_e, sha) => {
        calls += 1;
        if (sha === NEW) throw new Error("compose failed");
      },
    });
    const r = await runDeploy({ environment: "staging", targetSha: NEW, previousSha: OLD, buildIfMissing: false, ports: p });
    expect(r.outcome).toBe("reverted");
    expect(calls).toBe(2);
  });

  it("refuses a rollback when the image does not exist and building is not allowed", async () => {
    const p = ports({ imageExists: async () => false });
    const r = await runDeploy({ environment: "prod", targetSha: OLD, previousSha: NEW, buildIfMissing: false, ports: p });
    expect(r.outcome).toBe("failed");
    expect(p.started).toEqual([]);
  });

  it("builds a missing image for a forward deploy", async () => {
    const build = vi.fn(async () => {});
    const p = ports({ imageExists: async () => false, buildImage: build });
    const r = await runDeploy({ environment: "staging", targetSha: NEW, previousSha: OLD, buildIfMissing: true, ports: p });
    expect(r.outcome).toBe("succeeded");
    expect(build).toHaveBeenCalledOnce();
  });

  it("fails and leaves the environment untouched when the build fails", async () => {
    const p = ports({
      imageExists: async () => false,
      buildImage: async () => {
        throw new Error("npm install failed");
      },
    });
    const r = await runDeploy({ environment: "staging", targetSha: NEW, previousSha: OLD, buildIfMissing: true, ports: p });
    expect(r.outcome).toBe("failed");
    expect(p.started).toEqual([]);
  });

  it("reports every step to the progress callback", async () => {
    const seen: number[] = [];
    await runDeploy({
      environment: "staging",
      targetSha: NEW,
      previousSha: OLD,
      buildIfMissing: false,
      ports: ports(),
      onStep: (steps) => {
        seen.push(steps.length);
      },
    });
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.length).toBeGreaterThan(2);
  });
});

describe("waitForHealthy", () => {
  const reply = (health: number, commit: string): typeof fetch =>
    (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/version")) return new Response(JSON.stringify({ commit }), { status: 200 });
      return new Response("{}", { status: health });
    }) as typeof fetch;

  const base = { healthUrl: "http://x/health", expectedCommit: NEW, timeoutMs: 300, intervalMs: 10, stablePasses: 3 };

  it("is healthy after the required number of good answers", async () => {
    const r = await waitForHealthy({ ...base, fetchImpl: reply(200, NEW) });
    expect(r.healthy).toBe(true);
  });

  it("is unhealthy when the endpoint answers 503", async () => {
    const r = await waitForHealthy({ ...base, fetchImpl: reply(503, NEW) });
    expect(r.healthy).toBe(false);
    expect(r.reason).toMatch(/not answering/);
  });

  it("is unhealthy when a different commit is running", async () => {
    const r = await waitForHealthy({ ...base, fetchImpl: reply(200, OLD) });
    expect(r.healthy).toBe(false);
    expect(r.reason).toMatch(/running commit/);
  });

  it("does not count an app that answers once and then fails", async () => {
    let n = 0;
    const flaky = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/version")) return new Response(JSON.stringify({ commit: NEW }), { status: 200 });
      n += 1;
      return new Response("{}", { status: n === 1 ? 200 : 503 });
    }) as typeof fetch;
    const r = await waitForHealthy({ ...base, fetchImpl: flaky });
    expect(r.healthy).toBe(false);
  });
});
