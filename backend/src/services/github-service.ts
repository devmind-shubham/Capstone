import {
  DEFAULT_MIGRATION_PATTERNS,
  GitHubError,
  RollbackConflict,
  createGitHubClient,
  createRollbackPr,
  previewRollback,
  type GitHubClient,
  type RollbackPreview,
} from "@capston/rollback-core";
import type { Config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { decryptToken, encryptToken } from "../lib/token-crypto.js";
import { HttpError } from "../lib/http-error.js";
import type { Prisma } from "../generated/prisma/index.js";

export type ClientFactory = (token: string) => GitHubClient;
type ServiceConfig = Pick<Config, "TOKEN_ENCRYPTION_KEY" | "GITHUB_API_URL" | "PR_SYNC_INTERVAL_MS">;

const MAX_STORED_FILES = 500;

/** Turns GitHub and rollback problems into messages the user can act on. */
export function toHttpError(err: unknown): unknown {
  if (err instanceof HttpError) return err;
  if (err instanceof RollbackConflict) {
    return new HttpError(409, err.message, { conflict: err.kind, prUrl: err.prUrl });
  }
  if (err instanceof GitHubError) {
    switch (err.code) {
      case "bad_token":
        return new HttpError(422, "GitHub rejected the token. It may be expired or revoked. Connect again.", { github: err.code });
      case "forbidden":
        return new HttpError(422, `GitHub refused this action: ${err.message}`, { github: err.code });
      case "not_found":
        return new HttpError(404, `Not found on GitHub (or the token cannot see it): ${err.message}`, { github: err.code });
      case "rate_limited":
        return new HttpError(429, "GitHub rate limit reached. Try again in a minute.", { github: err.code });
      case "validation":
      case "conflict":
        return new HttpError(422, `GitHub could not do this: ${err.message}`, { github: err.code });
      default:
        return new HttpError(502, `Could not reach GitHub: ${err.message}`, { github: err.code });
    }
  }
  return err;
}

export function createGithubService(config: ServiceConfig, factory?: ClientFactory) {
  const makeClient: ClientFactory =
    factory ?? ((token) => createGitHubClient({ token, baseUrl: config.GITHUB_API_URL }));

  async function userId(username: string): Promise<number> {
    const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
    if (!user) throw new HttpError(401, "unknown user");
    return user.id;
  }

  async function clientFor(username: string): Promise<GitHubClient> {
    const conn = await prisma.githubConnection.findUnique({ where: { userId: await userId(username) } });
    if (!conn) throw new HttpError(409, "Connect your GitHub account first.", { github: "not_connected" });
    let token: string;
    try {
      token = decryptToken(conn.tokenEncrypted, config.TOKEN_ENCRYPTION_KEY);
    } catch {
      throw new HttpError(409, "The stored GitHub token cannot be read. Connect again.", { github: "unreadable" });
    }
    return makeClient(token);
  }

  async function patternsFor(repo: string): Promise<string[]> {
    const setting = await prisma.repoSetting.findUnique({ where: { repo } });
    return setting && setting.migrationPatterns.length > 0 ? setting.migrationPatterns : DEFAULT_MIGRATION_PATTERNS;
  }

  return {
    clientFor,
    patternsFor,

    async connection(username: string) {
      const conn = await prisma.githubConnection.findUnique({ where: { userId: await userId(username) } });
      if (!conn) return { connected: false as const };
      return {
        connected: true as const,
        login: conn.githubLogin,
        tokenExpiresAt: conn.tokenExpiresAt,
        lastVerifiedAt: conn.lastVerifiedAt,
      };
    },

    /** Verifies the token with GitHub first. Nothing is stored if GitHub rejects it. */
    async connect(username: string, token: string) {
      const me = await makeClient(token).getUser();
      const id = await userId(username);
      const data = {
        githubLogin: me.login,
        tokenEncrypted: encryptToken(token, config.TOKEN_ENCRYPTION_KEY),
        tokenExpiresAt: me.tokenExpiresAt ? new Date(me.tokenExpiresAt) : null,
        lastVerifiedAt: new Date(),
      };
      await prisma.githubConnection.upsert({ where: { userId: id }, create: { userId: id, ...data }, update: data });
      return { login: me.login, tokenExpiresAt: data.tokenExpiresAt };
    },

    async disconnect(username: string) {
      await prisma.githubConnection.deleteMany({ where: { userId: await userId(username) } });
    },

    async preview(
      username: string,
      input: { repo: string; branch: string; commit: string; keepMigrations: boolean },
    ): Promise<RollbackPreview> {
      const client = await clientFor(username);
      return previewRollback(client, {
        repo: input.repo,
        branch: input.branch,
        target: input.commit,
        keepMigrations: input.keepMigrations,
        migrationPatterns: await patternsFor(input.repo),
      });
    },

    /** Previews again on the server, so the PR never depends on what the browser claims. */
    async createPr(
      username: string,
      input: { repo: string; branch: string; commit: string; keepMigrations: boolean; title: string; expectedHeadSha: string },
    ) {
      const client = await clientFor(username);
      const patterns = await patternsFor(input.repo);
      const preview = await previewRollback(client, {
        repo: input.repo,
        branch: input.branch,
        target: input.commit,
        keepMigrations: input.keepMigrations,
        migrationPatterns: patterns,
      });
      if (preview.blocked) throw new HttpError(422, preview.blocked, { preview });
      if (preview.headSha !== input.expectedHeadSha) {
        throw new HttpError(409, `${input.branch} changed since you previewed. Preview again.`, { conflict: "branch_moved" });
      }

      const row = await prisma.prRollback.create({
        data: {
          actor: username,
          repo: input.repo,
          branch: input.branch,
          targetSha: preview.targetSha,
          headShaAtCreation: preview.headSha,
          keepMigrations: input.keepMigrations,
          title: input.title,
          commitCount: preview.stats.commits,
          filesChanged: preview.stats.files,
          linesRestored: preview.stats.linesRestored,
          linesRemoved: preview.stats.linesRemoved,
          commitsTruncated: preview.commitsTruncated,
          commits: preview.commits as unknown as Prisma.InputJsonValue,
          warnings: preview.warnings as unknown as Prisma.InputJsonValue,
          files: preview.files.slice(0, MAX_STORED_FILES).map((f) => ({
            path: f.path,
            effect: f.effect,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
          })),
        },
      });

      try {
        const pr = await createRollbackPr(client, {
          repo: input.repo,
          branch: input.branch,
          targetSha: preview.targetSha,
          expectedHeadSha: preview.headSha,
          keepMigrations: input.keepMigrations,
          migrationPatterns: patterns,
          title: input.title,
          actor: username,
          preview,
        });
        const saved = await prisma.prRollback.update({
          where: { id: row.id },
          data: {
            status: "created",
            rollbackBranch: pr.branchName,
            prNumber: pr.prNumber,
            prUrl: pr.prUrl,
            lastSyncedAt: new Date(),
          },
        });
        return { rollback: saved, preview };
      } catch (err) {
        await prisma.prRollback.update({
          where: { id: row.id },
          data: { status: "failed", error: err instanceof Error ? err.message.slice(0, 500) : "unknown error" },
        });
        throw err;
      }
    },

    /** Reads PR state from GitHub for open rollbacks (all, or one repository), at most once per interval each. */
    async syncOpen(repo?: string): Promise<void> {
      const cutoff = new Date(Date.now() - config.PR_SYNC_INTERVAL_MS);
      const due = await prisma.prRollback.findMany({
        where: {
          ...(repo ? { repo } : {}),
          status: "created",
          prState: "open",
          prNumber: { not: null },
          OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: cutoff } }],
        },
        orderBy: { createdAt: "desc" },
        take: 20,
      });
      // Claim first so two dashboards polling together do not both call GitHub.
      const claimed = await Promise.all(
        due.map(async (r) => {
          const res = await prisma.prRollback.updateMany({
            where: { id: r.id, OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: cutoff } }] },
            data: { lastSyncedAt: new Date() },
          });
          return res.count === 1 ? r : null;
        }),
      );
      await Promise.all(
        claimed.filter((r): r is NonNullable<typeof r> => r !== null).map(async (r) => {
          try {
            const client = await clientFor(r.actor);
            const pull = await client.getPull(r.repo, r.prNumber!);
            const state = pull.merged ? "merged" : pull.state === "closed" ? "closed" : "open";
            await prisma.prRollback.update({
              where: { id: r.id },
              data: {
                prState: state,
                prMergedAt: pull.mergedAt ? new Date(pull.mergedAt) : null,
                prClosedAt: pull.closedAt ? new Date(pull.closedAt) : null,
                syncError: null,
              },
            });
          } catch (err) {
            const e = toHttpError(err);
            await prisma.prRollback.update({
              where: { id: r.id },
              data: { syncError: (e instanceof Error ? e.message : "sync failed").slice(0, 300) },
            });
          }
        }),
      );
    },
  };
}

export type GithubService = ReturnType<typeof createGithubService>;
