import { defineConfig } from "@playwright/test";

// Passwords and paths come from .env; variables already in the environment win.
try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: the tests will say which variables are missing.
}

// Expects the API on :4000 and the console on :5173 to be running already.
// Credentials come from SEED_OPERATOR_PASSWORD and SEED_VIEWER_PASSWORD in .env.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:5173",
    screenshot: "on",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
