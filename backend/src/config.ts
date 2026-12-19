import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(4000),
  CONTROL_DATABASE_URL: z.string().url().refine((u) => u.startsWith("postgres"), "must be a postgres URL"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  STAGING_DATABASE_URL: z.string().optional(),
  PROD_DATABASE_URL: z.string().optional(),
  /** Git repository that holds the app being deployed (the demo repository by default). */
  REPO_DIR: z.string().default("../demo-repo"),
  APP_DIR: z.string().default("app"),
  /** This project's root: where envs/docker-compose.yml and .env live. */
  PROJECT_ROOT: z.string().default(".."),
  /** Command prefix for Docker, split on spaces. Example: "sudo -n -u me docker". */
  DOCKER_COMMAND: z.string().default("docker"),
  HEALTH_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  HEALTH_INTERVAL_MS: z.coerce.number().int().positive().default(1_000),
  HEALTH_STABLE_PASSES: z.coerce.number().int().positive().default(3),
  /** 64 hex characters (32 bytes). Encrypts stored GitHub tokens. */
  TOKEN_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "TOKEN_ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32)"),
  GITHUB_API_URL: z.string().url().default("https://api.github.com"),
  /** Open pull requests are re-read from GitHub at most this often. */
  PR_SYNC_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
  COOKIE_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return parsed.data;
}
