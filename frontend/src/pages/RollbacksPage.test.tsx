import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RollbacksPage from "./RollbacksPage";
import { renderApp } from "../test/utils";

const { api } = vi.hoisted(() => ({ api: { prRollbacks: vi.fn() } }));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));

const row = (over = {}) => ({
  id: 1, actor: "operator", repo: "octo/demo", branch: "main", targetSha: "a".repeat(40), title: "t", status: "created", error: null,
  rollbackBranch: "rollback/main-to-aaaaaaa", prNumber: 5, prUrl: "https://gh/pr/5", prState: "open", prMergedAt: null, prClosedAt: null,
  syncError: null, keepMigrations: true, commitCount: 2, filesChanged: 3, commitsTruncated: false, warnings: [],
  commits: [
    { sha: "c".repeat(40), message: "Drop column\nbody", authorName: "Arjun", authorLogin: "arjun", date: "2026-01-01", url: "https://x" },
    { sha: "d".repeat(40), message: "Feature", authorName: "Priya", authorLogin: null, date: "2026-01-01", url: "https://x" },
  ],
  createdAt: "2026-01-02T00:00:00Z", ...over,
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); });

describe("RollbacksPage", () => {
  it("shows an empty state", async () => {
    api.prRollbacks.mockResolvedValue([]);
    renderApp(<RollbacksPage />);
    expect(await screen.findByText(/No rollbacks yet/)).toBeInTheDocument();
  });

  it("lists rollbacks with PR status, summary counts, and expandable undone commits", async () => {
    api.prRollbacks.mockResolvedValue([row(), row({ id: 2, prState: "merged", prNumber: 6, repo: "octo/shop" })]);
    renderApp(<RollbacksPage />);
    expect(await screen.findByText("Waiting for review")).toBeInTheDocument();
    expect(within(screen.getByRole("table")).getByText("Merged")).toBeInTheDocument();
    expect(screen.getByText("repositories")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: /2 commits/ })[0]);
    expect(screen.getByText(/Drop column/)).toBeInTheDocument();
    expect(screen.getByText(/Feature/)).toBeInTheDocument();
  });

  it("filters by status and by search text", async () => {
    api.prRollbacks.mockResolvedValue([row(), row({ id: 2, prState: "merged", prNumber: 6, repo: "octo/shop" })]);
    renderApp(<RollbacksPage />);
    const user = userEvent.setup();
    await screen.findByText("Waiting for review");
    await user.click(screen.getByRole("button", { name: "Merged" }));
    expect(screen.queryByText("Waiting for review")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "All" }));
    await user.type(screen.getByLabelText("Search"), "shop");
    expect(await screen.findByText("shop")).toBeInTheDocument();
    expect(screen.queryByText("demo")).not.toBeInTheDocument();
  });

  it("shows a placeholder row as 'Creating…' without a PR link", async () => {
    api.prRollbacks.mockResolvedValue([row({ id: -1, status: "creating", prUrl: null, prNumber: null })]);
    renderApp(<RollbacksPage />);
    expect(await screen.findByText("Creating…")).toBeInTheDocument();
  });

  it("flags a failed creation and a stale status", async () => {
    api.prRollbacks.mockResolvedValue([row({ status: "failed", error: "duplicate", prUrl: null, prNumber: null }), row({ id: 3, syncError: "token gone" })]);
    renderApp(<RollbacksPage />);
    expect(await screen.findByText("duplicate")).toBeInTheDocument();
    expect(screen.getByText("status may be out of date")).toBeInTheDocument();
  });

  it("keeps showing the last data when a refresh fails", async () => {
    api.prRollbacks.mockResolvedValueOnce([row()]);
    const { client } = renderApp(<RollbacksPage />);
    await screen.findByText("Waiting for review");
    api.prRollbacks.mockRejectedValue(new Error("network down"));
    await client.refetchQueries({ queryKey: ["pr-rollbacks"] });
    expect(await screen.findByText(/network down/)).toBeInTheDocument();
    expect(screen.getByText("Waiting for review")).toBeInTheDocument();
  });

  it("refreshes on a timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.prRollbacks.mockResolvedValue([row()]);
    renderApp(<RollbacksPage />);
    await screen.findByText("Waiting for review");
    api.prRollbacks.mockResolvedValue([row({ prState: "merged" })]);
    await vi.advanceTimersByTimeAsync(10_500);
    await screen.findByText("Merged", { selector: ".pill" });
  });
});
