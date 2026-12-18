export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "none");

export function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "running";
  const seconds = (new Date(finishedAt).getTime() - new Date(startedAt).getTime()) / 1000;
  return seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}
