import { resolve } from "node:path";

// Loads the project's .env so `npm test` works without exporting variables first.
// Variables already set in the environment win.
try {
  process.loadEnvFile(resolve(__dirname, "../../.env"));
} catch {
  // No .env file: tests that need a database are skipped.
}
