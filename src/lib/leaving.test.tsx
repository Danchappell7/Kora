/* What stays when somebody deletes their account: which of the two is so, asked of the function that does it. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentKept, isContentKept, loadLeaving, resetLeaving, useNamesGo } from "./leaving";

const answer = (body: unknown, status = 200) => vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
const Says = ({ ask }: { ask?: boolean }) => <p>{useNamesGo(ask) ? "names go" : "names stay"}</p>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => { vi.stubEnv("VITE_SUPABASE_URL", "https://x.supabase.co/"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetLeaving(true); });

describe("asking", () => {
  it("is the new state only when both are said to be there", async () => {
    expect(await loadLeaving({ fetch: answer({ ok: true, names: true, content: true }) })).toBe(true);
    for (const o of [{ ok: true, names: false, content: false }, { ok: true, names: true, content: false }, { ok: true, names: "yes", content: 1 }]) expect(await loadLeaving({ fetch: answer(o) }), JSON.stringify(o)).toBe(false);
  });

  it("no answer, or one from a function that's older than the question, is nobody saying", async () => {
    for (const f of [answer({ error: "unauthorized" }, 401), answer("oops", 500), answer("<html>"), answer(null), answer({}), vi.fn(async () => { throw new TypeError("Failed to fetch"); })]) expect(await loadLeaving({ fetch: f })).toBeNull();
    const never = vi.fn((_u: RequestInfo | URL, i?: RequestInit) => new Promise<Response>((_, no) => i!.signal!.addEventListener("abort", () => no(new Error("aborted")))));
    expect(await loadLeaving({ fetch: never, timeoutMs: 10 })).toBeNull();
  });

  // a function from before this deletes whoever a request is from, whatever the method: the question must be nobody's
  it("never says who is asking", async () => {
    const f = answer({ ok: true, names: true, content: true });
    await loadLeaving({ fetch: f });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://x.supabase.co/functions/v1/delete-account?action=about");
    expect(init).toEqual({ signal: expect.any(AbortSignal), credentials: "omit" });
  });
});

describe("useNamesGo", () => {
  it("is the old state until the answer is in, asks once for everybody, and keeps the answer", async () => {
    resetLeaving(null);
    const f = answer({ ok: true, names: true, content: true }); vi.stubGlobal("fetch", f);
    render(<><Says /><Says /></>);
    expect(screen.getAllByText("names stay")).toHaveLength(2);
    await waitFor(() => expect(screen.getAllByText("names go")).toHaveLength(2));
    render(<Says />); expect(screen.getAllByText("names go")).toHaveLength(3); expect(f).toHaveBeenCalledTimes(1);
  });

  it("stays the old state when nobody answers, and asks again the next time it's needed", async () => {
    resetLeaving(null);
    vi.stubGlobal("fetch", answer({ error: "unauthorized" }, 401));
    const { unmount } = render(<Says />); await settle(); expect(screen.getByText("names stay")).toBeInTheDocument(); unmount();
    vi.stubGlobal("fetch", answer({ ok: true, names: true, content: true }));
    render(<Says />); expect(await screen.findByText("names go")).toBeInTheDocument();
  });

  it("a page that has been open for a while asks again, and as soon as the panel that deletes is opened; the last answer stands until then", async () => {
    const f = answer({ ok: true, names: false, content: false }); vi.stubGlobal("fetch", f);
    const Panel = ({ open }: { open: boolean }) => <p>{useNamesGo(true, open) ? "names go" : "names stay"}</p>;
    resetLeaving(true); const { rerender, unmount } = render(<Panel open={false} />); rerender(<Panel open />); await settle();
    expect(f).not.toHaveBeenCalled(); expect(screen.getByText("names go")).toBeInTheDocument();     // (just answered)
    resetLeaving(true, Date.now() - 61_000); rerender(<Panel open={false} />);
    expect(screen.getByText("names go")).toBeInTheDocument(); expect(await screen.findByText("names stay")).toBeInTheDocument(); expect(f).toHaveBeenCalledTimes(1); unmount();
  });

  it("doesn't ask before it's needed", async () => {
    resetLeaving(null);
    const f = answer({ ok: true, names: true, content: true }); vi.stubGlobal("fetch", f);
    const { rerender } = render(<Says ask={false} />); await settle(); expect(f).not.toHaveBeenCalled();
    rerender(<Says ask />); expect(await screen.findByText("names go")).toBeInTheDocument();
  });

  it("the demo has it, without asking", async () => {
    vi.resetModules();
    const f = vi.fn(); vi.stubGlobal("fetch", f);
    const fresh = await import("./leaving");
    const Demo = () => <p>{fresh.useNamesGo() ? "names go" : "names stay"}</p>;
    render(<Demo />); expect(screen.getByText("names go")).toBeInTheDocument(); await settle(); expect(f).not.toHaveBeenCalled();
  });
});

it("both ways of not being able to are said the same, with a way on", () => {
  expect(["content_unavailable", "content_failed", "unauthorized", undefined].map(isContentKept)).toEqual([true, true, false, false]);
  expect(new ContentKept().message).toBe("Your comments and files can’t be deleted right now, so nothing has been deleted. Try again in a few minutes, or untick the box to delete your account without them.");
});
