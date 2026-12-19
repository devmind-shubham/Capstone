import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type GithubConnection, type PrRollback, type Preview } from "../api/client";

export const POLL_MS = 10_000;

export const keys = {
  connection: ["github", "connection"] as const,
  repos: ["github", "repos"] as const,
  branches: (repo: string) => ["github", "branches", repo] as const,
  rollbacks: ["pr-rollbacks"] as const,
};

/** Connection status rarely changes, so it is served from cache for a minute. */
export const useGithubConnection = () =>
  useQuery({ queryKey: keys.connection, queryFn: api.githubConnection, staleTime: 60_000 });

/** Repository and branch lists are cached, so reopening the form is instant. */
export const useRepos = (enabled: boolean) =>
  useQuery({ queryKey: keys.repos, queryFn: api.repos, enabled, staleTime: 5 * 60_000 });

export const useBranches = (repo: string) =>
  useQuery({ queryKey: keys.branches(repo), queryFn: () => api.branches(repo), enabled: !!repo, staleTime: 2 * 60_000 });

/**
 * The dashboard list. It shows cached data at once, refreshes every 10 seconds, and stops
 * refreshing while the tab is hidden. Unchanged responses keep the same object identity,
 * so rows that did not change do not re-render.
 */
export const usePrRollbacks = () =>
  useQuery({ queryKey: keys.rollbacks, queryFn: api.prRollbacks, refetchInterval: POLL_MS, staleTime: 5_000 });

export function useConnectGithub() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => api.connectGithub(token),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.connection });
      void qc.invalidateQueries({ queryKey: keys.repos });
    },
  });
}

/** Optimistic: the page shows "not connected" immediately and goes back only if the request fails. */
export function useDisconnectGithub() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: api.disconnectGithub,
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: keys.connection });
      const previous = qc.getQueryData<GithubConnection>(keys.connection);
      qc.setQueryData<GithubConnection>(keys.connection, { connected: false });
      return { previous };
    },
    onError: (_e, _v, ctx) => ctx?.previous && qc.setQueryData(keys.connection, ctx.previous),
    onSuccess: () => qc.removeQueries({ queryKey: keys.repos }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.connection }),
  });
}

export const usePreviewRollback = () =>
  useMutation({
    mutationFn: (v: { repo: string; branch: string; commit: string; keepMigrations: boolean }) =>
      api.previewRollback(v.repo, v.branch, v.commit, v.keepMigrations),
  });

export interface CreatePrVars {
  repo: string;
  branch: string;
  commit: string;
  keepMigrations: boolean;
  title: string;
  expectedHeadSha: string;
  preview: Preview;
  actor: string;
}

/**
 * Optimistic: a "creating" row appears on the dashboard the moment the button is pressed, built
 * from the preview the user just reviewed. The real row replaces it when the server answers;
 * if the server refuses, the placeholder is removed.
 */
export function useCreateRollbackPr() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ preview: _p, actor: _a, ...body }: CreatePrVars) => api.createRollbackPr(body),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: keys.rollbacks });
      const previous = qc.getQueryData<PrRollback[]>(keys.rollbacks);
      const temp: PrRollback = {
        id: -Date.now(),
        actor: v.actor,
        repo: v.repo,
        branch: v.branch,
        targetSha: v.preview.targetSha,
        title: v.title,
        status: "creating",
        error: null,
        rollbackBranch: null,
        prNumber: null,
        prUrl: null,
        prState: "open",
        prMergedAt: null,
        prClosedAt: null,
        syncError: null,
        keepMigrations: v.keepMigrations,
        commitCount: v.preview.stats.commits,
        filesChanged: v.preview.stats.files,
        commitsTruncated: v.preview.commitsTruncated,
        commits: v.preview.commits,
        warnings: v.preview.warnings,
        createdAt: new Date().toISOString(),
      };
      qc.setQueryData<PrRollback[]>(keys.rollbacks, [temp, ...(previous ?? [])]);
      return { previous };
    },
    onError: (_e, _v, ctx) => ctx && qc.setQueryData(keys.rollbacks, ctx.previous),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.rollbacks }),
  });
}
