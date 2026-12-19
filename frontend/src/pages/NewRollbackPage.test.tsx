import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import NewRollbackPage from "./NewRollbackPage";
import { ApiError } from "../api/client";
import { renderApp } from "../test/utils";

const { api } = vi.hoisted(() => ({
  api: { githubConnection: vi.fn(), repos: vi.fn(), branches: vi.fn(), previewRollback: vi.fn(), createRollbackPr: vi.fn() },
}));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));

const HEAD = "b".repeat(40);
const TARGET = "a".repeat(40);
const commit = (sha: string, message: string) => ({ sha, message, authorName: "Priya", authorLogin: "priya", date: "2026-01-01T00:00:00Z", url: "https://x" });
const preview = (over = {}) => ({
  repo: "octo/demo", branch: "main", headSha: HEAD, targetSha: TARGET, target: commit(TARGET, "Initial"),
  commits: [commit(HEAD, "Drop column")], files: [{ path: "a.txt", status: "modified", effect: "revert", additions: 1, deletions: 1 }],
  stats: { commits: 1, files: 1, linesRestored: 1, linesRemoved: 1 },
  warnings: [{ kind: "destructive_sql", severity: "warn", message: "Drops a column" }],
  blocked: null, commitsTruncated: false, keepMigrations: true, ...over,
});
const OP = { username: "u", role: "operator" as const };

beforeEach(() => {
  api.githubConnection.mockResolvedValue({ connected: true, login: "octo" });
  api.repos.mockResolvedValue([
    { fullName: "octo/demo", defaultBranch: "main", private: false, pushedAt: null, canPush: true },
    { fullName: "octo/readonly", defaultBranch: "main", private: false, pushedAt: null, canPush: false },
  ]);
  api.branches.mockResolvedValue([{ name: "main", sha: HEAD, protected: true }]);
  api.previewRollback.mockResolvedValue(preview());
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function fillAndPreview() {
  const user = userEvent.setup();
  await screen.findByRole("option", { name: "octo/demo" });
  await user.selectOptions(screen.getByLabelText("Repository"), "octo/demo");
  await waitFor(() => expect(screen.getByLabelText("Branch")).toHaveValue("main"));
  await user.type(screen.getByLabelText("Roll back to commit"), "aaaaaaa");
  await user.click(screen.getByRole("button", { name: /Preview impact/ }));
  return user;
}

describe("NewRollbackPage", () => {
  it("is operator only", () => {
    renderApp(<NewRollbackPage me={{ username: "v", role: "viewer" }} />);
    expect(screen.getByText(/Only operators/)).toBeInTheDocument();
    expect(api.repos).not.toHaveBeenCalled();
  });

  it("disables repositories the token cannot write to", async () => {
    renderApp(<NewRollbackPage me={OP} />);
    expect(await screen.findByRole("option", { name: /readonly/ })).toBeDisabled();
  });

  it("points to the connection page when GitHub is not connected, without calling GitHub", async () => {
    api.githubConnection.mockResolvedValue({ connected: false });
    renderApp(<NewRollbackPage me={OP} />);
    expect(await screen.findByRole("link", { name: "Connect GitHub" })).toBeInTheDocument();
    expect(api.repos).not.toHaveBeenCalled();
  });

  it("shows what will be undone and requires acknowledging warnings", async () => {
    api.createRollbackPr.mockResolvedValue({ repo: "octo/demo", prNumber: 7, prUrl: "https://gh/pr/7", commitCount: 1 });
    renderApp(<NewRollbackPage me={OP} />);
    const user = await fillAndPreview();
    expect(await screen.findByText("Drops a column")).toBeInTheDocument();
    const create = screen.getByRole("button", { name: "Create pull request" });
    expect(create).toBeDisabled();
    await user.click(screen.getByLabelText(/read the warnings/));
    await user.click(create);
    expect(api.createRollbackPr).toHaveBeenCalledWith(expect.objectContaining({ commit: TARGET, expectedHeadSha: HEAD, keepMigrations: true }));
    expect(await screen.findByText(/Nothing was merged/)).toBeInTheDocument();
  });

  it("re-previews when the migration switch changes", async () => {
    renderApp(<NewRollbackPage me={OP} />);
    const user = await fillAndPreview();
    await user.click(await screen.findByRole("switch", { name: /Keep database migration files/ }));
    await waitFor(() => expect(api.previewRollback).toHaveBeenLastCalledWith("octo/demo", "main", "aaaaaaa", false));
  });

  it("offers no create button when the rollback is blocked", async () => {
    api.previewRollback.mockResolvedValue(preview({ blocked: "That commit is not part of main." }));
    renderApp(<NewRollbackPage me={OP} />);
    await fillAndPreview();
    expect(await screen.findByText("That commit is not part of main.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create pull request" })).not.toBeInTheDocument();
  });

  it("shows the server's reason when creation is refused", async () => {
    api.previewRollback.mockResolvedValue(preview({ warnings: [] }));
    api.createRollbackPr.mockRejectedValue(new ApiError(409, "A rollback PR for this commit is already open.", {}));
    renderApp(<NewRollbackPage me={OP} />);
    const user = await fillAndPreview();
    await user.click(await screen.findByRole("button", { name: "Create pull request" }));
    expect(await screen.findByText("A rollback PR for this commit is already open.")).toBeInTheDocument();
  });

  it("will not preview a malformed commit id", async () => {
    renderApp(<NewRollbackPage me={OP} />);
    const user = userEvent.setup();
    await screen.findByRole("option", { name: "octo/demo" });
    await user.selectOptions(screen.getByLabelText("Repository"), "octo/demo");
    await waitFor(() => expect(screen.getByLabelText("Branch")).toHaveValue("main"));
    await user.type(screen.getByLabelText("Roll back to commit"), "xyz");
    expect(screen.getByRole("button", { name: /Preview impact/ })).toBeDisabled();
  });

  it("shows an overlay loader while previewing and while creating", async () => {
    let finishPreview!: (v: unknown) => void;
    api.previewRollback.mockReturnValue(new Promise((r) => (finishPreview = r)));
    renderApp(<NewRollbackPage me={OP} />);
    await fillAndPreview();
    expect(await screen.findByRole("status")).toHaveTextContent("Reading commits and files from GitHub");
    finishPreview(preview({ warnings: [] }));
    await screen.findByRole("button", { name: "Create pull request" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    api.createRollbackPr.mockReturnValue(new Promise(() => {}));
    await userEvent.click(screen.getByRole("button", { name: "Create pull request" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Opening the pull request on GitHub");
  });
});
