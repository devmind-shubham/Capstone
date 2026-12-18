import { resolve } from "node:path";

// Loads the project's .env file so the API and scripts work without exporting variables
// first. Variables already set in the environment win, so real deployments can override it.
const root = resolve(process.env.PROJECT_ROOT ?? "..");
try {
  process.loadEnvFile(resolve(root, ".env"));
} catch {
  // No .env file: rely on the process environment.
}
