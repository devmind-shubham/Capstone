import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DeployPanel from "./DeployPanel";
import { ApiError, type Environment } from "../api/client";

const { api } = vi.hoisted(() => ({ api: { deploy: vi.fn(), deployment: vi.fn() } }));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));

const env = (overrides: Partial<Environment> = {}): Environment => ({
  name: "staging", description: "", protected: false, currentCommit: null, liveCommit: null, healthy: true, lastDeployment: null, ...overrides,
});

const destructive = new ApiError(409, "this release changes the database in a way a rollback cannot undo; acknowledge to continue", {
  report: {
    decision: "warn",
    aheadMigrations: [],
    pendingMigrations: ["003_drop"],
    findings: [{ severity: "warn", migration: "003_drop", statement: "", reason: "drops a column and its data; a later rollback past this migration will be blocked" }],
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  api.deployment.mockResolvedValue({
    id: 3, environment: "staging", commitSha: "a".repeat(40), kind: "deploy", previousCommit: null, status: "succeeded", actor: "o",
    startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), detail: { steps: [{ at: "", message: "Health checks passed", ok: true }] },
  });
});
afterEach(cleanup);

describe("DeployPanel", () => {
  it("deploys straight away when the server raises no warning", async () => {
    api.deploy.mockResolvedValue({ id: 3 });
    const user = userEvent.setup();
    render(<DeployPanel env={env()} onChanged={() => {}} />);
    await user.type(screen.getByLabelText("Commit to deploy"), "aaaaaaa");
    await user.click(screen.getByRole("button", { name: "Deploy" }));
    expect(api.deploy).toHaveBeenCalledWith("staging", "aaaaaaa", undefined, false);
    expect(await screen.findByText("Health checks passed")).toBeInTheDocument();
  });

  it("shows a destructive-migration warning and only deploys after it is acknowledged", async () => {
    api.deploy.mockRejectedValueOnce(destructive).mockResolvedValueOnce({ id: 3 });
    const user = userEvent.setup();
    render(<DeployPanel env={env()} onChanged={() => {}} />);
    await user.type(screen.getByLabelText("Commit to deploy"), "aaaaaaa");
    await user.click(screen.getByRole("button", { name: "Deploy" }));

    expect(await screen.findByText(/drops a column and its data/)).toBeInTheDocument();
    const deploy = screen.getByRole("button", { name: "Deploy" });
    expect(deploy).toBeDisabled();

    await user.click(screen.getByLabelText(/later rollback past this change will be blocked/));
    expect(deploy).toBeEnabled();
    await user.click(deploy);
    expect(api.deploy).toHaveBeenLastCalledWith("staging", "aaaaaaa", undefined, true);
  });

  it("requires the environment name for a protected environment", async () => {
    const user = userEvent.setup();
    render(<DeployPanel env={env({ name: "prod", protected: true })} onChanged={() => {}} />);
    await user.type(screen.getByLabelText("Commit to deploy"), "aaaaaaa");
    const deploy = screen.getByRole("button", { name: "Deploy" });
    expect(deploy).toBeDisabled();
    await user.type(screen.getByLabelText(/to confirm/), "prod");
    expect(deploy).toBeEnabled();
  });
});
