import { GitHubError, type GitHubClient } from "./client.js";
import { matchesAny } from "./glob.js";
import type { RollbackPreview } from "./preview.js";
import type { NewTreeEntry } from "./types.js";

export type ConflictKind = "branch_moved" | "duplicate" | "nothing_to_change" | "tree_too_large";

/** A problem the user can act on, as opposed to a GitHub or network failure. */
export class RollbackConflict extends Error {
  readonly kind: ConflictKind;
  readonly prUrl?: string;

  constructor(kind: ConflictKind, message: string, prUrl?: string) {
    super(message);
    this.kind = kind;
    this.prUrl = prUrl;
  }
}

export interface CreatePrInput {
  repo: string;
  branch: string;
  /** Full commit id from the preview. */
  targetSha: string;
  /** Branch head the preview was made against. The PR is refused if the branch has moved. */
  expectedHeadSha: string;
  keepMigrations: boolean;
  migrationPatterns: string[];
  title: string;
  actor: string;
  preview: RollbackPreview;
}

export interface CreatedPr {
  prNumber: number;
  prUrl: string;
  branchName: string;
  commitSha: string;
}

const MAX_BODY_CHARS = 60_000;
const short = (sha: string) => sha.slice(0, 7);

/** Stops commit text from pinging people with @mentions or breaking the Markdown table. */
const plain = (text: string) =>
  (text.split("\n")[0] ?? "")
    .replace(/@/g, "@\u200b")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .slice(0, 120);

export function buildPrBody(preview: RollbackPreview, actor: string): string {
  const lines: string[] = [];
  lines.push(`## Roll back \`${preview.branch}\` to \`${short(preview.targetSha)}\``);
  lines.push("");
  lines.push(
    `This PR restores the files of commit \`${short(preview.targetSha)}\`${preview.target ? ` ("${plain(preview.target.message)}")` : ""}, ` +
      `undoing ${preview.stats.commits} commit(s) made since. It adds one commit on top of \`${preview.branch}\`; no history is rewritten and nothing is force-pushed.`,
  );
  lines.push("");
  lines.push(`Started by **${plain(actor)}** with Rollback Console. ${preview.stats.files} file(s) change: +${preview.stats.linesRestored} restored, -${preview.stats.linesRemoved} removed.`);

  if (preview.warnings.length > 0) {
    lines.push("", "### Warnings");
    for (const w of preview.warnings) lines.push(`- ${w.severity === "warn" ? "**Warning:** " : ""}${plain(w.message)}`);
  }

  lines.push("", "### Commits undone (newest first)", "", "| Commit | Message | Author | Date |", "|---|---|---|---|");
  let omitted = 0;
  const header = lines.join("\n");
  let size = header.length;
  const rows: string[] = [];
  for (const c of preview.commits) {
    const row = `| [\`${short(c.sha)}\`](${c.url}) | ${plain(c.message)} | ${plain(c.authorName)} | ${c.date.slice(0, 10)} |`;
    if (size + row.length > MAX_BODY_CHARS) {
      omitted += 1;
      continue;
    }
    rows.push(row);
    size += row.length + 1;
  }
  if (omitted > 0) rows.push(`| | _${omitted} more commit(s) not listed_ | | |`);
  return `${header}\n${rows.join("\n")}\n`;
}

/**
 * Creates the rollback branch and pull request. Merges nothing and rewrites no history:
 * the new commit has the branch head as its parent and the target commit's files as its content.
 */
export async function createRollbackPr(client: GitHubClient, input: CreatePrInput): Promise<CreatedPr> {
  const { repo } = input;

  const head = await client.getBranch(repo, input.branch);
  if (head.sha !== input.expectedHeadSha) {
    throw new RollbackConflict("branch_moved", `${input.branch} changed since the preview (now at ${short(head.sha)}). Preview again before creating the PR.`);
  }

  const [target, headCommit] = await Promise.all([client.getCommit(repo, input.targetSha), client.getCommit(repo, head.sha)]);

  let treeSha = target.treeSha;
  if (input.keepMigrations) {
    const entries = await migrationOverrides(client, input, target.treeSha, headCommit.treeSha);
    if (entries.length > 0) treeSha = await client.createTree(repo, target.treeSha, entries);
  }

  if (treeSha === headCommit.treeSha) {
    throw new RollbackConflict("nothing_to_change", `${input.branch} already has the same files as that commit, so there is nothing to roll back.`);
  }

  const baseName = `rollback/${input.branch.replace(/\//g, "-")}-to-${short(target.sha)}`;
  const existing = await client.findOpenPull(repo, baseName);
  if (existing) {
    throw new RollbackConflict("duplicate", `A rollback PR for this commit is already open (#${existing.number}).`, existing.htmlUrl);
  }

  const commitSha = await client.createCommit(
    repo,
    `Roll back ${input.branch} to ${short(target.sha)}\n\nRestores the files of ${target.sha}.\nStarted by ${input.actor} with Rollback Console.`,
    treeSha,
    [head.sha],
  );

  let branchName = baseName;
  for (let attempt = 1; ; attempt++) {
    try {
      await client.createRef(repo, `refs/heads/${branchName}`, commitSha);
      break;
    } catch (err) {
      const exists = err instanceof GitHubError && err.code === "validation" && /already exists/i.test(err.message);
      if (!exists || attempt >= 5) throw err;
      branchName = `${baseName}-${attempt + 1}`;
    }
  }

  try {
    const pr = await client.createPull(repo, {
      title: input.title,
      head: branchName,
      base: input.branch,
      body: buildPrBody(input.preview, input.actor),
    });
    return { prNumber: pr.number, prUrl: pr.htmlUrl, branchName, commitSha };
  } catch (err) {
    // Do not leave an orphan branch behind when the PR could not be opened.
    await client.deleteRef(repo, `refs/heads/${branchName}`).catch(() => undefined);
    throw err;
  }
}

/** Entries that make migration files match the branch head, on top of the target's tree. */
async function migrationOverrides(client: GitHubClient, input: CreatePrInput, targetTree: string, headTree: string): Promise<NewTreeEntry[]> {
  const [t, h] = await Promise.all([client.getTree(input.repo, targetTree), client.getTree(input.repo, headTree)]);
  if (t.truncated || h.truncated) {
    throw new RollbackConflict("tree_too_large", "This repository is too large to keep migration files selectively. Turn that option off, or roll back with git.");
  }
  const inTarget = new Map(t.entries.map((e) => [e.path, e]));
  const inHead = new Map(h.entries.map((e) => [e.path, e]));
  const entries: NewTreeEntry[] = [];

  for (const [path, e] of inHead) {
    if (!matchesAny(path, input.migrationPatterns)) continue;
    const old = inTarget.get(path);
    if (!old || old.sha !== e.sha || old.mode !== e.mode) entries.push({ path, mode: e.mode, type: e.type, sha: e.sha });
  }
  for (const [path, e] of inTarget) {
    if (matchesAny(path, input.migrationPatterns) && !inHead.has(path)) entries.push({ path, mode: e.mode, type: e.type, sha: null });
  }
  return entries;
}
