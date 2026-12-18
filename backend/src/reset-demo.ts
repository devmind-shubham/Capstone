import "./lib/load-env.js";
import { prisma } from "./lib/prisma.js";

// Clears the recorded deployment history and current versions so the demo can start over.
// Touches only deployments and environments.currentCommit; users and the audit log are kept.
// Run through scripts/demo-reset.sh, which also resets the sample environments.
async function main() {
  const inProgress = await prisma.deployment.count({ where: { status: "in_progress" } });
  if (inProgress > 0) throw new Error("a deployment is in progress; wait for it to finish before resetting");
  const removed = await prisma.deployment.deleteMany();
  await prisma.environment.updateMany({ data: { currentCommit: null } });
  console.log(`cleared ${removed.count} deployment record(s) and reset current versions`);
}

main()
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
