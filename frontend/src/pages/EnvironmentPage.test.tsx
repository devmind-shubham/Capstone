import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import EnvironmentPage from "./EnvironmentPage";
import type { Me } from "../api/client";

const { api } = vi.hoisted(() => ({
  api: { environments: vi.fn(), deployments: vi.fn(), candidates: vi.fn() },
}));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));

const SHA = "a".repeat(40);

beforeEach(() => {
  api.environments.mockResolvedValue([
    { name: "staging", description: "", protected: false, currentCommit: SHA, liveCommit: SHA, healthy: true, lastDeployment: null },
  ]);
  api.deployments.mockResolvedValue([]);
  api.candidates.mockResolvedValue([]);
});
afterEach(cleanup);

const renderAs = (me: Me) =>
  render(
    <MemoryRouter initialEntries={["/environments/staging"]}>
      <Routes>
        <Route path="/environments/:name" element={<EnvironmentPage me={me} />} />
      </Routes>
    </MemoryRouter>,
  );

describe("EnvironmentPage", () => {
  it("gives operators the rollback and deploy forms", async () => {
    renderAs({ username: "o", role: "operator" });
    expect(await screen.findByText("Roll back staging")).toBeInTheDocument();
    expect(screen.getByText("Deploy a new version to staging")).toBeInTheDocument();
  });

  it("shows viewers the environment but no controls", async () => {
    renderAs({ username: "v", role: "viewer" });
    expect(await screen.findByText(/Viewer account/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Target commit")).not.toBeInTheDocument();
    expect(screen.queryByText(/Deploy a new version/)).not.toBeInTheDocument();
  });

  it("warns when the running version differs from the recorded one", async () => {
    api.environments.mockResolvedValue([
      { name: "staging", description: "", protected: false, currentCommit: SHA, liveCommit: "c".repeat(40), healthy: true, lastDeployment: null },
    ]);
    renderAs({ username: "v", role: "viewer" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/differs from the recorded one/);
  });
});
