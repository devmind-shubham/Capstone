import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// Drives the real stack: console, API, Docker environments, and the demo repository.
// Expected starting state (npm run demo:setup): prod at v3, staging with v1 and v2 deployed.
// The tests change staging (deploy v2, roll back to v1, try a faulty v4) but never prod, and they
// never deploy v3 to staging: that would apply the destructive migration and block rollbacks there.
const OPERATOR_PW = process.env.SEED_OPERATOR_PASSWORD ?? "";
const VIEWER_PW = process.env.SEED_VIEWER_PASSWORD ?? "";
const REPO = resolve(process.env.DEMO_REPO_DIR ?? "demo-repo");

const tag = (name: string) => execFileSync("git", ["-C", REPO, "rev-parse", `${name}^{commit}`], { encoding: "utf8" }).trim();
const [V1, V2, V3, V4] = [tag("v1"), tag("v2"), tag("v3"), tag("v4-faulty")];
const short = (sha: string) => sha.slice(0, 7);

async function login(page: Page, username: string, password: string, expectSuccess = true) {
  await page.goto("/");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // Wait for the session cookie to be set before anything else uses the API.
  if (expectSuccess) await expect(page.getByRole("heading", { name: "Environments" })).toBeVisible();
}

/** Brings an environment to a commit through the API, using the browser's session. */
async function ensureAt(page: Page, environment: string, sha: string) {
  const envs = await (await page.request.get("/api/environments")).json();
  if (envs.find((e: { name: string }) => e.name === environment)?.currentCommit === sha) return;
  const res = await page.request.post("/api/deployments", { data: { environment, commit: sha, confirm: environment } });
  expect(res.status()).toBe(202);
  const { id } = await res.json();
  await expect
    .poll(async () => (await (await page.request.get(`/api/deployments/${id}`)).json()).status, { timeout: 120_000, intervals: [1000] })
    .toBe("succeeded");
}

const liveCommit = async (page: Page, port: number) => (await (await page.request.get(`http://localhost:${port}/version`)).json()).commit;

test.beforeAll(() => {
  if (!OPERATOR_PW || !VIEWER_PW) throw new Error("set SEED_OPERATOR_PASSWORD and SEED_VIEWER_PASSWORD");
});

test("operator sees both environments with their live version and health", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await expect(page.getByRole("heading", { name: "Environments" })).toBeVisible();
  const prod = page.getByRole("link", { name: /prod/ });
  await expect(prod).toContainText("protected");
  await expect(prod).toContainText("healthy");
  await expect(page.getByRole("link", { name: /staging/ })).toContainText("healthy");
  await page.screenshot({ path: "test-results/01-environments.png", fullPage: true });
});

test("a rollback across a destructive migration is blocked and cannot be started", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await page.getByRole("link", { name: /prod/ }).click();

  await page.getByLabel("Target commit").fill(short(V2));
  await page.getByRole("button", { name: "Run safety check" }).click();

  await expect(page.getByRole("heading", { name: "Safety check: BLOCK" })).toBeVisible();
  await expect(page.getByText("drops a column and its data")).toBeVisible();
  await expect(page.getByRole("button", { name: /Roll back to/ })).toHaveCount(0);
  await page.screenshot({ path: "test-results/02-blocked-rollback.png", fullPage: true });
});

test("production changes need the environment name typed to confirm", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await page.getByRole("link", { name: /prod/ }).click();

  await page.getByLabel("Commit to deploy").fill(short(V1));
  const deploy = page.getByRole("button", { name: "Deploy", exact: true });
  await expect(deploy).toBeDisabled();
  await page.getByLabel(/Type prod to confirm/).last().fill("pro");
  await expect(deploy).toBeDisabled();
  // Not submitted: this test must not change prod.
});

test("deploying a release with a destructive migration warns first and changes nothing", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await page.getByRole("link", { name: /staging/ }).click();

  await page.getByLabel("Commit to deploy").fill(short(V3));
  await page.getByRole("button", { name: "Deploy", exact: true }).click();

  await expect(page.getByText(/drops a column and its data; a later rollback past this migration will be blocked/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Deploy", exact: true })).toBeDisabled();
  await page.screenshot({ path: "test-results/06-destructive-deploy-warning.png", fullPage: true });
  // Not acknowledged: nothing was deployed.
  expect(await liveCommit(page, 3101)).not.toBe(V3);
});

test("a safe rollback on staging completes, is healthy, and is recorded", async ({ page }) => {
  test.setTimeout(180_000);
  await login(page, "operator", OPERATOR_PW);
  await ensureAt(page, "staging", V2);

  await page.getByRole("link", { name: /staging/ }).click();
  await page.getByLabel("Target commit").fill(short(V1));
  await page.getByRole("button", { name: "Run safety check" }).click();
  await expect(page.getByRole("heading", { name: "Safety check: PASS" })).toBeVisible();
  await page.screenshot({ path: "test-results/03-safe-check.png", fullPage: true });

  await page.getByRole("button", { name: `Roll back to ${short(V1)}` }).click();
  await expect(page.getByText("Health checks passed")).toBeVisible({ timeout: 90_000 });
  await expect(page.locator(".progress .badge-succeeded")).toBeVisible();
  await page.screenshot({ path: "test-results/04-rollback-done.png", fullPage: true });

  expect(await liveCommit(page, 3101)).toBe(V1);

  // The history table lists it.
  await page.getByRole("link", { name: "Environments" }).click();
  await page.getByRole("link", { name: /staging/ }).click();
  await expect(page.locator("tbody tr").filter({ hasText: "rollback" }).first()).toContainText(short(V1));
});

test("a faulty release is reverted automatically and the old version keeps running", async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, "operator", OPERATOR_PW);
  await ensureAt(page, "staging", V1);

  await page.getByRole("link", { name: /staging/ }).click();
  await page.getByLabel("Commit to deploy").fill(short(V4));
  await page.getByRole("button", { name: "Deploy", exact: true }).click();

  // Scoped to the progress panel: the history table keeps "reverted automatically" rows from earlier runs.
  const progress = page.locator(".progress");
  await expect(progress.getByText("reverted automatically")).toBeVisible({ timeout: 180_000 });
  await expect(progress.getByText(/Health checks failed/)).toBeVisible();
  await page.screenshot({ path: "test-results/05-auto-revert.png", fullPage: true });

  expect(await liveCommit(page, 3101)).toBe(V1);
  expect((await page.request.get("http://localhost:3101/health")).status()).toBe(200);
});

test("viewer can see environments but has no controls", async ({ page }) => {
  await login(page, "viewer", VIEWER_PW);
  await page.getByRole("link", { name: /staging/ }).click();
  await expect(page.getByText("Viewer account")).toBeVisible();
  await expect(page.getByLabel("Target commit")).toHaveCount(0);
  await expect(page.getByLabel("Commit to deploy")).toHaveCount(0);
});

test("a wrong password shows an error and stays on the login page", async ({ page }) => {
  await login(page, "operator", "not-the-password", false);
  await expect(page.getByRole("alert")).toHaveText(/invalid username or password/);
});

test("the audit log lists the actions taken", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await page.getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await expect(page.locator("tbody tr").first()).toBeVisible();
  await expect(page.getByRole("cell", { name: /rollback\.(start|finish|check)/ }).first()).toBeVisible();
});
