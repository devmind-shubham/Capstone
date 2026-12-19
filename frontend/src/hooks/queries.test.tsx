import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { keys, useCreateRollbackPr, useDisconnectGithub, usePrRollbacks } from "./queries";
import { makeClient } from "../test/utils";

const { api } = vi.hoisted(() => ({ api: { disconnectGithub: vi.fn(), createRollbackPr: vi.fn(), prRollbacks: vi.fn() } }));
vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), api }));
afterEach(() => vi.clearAllMocks());

const wrap = (client = makeClient()) => ({ client, wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

const vars = {
  repo: "o/r", branch: "main", commit: "a".repeat(40), keepMigrations: true, title: "t", expectedHeadSha: "b".repeat(40), actor: "op",
  preview: { targetSha: "a".repeat(40), stats: { commits: 2, files: 1 }, commitsTruncated: false, commits: [], warnings: [] } as never,
};

describe("optimistic updates", () => {
  it("disconnect flips the cache immediately and restores it if the request fails", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(keys.connection, { connected: true, login: "octo" });
    const d = deferred<never>();
    api.disconnectGithub.mockReturnValue(d.promise);
    const { result } = renderHook(() => useDisconnectGithub(), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(client.getQueryData(keys.connection)).toEqual({ connected: false }));
    d.reject(new Error("boom"));
    await waitFor(() => expect(client.getQueryData(keys.connection)).toEqual({ connected: true, login: "octo" }));
  });

  it("create adds a 'creating' row at once and removes it when the server refuses", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(keys.rollbacks, [{ id: 1, repo: "x/y" }]);
    api.prRollbacks.mockResolvedValue([{ id: 1, repo: "x/y" }]);
    const d = deferred<never>();
    api.createRollbackPr.mockReturnValue(d.promise);
    const { result } = renderHook(() => useCreateRollbackPr(), { wrapper });
    act(() => result.current.mutate(vars));
    await waitFor(() => expect((client.getQueryData(keys.rollbacks) as { status?: string }[])[0].status).toBe("creating"));
    expect(client.getQueryData(keys.rollbacks) as unknown[]).toHaveLength(2);
    d.reject(new Error("conflict"));
    await waitFor(() => expect(client.getQueryData(keys.rollbacks) as unknown[]).toHaveLength(1));
  });

  it("create replaces the placeholder with the server's row after refetch", async () => {
    const { client, wrapper } = wrap();
    client.setQueryData(keys.rollbacks, []);
    api.createRollbackPr.mockResolvedValue({ id: 9 });
    api.prRollbacks.mockResolvedValue([{ id: 9, status: "created" }]);
    // The app always has the dashboard query mounted (the sidebar badge), so refetch has an observer.
    const { result } = renderHook(() => { usePrRollbacks(); return useCreateRollbackPr(); }, { wrapper });
    await act(() => result.current.mutateAsync(vars));
    await waitFor(() => expect(client.getQueryData(keys.rollbacks)).toEqual([{ id: 9, status: "created" }]));
  });
});
