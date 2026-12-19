export interface RepoSummary {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  pushedAt: string | null;
  /** Whether the token can push to it. Rollback PRs need this. */
  canPush: boolean;
}

export interface BranchInfo {
  name: string;
  sha: string;
  protected: boolean;
}

export interface CommitInfo {
  sha: string;
  message: string;
  authorName: string;
  authorLogin: string | null;
  date: string;
  url: string;
  parents: string[];
}

export interface CommitDetail extends CommitInfo {
  treeSha: string;
}

export type FileStatus = "added" | "removed" | "modified" | "renamed" | "copied" | "changed" | "unchanged";

export interface FileChange {
  path: string;
  previousPath?: string;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** Unified diff. GitHub omits it for large or binary files. */
  patch?: string;
}

export type CompareStatus = "ahead" | "behind" | "identical" | "diverged";

export interface Comparison {
  status: CompareStatus;
  aheadBy: number;
  behindBy: number;
  totalCommits: number;
  /** Oldest first, as GitHub returns them. */
  commits: CommitInfo[];
  files: FileChange[];
  /** True when GitHub reported more commits than we could read. */
  commitsTruncated: boolean;
}

export interface TreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

/** An entry to write when creating a tree. `sha: null` deletes the path from the base tree. */
export interface NewTreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string | null;
}

export interface PullInfo {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  mergedAt: string | null;
  closedAt: string | null;
  htmlUrl: string;
  title: string;
}

export interface AuthenticatedUser {
  login: string;
  /** Fine-grained tokens report when they expire; classic tokens may not. */
  tokenExpiresAt: string | null;
}
