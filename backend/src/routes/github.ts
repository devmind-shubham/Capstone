import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { asyncHandler } from "../lib/async-handler.js";
import { writeAudit } from "../lib/audit.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { toHttpError, type GithubService } from "../services/github-service.js";
import type { Config } from "../config.js";

const repoField = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repo must look like owner/name")
  .refine((r) => !r.split("/").some((part) => part === "." || part === ".."), "repo must look like owner/name");
const branchField = z.string().min(1).max(255);
const commitField = z.string().regex(/^[0-9a-f]{7,40}$/, "commit must be 7-40 lowercase hex characters");

const connectBody = z.object({ token: z.string().trim().min(20).max(255).regex(/^[A-Za-z0-9_]+$/, "that does not look like a GitHub token") });
const previewBody = z.object({ repo: repoField, branch: branchField, commit: commitField, keepMigrations: z.boolean().default(true) });
const createBody = previewBody.extend({
  title: z.string().trim().min(1).max(200),
  expectedHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const settingsBody = z.object({ migrationPatterns: z.array(z.string().trim().min(1).max(200)).max(20) });

const bad = (res: import("express").Response, error: z.ZodError) =>
  res.status(400).json({ error: error.issues.map((i) => i.message).join("; ") });

/** Wraps a handler so GitHub failures become clear HTTP errors. */
const wrap = (fn: Parameters<typeof asyncHandler>[0]) =>
  asyncHandler(async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      throw toHttpError(err);
    }
  });

export function githubRouter(config: Pick<Config, "SESSION_SECRET">, github: GithubService): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));

  router.get("/connection", wrap(async (req, res) => res.json(await github.connection(req.user!.username))));

  router.put(
    "/connection",
    requireRole("operator"),
    wrap(async (req, res) => {
      const parsed = connectBody.safeParse(req.body);
      if (!parsed.success) return void bad(res, parsed.error);
      try {
        const result = await github.connect(req.user!.username, parsed.data.token);
        await writeAudit({ actor: req.user!.username, action: "github.connect", result: "ok", detail: { login: result.login } });
        res.json({ connected: true, ...result });
      } catch (err) {
        await writeAudit({ actor: req.user!.username, action: "github.connect", result: "error" });
        throw err;
      }
    }),
  );

  router.delete(
    "/connection",
    requireRole("operator"),
    wrap(async (req, res) => {
      await github.disconnect(req.user!.username);
      await writeAudit({ actor: req.user!.username, action: "github.disconnect", result: "ok" });
      res.json({ connected: false });
    }),
  );

  router.get(
    "/repos",
    requireRole("operator"),
    wrap(async (req, res) => {
      const repos = await (await github.clientFor(req.user!.username)).listRepos();
      res.json(repos);
    }),
  );

  router.get(
    "/repos/:owner/:name/branches",
    requireRole("operator"),
    wrap(async (req, res) => {
      const repo = repoField.safeParse(`${req.params.owner}/${req.params.name}`);
      if (!repo.success) return void bad(res, repo.error);
      res.json(await (await github.clientFor(req.user!.username)).listBranches(repo.data));
    }),
  );

  router.get(
    "/repos/:owner/:name/settings",
    requireRole("operator"),
    wrap(async (req, res) => {
      const repo = repoField.safeParse(`${req.params.owner}/${req.params.name}`);
      if (!repo.success) return void bad(res, repo.error);
      res.json({ repo: repo.data, migrationPatterns: await github.patternsFor(repo.data) });
    }),
  );

  router.put(
    "/repos/:owner/:name/settings",
    requireRole("operator"),
    wrap(async (req, res) => {
      const repo = repoField.safeParse(`${req.params.owner}/${req.params.name}`);
      const body = settingsBody.safeParse(req.body);
      if (!repo.success) return void bad(res, repo.error);
      if (!body.success) return void bad(res, body.error);
      await prisma.repoSetting.upsert({
        where: { repo: repo.data },
        create: { repo: repo.data, migrationPatterns: body.data.migrationPatterns, updatedBy: req.user!.username },
        update: { migrationPatterns: body.data.migrationPatterns, updatedBy: req.user!.username },
      });
      await writeAudit({ actor: req.user!.username, action: "repo.settings", repo: repo.data, result: "ok", detail: body.data });
      res.json({ repo: repo.data, migrationPatterns: await github.patternsFor(repo.data) });
    }),
  );

  return router;
}

export function prRollbacksRouter(config: Pick<Config, "SESSION_SECRET">, github: GithubService): Router {
  const router = Router();
  router.use(requireAuth(config.SESSION_SECRET));

  // Reads from GitHub but changes nothing there.
  router.post(
    "/preview",
    requireRole("operator"),
    wrap(async (req, res) => {
      const parsed = previewBody.safeParse(req.body);
      if (!parsed.success) return void bad(res, parsed.error);
      const preview = await github.preview(req.user!.username, parsed.data);
      await writeAudit({
        actor: req.user!.username,
        action: "rollback.preview",
        repo: parsed.data.repo,
        commitSha: preview.targetSha,
        result: preview.blocked ? "blocked" : "ok",
        detail: { branch: parsed.data.branch, commits: preview.stats.commits, files: preview.stats.files, blocked: preview.blocked },
      });
      res.json(preview);
    }),
  );

  router.post(
    "/",
    requireRole("operator"),
    wrap(async (req, res) => {
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) return void bad(res, parsed.error);
      const audit = { actor: req.user!.username, action: "rollback.pr_created", repo: parsed.data.repo, commitSha: parsed.data.commit };
      try {
        const { rollback } = await github.createPr(req.user!.username, parsed.data);
        await writeAudit({ ...audit, result: "ok", detail: { branch: parsed.data.branch, prNumber: rollback.prNumber, prUrl: rollback.prUrl } });
        res.status(201).json(rollback);
      } catch (err) {
        await writeAudit({ ...audit, result: "error", detail: { error: err instanceof Error ? err.message : "failed" } });
        throw err;
      }
    }),
  );

  router.get(
    "/",
    wrap(async (req, res) => {
      const repo = typeof req.query.repo === "string" ? req.query.repo : undefined;
      await github.syncOpen(repo).catch((e) => console.error("PR sync failed", e));
      const rows = await prisma.prRollback.findMany({
        // Failed attempts never produced a PR; they stay in the audit log, not on the dashboard.
        where: { status: { not: "failed" }, ...(repo ? { repo } : {}) },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      res.json(rows);
    }),
  );

  router.get(
    "/:id",
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return void res.status(400).json({ error: "bad id" });
      const row = await prisma.prRollback.findUnique({ where: { id } });
      if (!row) return void res.status(404).json({ error: "not found" });
      res.json(row);
    }),
  );

  return router;
}
