import { expect, test, type Page } from "@playwright/test";

// Drives the real app against the real API. No mocks: GitHub data comes from the token
// connected for the operator account, so these checks only assume what is always true.
const OPERATOR_PW = process.env.SEED_OPERATOR_PASSWORD ?? "";
const VIEWER_PW = process.env.SEED_VIEWER_PASSWORD ?? "";

async function login(page: Page, username: string, password: string) {
  await page.goto("/");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.beforeAll(() => {
  if (!OPERATOR_PW || !VIEWER_PW) throw new Error("set SEED_OPERATOR_PASSWORD and SEED_VIEWER_PASSWORD");
});

test("wrong password is rejected", async ({ page }) => {
  await login(page, "operator", "definitely-wrong");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Rollbacks" })).toHaveCount(0);
});

test("operator sees the dashboard and every page loads without errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await login(page, "operator", OPERATOR_PW);
  await expect(page.getByRole("heading", { name: "Rollbacks" })).toBeVisible();
  await expect(page.locator(".stat", { hasText: "waiting for review" })).toBeVisible();
  for (const [link, heading] of [
    ["New rollback", "New rollback"],
    ["GitHub", "GitHub connection"],
    ["Audit log", "Audit log"],
  ] as const) {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: link }).click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("the GitHub token is never shown on the connection page", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "GitHub" }).click();
  await expect(page.getByText("Personal access token")).toBeVisible();
  const html = await page.content();
  expect(html).not.toMatch(/github_pat_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{20,}/);
});

test("viewer can read the dashboard but cannot create rollbacks or connect GitHub", async ({ page }) => {
  await login(page, "viewer", VIEWER_PW);
  await expect(page.getByRole("heading", { name: "Rollbacks" })).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "New rollback" }).click();
  await expect(page.getByText("Only operators can create rollback pull requests.")).toBeVisible();
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "GitHub" }).click();
  await expect(page.getByLabel("Token")).toHaveCount(0);
  const res = await page.request.put("/api/github/connection", { data: { token: "ghp_" + "x".repeat(30) } });
  expect(res.status()).toBe(403);
});

test("dark mode toggles and is remembered after reload", async ({ page }) => {
  await login(page, "operator", OPERATOR_PW);
  await page.getByRole("button", { name: "Toggle dark mode" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
