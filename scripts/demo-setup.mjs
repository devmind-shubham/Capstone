#!/usr/bin/env node
// Brings the sample environments to a known demo state through the API:
//   staging: v1 -> v2   (rolling back to v1 is safe)
//   prod:    v1 -> v2 -> v3   (rolling back past v3 is blocked: destructive migration)
// Staging never receives v3, so its rollbacks stay possible.
//
// Requires: the API running, the demo repository (scripts/create-demo-repo.sh),
// and SEED_OPERATOR_PASSWORD in the environment.
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Pick up passwords from the project's .env; variables already in the environment win.
try {
  process.loadEnvFile(resolve(dirname(fileURLToPath(import.meta.url)), "../.env"));
} catch {
  // No .env file: rely on the process environment.
}

const API = process.env.API_URL ?? "http://localhost:4000";
// Resolved from this file, not the working directory (REPO_DIR in .env is relative to backend/).
const REPO = resolve(process.env.DEMO_REPO_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), "../demo-repo"));
const PASSWORD = process.env.SEED_OPERATOR_PASSWORD;
if (!PASSWORD) {
  console.error("error: set SEED_OPERATOR_PASSWORD in .env");
  process.exit(1);
}

const tag = (name) => {
  try {
    return execFileSync("git", ["-C", REPO, "rev-parse", `${name}^{commit}`], { encoding: "utf8" }).trim();
  } catch {
    console.error(`error: tag ${name} not found in ${REPO}; run scripts/create-demo-repo.sh`);
    process.exit(1);
  }
};
const [v1, v2, v3] = [tag("v1"), tag("v2"), tag("v3")];

let cookie = "";
async function call(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function waitFor(id) {
  for (;;) {
    const { json } = await call("GET", `/api/deployments/${id}`);
    if (json.status !== "in_progress") return json;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function deploy(environment, sha, label, acknowledgeWarnings = false) {
  const envs = (await call("GET", "/api/environments")).json;
  const env = envs.find((e) => e.name === environment);
  if (env?.currentCommit === sha) {
    console.log(`${environment}: already at ${label}`);
    return;
  }
  process.stdout.write(`${environment}: deploying ${label} ... `);
  const started = await call("POST", "/api/deployments", { environment, commit: sha, confirm: environment, acknowledgeWarnings });
  if (started.status !== 202) {
    console.log(`refused (${started.status}) ${started.json.error}`);
    process.exit(1);
  }
  const result = await waitFor(started.json.id);
  console.log(result.status);
  if (result.status !== "succeeded") process.exit(1);
}

const login = await call("POST", "/api/auth/login", { username: "operator", password: PASSWORD });
if (login.status !== 200) {
  console.error(`login failed (${login.status}): ${login.json.error}`);
  process.exit(1);
}

// Each environment moves forward through its versions. Anything already behind the current
// version is skipped; if an environment is ahead of the plan, the safety check refuses to go back
// and the script says so (run `npm run demo:reset` to start over).
async function bringTo(environment, versions) {
  const [last] = versions.slice(-1);
  const envs = (await call("GET", "/api/environments")).json;
  if (envs.find((e) => e.name === environment)?.currentCommit === last.sha) {
    console.log(`${environment}: already at ${last.label}`);
    return;
  }
  const history = (await call("GET", `/api/environments/${environment}/deployments`)).json;
  const deployed = new Set(history.filter((d) => d.status === "succeeded").map((d) => d.commitSha));
  for (const v of versions) {
    // v3 drops a column; acknowledging is what makes later rollbacks past it blocked.
    if (v.sha !== last.sha && deployed.has(v.sha) && environment !== "staging") continue;
    await deploy(environment, v.sha, v.label, v.label === "v3");
  }
}

await bringTo("staging", [{ sha: v1, label: "v1" }, { sha: v2, label: "v2" }]);
await bringTo("prod", [{ sha: v1, label: "v1" }, { sha: v2, label: "v2" }, { sha: v3, label: "v3" }]);
console.log("\nDemo state ready. Commits:");
console.log(`  v1 ${v1}\n  v2 ${v2}\n  v3 ${v3}`);
