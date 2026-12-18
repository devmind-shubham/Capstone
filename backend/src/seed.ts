import "./lib/load-env.js";
import { prisma } from "./lib/prisma.js";
import { hashPassword } from "./lib/auth.js";

// Seeds environments and the first two users. Passwords come from the environment,
// never from source code. Run with: npm run db:seed (after setting SEED_* vars).
async function main() {
  const environments = [
    { name: "staging", description: "Staging sample app", healthUrl: "http://localhost:3101/health", databaseEnvVar: "STAGING_DATABASE_URL", protected: false },
    { name: "prod", description: "Production sample app", healthUrl: "http://localhost:3102/health", databaseEnvVar: "PROD_DATABASE_URL", protected: true },
  ];
  for (const env of environments) {
    await prisma.environment.upsert({ where: { name: env.name }, update: { protected: env.protected }, create: env });
  }

  const users = [
    { username: "operator", role: "operator" as const, password: process.env.SEED_OPERATOR_PASSWORD },
    { username: "viewer", role: "viewer" as const, password: process.env.SEED_VIEWER_PASSWORD },
  ];
  for (const u of users) {
    if (!u.password || u.password.length < 12) {
      throw new Error(`SEED password for ${u.username} must be set and at least 12 characters`);
    }
    const passwordHash = await hashPassword(u.password);
    await prisma.user.upsert({
      where: { username: u.username },
      update: { passwordHash, role: u.role },
      create: { username: u.username, role: u.role, passwordHash },
    });
  }
  console.log("seeded environments and users");
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
