import express from "express";
import { prisma } from "./db.js";

const app = express();
app.use(express.json());

// Version info is injected at deploy time so the rollback system can
// confirm which commit is actually running.
const APP_VERSION = process.env.APP_VERSION ?? "dev";
const GIT_SHA = process.env.GIT_SHA ?? "unknown";
const PORT = Number(process.env.PORT ?? 3000);

app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

app.get("/version", (_req, res) => {
  res.json({ version: APP_VERSION, commit: GIT_SHA });
});

app.get("/items", async (_req, res) => {
  const items = await prisma.item.findMany({ orderBy: { id: "asc" } });
  res.json(items);
});

app.post("/items", async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) {
    res.status(400).json({ error: "name is required" });
    return;
  }
  const item = await prisma.item.create({ data: { name } });
  res.status(201).json(item);
});

const server = app.listen(PORT, () => {
  console.log(`sample-app ${APP_VERSION} (${GIT_SHA}) listening on ${PORT}`);
});

// Graceful shutdown so Docker stop and redeploys do not drop connections.
const shutdown = async () => {
  server.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
