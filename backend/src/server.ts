import "./lib/load-env.js";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { prisma } from "./lib/prisma.js";

const config = loadConfig();
const app = createApp(config);

const server = app.listen(config.PORT, () => {
  console.log(`rollback API listening on http://localhost:${config.PORT}`);
});

const shutdown = async () => {
  server.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
