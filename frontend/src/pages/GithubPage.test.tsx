import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import GithubPage from "./GithubPage";
import { ApiError } from "../api/client";
import { renderApp } from "../test/utils";

const { api } = vi.hoisted(() => ({ api: { githubConnection: vi.fn(), connectGithub: vi.fn(), disconnectGithub: vi.fn() } }));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const OP = { username: "o", role: "operator" as const };
const TOKEN = "github_pat_" + "x".repeat(30);

describe("GithubPage", () => {
  it("connects with a token and clears the field", async () => {
    api.githubConnection.mockResolvedValueOnce({ connected: false }).mockResolvedValue({ connected: true, login: "octo" });
    api.connectGithub.mockResolvedValue({ connected: true, login: "octo" });
    renderApp(<GithubPage me={OP} />);
    const user = userEvent.setup();
    const field = await screen.findByLabelText("Token");
    expect(screen.getByRole("button", { name: "Connect" })).toBeDisabled();
    await user.type(field, TOKEN);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(api.connectGithub).toHaveBeenCalledWith(TOKEN);
    expect(await screen.findByText("octo")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Replace token")).toHaveValue(""));
  });

  it("shows GitHub's rejection", async () => {
    api.githubConnection.mockResolvedValue({ connected: false });
    api.connectGithub.mockRejectedValue(new ApiError(422, "GitHub rejected the token.", {}));
    renderApp(<GithubPage me={OP} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Token"), TOKEN);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("GitHub rejected the token.");
  });

  it("disconnects at once (optimistically)", async () => {
    api.githubConnection.mockResolvedValue({ connected: true, login: "octo" });
    api.disconnectGithub.mockReturnValue(new Promise(() => {})); // never answers
    renderApp(<GithubPage me={OP} />);
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
  });

  it("gives viewers no controls", async () => {
    api.githubConnection.mockResolvedValue({ connected: false });
    renderApp(<GithubPage me={{ username: "v", role: "viewer" }} />);
    expect(await screen.findByText(/Ask an operator/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Token")).not.toBeInTheDocument();
  });

  it("shows an overlay loader while GitHub checks the token, then removes it", async () => {
    api.githubConnection.mockResolvedValue({ connected: false });
    let finish!: (v: unknown) => void;
    api.connectGithub.mockReturnValue(new Promise((r) => (finish = r)));
    renderApp(<GithubPage me={OP} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Token"), TOKEN);
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Verifying your token with GitHub");
    finish({ connected: true, login: "octo" });
    await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  });
});
