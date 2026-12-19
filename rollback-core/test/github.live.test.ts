import { describe, expect, it } from "vitest";
import { createGitHubClient, createRollbackPr, DEFAULT_MIGRATION_PATTERNS, previewRollback } from "../src/index.js";
import "../../tests/support/load-env.js";

// Runs against REAL GitHub. Skipped unless GITHUB_TEST_TOKEN and GITHUB_TEST_REPO are set in .env.
// Use a throwaway repository: the test opens a pull request there, then deletes its branch
// (which closes the PR). It never merges and never touches the base branch.
const token = process.env.GITHUB_TEST_TOKEN;
const repo = process.env.GITHUB_TEST_REPO;
const live = Boolean(token && repo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo));

describe.skipIf(!live)("live GitHub", () => {
  const client = createGitHubClient({ token: token!, baseUrl: process.env.GITHUB_API_URL });

  it("authenticates and sees the test repository with write access", async () => {
    const me = await client.getUser();
    expect(me.login).toBeTruthy();
    const found = (await client.listRepos()).find((r) => r.fullName.toLowerCase() === repo!.toLowerCase());
    expect(found, "token cannot see GITHUB_TEST_REPO").toBeDefined();
    expect(found!.canPush).toBe(true);
  });

  it("previews and opens a rollback PR, then cleans up", async () => {
    const info = (await client.listRepos()).find((r) => r.fullName.toLowerCase() === repo!.toLowerCase())!;
    const branch = info.defaultBranch;
    const head = await client.getBranch(repo!, branch);
    const headCommit = await client.getCommit(repo!, head.sha);
    const parent = headCommit.parents[0];
    expect(parent, "test repo needs at least 2 commits").toBeTruthy();

    const preview = await previewRollback(client, { repo: repo!, branch, target: parent, keepMigrations: true, migrationPatterns: DEFAULT_MIGRATION_PATTERNS });
    expect(preview.blocked).toBeNull();
    expect(preview.stats.commits).toBe(1);

    let branchName: string | undefined;
    try {
      const pr = await createRollbackPr(client, {
        repo: repo!, branch, targetSha: preview.targetSha, expectedHeadSha: preview.headSha,
        keepMigrations: true, migrationPatterns: DEFAULT_MIGRATION_PATTERNS,
        title: "Live test: roll back one commit (safe to close)", actor: "live-test", preview,
      });
      branchName = pr.branchName;
      const pull = await client.getPull(repo!, pr.prNumber);
      expect(pull.state).toBe("open");
      expect(pull.merged).toBe(false);
      // The base branch must not have moved.
      expect((await client.getBranch(repo!, branch)).sha).toBe(head.sha);
    } finally {
      if (branchName) await client.deleteRef(repo!, `refs/heads/${branchName}`).catch(() => undefined);
    }
  }, 60_000);
});
