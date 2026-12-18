import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RollbackPanel from "./RollbackPanel";
import { ApiError, type CheckResult, type Environment, type Report } from "../api/client";

const { api } = vi.hoisted(() => ({
  api: { check: vi.fn(), rollback: vi.fn(), deployment: vi.fn() },
}));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));

const FULL = "a".repeat(40);
const CURRENT = "b".repeat(40);

const env = (overrides: Partial<Environment> = {}): Environment => ({
  name: "staging",
  description: "",
  protected: false,
  currentCommit: CURRENT,
  liveCommit: CURRENT,
  healthy: true,
  lastDeployment: null,
  ...overrides,
});

const checkResult = (decision: Report["decision"], findings: Report["findings"] = []): CheckResult => ({
  environment: "staging",
  commit: FULL,
  currentCommit: CURRENT,
  report: { decision, findings, aheadMigrations: [], pendingMigrations: [] },
});

async function runCheck(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Target commit"), "aaaaaaa");
  await user.click(screen.getByRole("button", { name: "Run safety check" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.deployment.mockResolvedValue({
    id: 7, environment: "staging", commitSha: FULL, kind: "rollback", previousCommit: CURRENT, status: "succeeded",
    actor: "operator", startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
    detail: { steps: [{ at: "", message: "Health checks passed", ok: true }] },
  });
});
afterEach(cleanup);

describe("RollbackPanel", () => {
  it("offers no way to start a blocked rollback and shows why", async () => {
    api.check.mockResolvedValue(
      checkResult("block", [{ severity: "block", migration: "003_drop", statement: "ALTER TABLE", reason: "drops a column and its data" }]),
    );
    const user = userEvent.setup();
    render(<RollbackPanel env={env()} candidates={[]} onChanged={() => {}} />);
    await runCheck(user);

    expect(await screen.findByText(/drops a column and its data/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Roll back to/ })).not.toBeInTheDocument();
    expect(screen.getByText(/blocked and cannot be started/)).toBeInTheDocument();
  });

  it("starts a safe rollback with the full commit id and shows progress", async () => {
    api.check.mockResolvedValue(checkResult("pass"));
    api.rollback.mockResolvedValue({ id: 7 });
    const onChanged = vi.fn();
    const user = userEvent.setup();
    render(<RollbackPanel env={env()} candidates={[]} onChanged={onChanged} />);
    await runCheck(user);

    await user.click(await screen.findByRole("button", { name: /Roll back to aaaaaaa/ }));

    expect(api.rollback).toHaveBeenCalledWith("staging", FULL, undefined, false);
    expect(await screen.findByText("Health checks passed")).toBeInTheDocument();
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("keeps the button disabled until the environment name is typed for a protected environment", async () => {
    api.check.mockResolvedValue(checkResult("pass"));
    api.rollback.mockResolvedValue({ id: 7 });
    const user = userEvent.setup();
    render(<RollbackPanel env={env({ name: "prod", protected: true })} candidates={[]} onChanged={() => {}} />);
    await runCheck(user);

    const button = await screen.findByRole("button", { name: /Roll back to/ });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/to confirm/), "pro");
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/to confirm/), "d");
    expect(button).toBeEnabled();

    await user.click(button);
    expect(api.rollback).toHaveBeenCalledWith("prod", FULL, "prod", false);
  });

  it("requires acknowledging warnings before rolling back", async () => {
    api.check.mockResolvedValue(
      checkResult("warn", [{ severity: "warn", migration: "002", statement: "", reason: "old code may write NULL and fail" }]),
    );
    api.rollback.mockResolvedValue({ id: 7 });
    const user = userEvent.setup();
    render(<RollbackPanel env={env()} candidates={[]} onChanged={() => {}} />);
    await runCheck(user);

    const button = await screen.findByRole("button", { name: /Roll back to/ });
    expect(button).toBeDisabled();
    await user.click(screen.getByLabelText(/I understand these warnings/));
    expect(button).toBeEnabled();
    await user.click(button);
    expect(api.rollback).toHaveBeenCalledWith("staging", FULL, undefined, true);
  });

  it("shows the server's report when it blocks a rollback the page thought was allowed", async () => {
    api.check.mockResolvedValue(checkResult("pass"));
    api.rollback.mockRejectedValue(
      new ApiError(422, "rollback blocked by safety checks", {
        report: { decision: "block", aheadMigrations: [], pendingMigrations: [], findings: [{ severity: "block", migration: "m", statement: "", reason: "state changed" }] },
      }),
    );
    const user = userEvent.setup();
    render(<RollbackPanel env={env()} candidates={[]} onChanged={() => {}} />);
    await runCheck(user);
    await user.click(await screen.findByRole("button", { name: /Roll back to/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("rollback blocked by safety checks");
    expect(screen.getByText(/state changed/)).toBeInTheDocument();
  });

  it("fills in a previously deployed commit when it is clicked", async () => {
    const user = userEvent.setup();
    render(<RollbackPanel env={env()} candidates={[{ commitSha: FULL, startedAt: new Date().toISOString() }]} onChanged={() => {}} />);
    await user.click(screen.getByRole("button", { name: "aaaaaaa" }));
    expect(screen.getByLabelText("Target commit")).toHaveValue(FULL);
  });
});
