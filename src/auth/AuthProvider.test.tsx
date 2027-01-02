/* AuthProvider in Supabase mode, against a fake client. */
import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { StrictMode, useState } from "react";

const h = vi.hoisted(() => {
  const listeners = new Set<(event: string, session: unknown) => void>();
  const state = { session: null as null | { user: { id: string; email: string; user_metadata: Record<string, unknown> } } };
  const auth = {
    getSession: vi.fn(async () => ({ data: { session: state.session } })),
    onAuthStateChange: vi.fn((cb: (event: string, session: unknown) => void) => {
      listeners.add(cb);
      return { data: { subscription: { unsubscribe: () => listeners.delete(cb) } } };
    }),
    verifyOtp: vi.fn(),
    resetPasswordForEmail: vi.fn(async () => ({ data: {}, error: null })),
    signOut: vi.fn(async (): Promise<{ error: unknown }> => ({ error: null })),
    getUser: vi.fn(async (): Promise<{ data: { user: unknown }; error: unknown }> => ({ data: { user: state.session?.user ?? null }, error: null })),
    updateUser: vi.fn(async () => ({ data: {}, error: null })),
    signInWithOAuth: vi.fn(async (_: unknown) => ({ data: { url: "https://x.supabase.co/auth/v1/authorize?provider=google" }, error: null })),
    exchangeCodeForSession: vi.fn(async (_: string): Promise<{ data: unknown; error: { message: string } | null }> => ({ data: {}, error: null })),
    storageKey: "sb-x-auth-token",
    signInWithIdToken: vi.fn(),
    linkIdentity: vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: {}, error: null })),
  };
  const flush = vi.fn(async (): Promise<number> => 0);
  const attach = vi.fn(async (..._: unknown[]): Promise<unknown> => ({ title: "Call the printer" }));
  const invoke = vi.fn(async (): Promise<{ data: unknown; error: unknown }> => ({ data: {}, error: null }));
  const stopPush = vi.fn();
  const watchPush = vi.fn(() => stopPush);
  const disablePush = vi.fn(async () => {});
  return { auth, listeners, state, flush, attach, invoke, stopPush, watchPush, disablePush };
});
vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: { auth: h.auth, functions: { invoke: h.invoke } } }));
vi.mock("../data/store", () => ({ store: { flushQueue: h.flush, attachOnce: h.attach } }));
vi.mock("../lib/push", () => ({ watchPushSession: h.watchPush, disablePush: h.disablePush }));

type Mod = typeof import("./AuthProvider");
async function boot(url: string) {
  window.history.replaceState(null, "", url);
  vi.resetModules();
  const mod: Mod = await import("./AuthProvider");
  const { offlineQueue } = await import("../lib/offlineQueue");
  // jsdom can't navigate — record reloads instead
  const { pageNav } = await import("./localData");
  const nav = { reload: vi.spyOn(pageNav, "reload").mockImplementation(() => {}), restart: vi.spyOn(pageNav, "restart").mockImplementation(() => {}) };
  function Probe() {
    const a = mod.useAuth();
    const [reset, setReset] = useState("");
    return (
      <div>
        <span data-testid="recovery">{String(a.recovery)}</span>
        <span data-testid="reason">{a.passwordReason ?? "none"}</span>
        <span data-testid="link-error">{a.linkError?.kind ?? "none"}</span>
        <span data-testid="user">{a.user?.id ?? "none"}</span>
        <span data-testid="link-words">{a.linkError?.message ?? ""}</span>
        <span data-testid="loading">{String(a.loading)}</span>
        <button onClick={() => { a.verifyLink(); }}>verify</button>
        <button onClick={a.dropLink}>another account</button>
        <button onClick={async () => { const r = await a.signInWithApple(); setReset(JSON.stringify(r)); }}>apple</button>
        <button onClick={async () => { const r = await a.connectApple(); setReset(JSON.stringify(r)); }}>connect</button>
        <button onClick={a.signOut}>sign out</button>
        <button onClick={() => { void a.signOut({ discardUnsynced: true }); }}>deleted it here</button>
        <button onClick={async () => { const r = await a.resetPassword("sam@company.com"); setReset(r.error ?? "sent"); }}>reset</button>
        <span data-testid="reset">{reset}</span>
        <button onClick={async () => { const r = await a.signInWithGoogle({ hd: "acme.co.uk" }); setReset(r.closed ? "closed" : r.error ?? "in"); }}>google</button>
      </div>
    );
  }
  // let the stored-session read settle inside act()
  await act(async () => { render(<mod.AuthProvider><Probe /></mod.AuthProvider>); });
  return { offlineQueue, nav };
}
const signedIn = (id = "u1") => { h.state.session = { user: { id, email: `${id}@company.com`, user_metadata: {} } }; };
const emit = (event: string) => act(async () => { h.listeners.forEach((l) => l(event, h.state.session)); });
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
  h.state.session = null;
  h.listeners.clear();
  vi.clearAllMocks();
  h.flush.mockImplementation(async () => 0);
  localStorage.clear();
  sessionStorage.clear();
});

describe("scanner-safe email links", () => {
  it("holds the invite screen without spending the token, then verifies on click and asks for a password", async () => {
    h.auth.verifyOtp.mockImplementation(async () => {
      h.state.session = { user: { id: "u-new", email: "new@company.com", user_metadata: {} } };
      return { data: { session: h.state.session, user: h.state.session.user }, error: null };
    });
    await boot("/?token_hash=th1&type=invite");
    expect(text("recovery")).toBe("true");
    await new Promise((r) => setTimeout(r, 20));
    expect(h.auth.verifyOtp).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("verify"));
    await waitFor(() => expect(text("reason")).toBe("invite"));
    expect(h.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "th1", type: "invite" });
    expect(text("recovery")).toBe("true");
    expect(text("user")).toBe("u-new");
    // survives a reload, and the spent token is gone from the address bar
    expect(sessionStorage.getItem("kanbo-needs-password")).toBe("invite");
    expect(window.location.search).toBe("");
  });

  it("sends an expired link to the 'send a new one' path", async () => {
    h.auth.verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error: { name: "AuthApiError", status: 403, code: "otp_expired", message: "Email link is invalid or has expired" } });
    await boot("/?token_hash=old&type=recovery");
    fireEvent.click(screen.getByText("verify"));
    await waitFor(() => expect(text("link-error")).toBe("expired"));
    expect(text("recovery")).toBe("false");
  });

  it("explains an expired implicit link from the URL hash and tidies the address bar", async () => {
    await boot("/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    expect(text("link-error")).toBe("expired");
    await waitFor(() => expect(window.location.hash).toBe(""));
  });

  it("keeps the set-password screen across a reload while signed in", async () => {
    sessionStorage.setItem("kanbo-needs-password", "recovery");
    h.state.session = { user: { id: "u1", email: "sam@company.com", user_metadata: {} } };
    await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    expect(text("recovery")).toBe("true");
    expect(text("reason")).toBe("recovery");
  });
});

describe("sign-out on a shared device", () => {
  it("asks before discarding edits that won't sync, and clears them when confirmed", async () => {
    signedIn();
    const { offlineQueue, nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.enqueueUpdate("t1", { title: "offline edit" });
    localStorage.setItem("kanbo-offline-snapshot", JSON.stringify({ uid: "u1" }));

    fireEvent.click(screen.getByText("sign out"));
    const dialog = await screen.findByRole("alertdialog");
    // it really tries to sync first
    expect(dialog).toHaveTextContent(/Syncing your changes/);
    expect(h.flush).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(h.auth.signOut).not.toHaveBeenCalled();
    expect(offlineQueue.size()).toBe(1);

    fireEvent.click(screen.getByText("sign out"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and discard" }));
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
    await waitFor(() => expect(offlineQueue.size()).toBe(0));
    expect(localStorage.getItem("kanbo-offline-snapshot")).toBeNull();
    expect(nav.restart).toHaveBeenCalled();
  });

  it("what they throw away is gone before another tab can hear of the sign-out, and set it aside", async () => {
    signedIn();
    const { offlineQueue, nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.setUser("u1"); offlineQueue.enqueueUpdate("t1", { title: "offline edit" }, "u1");
    localStorage.setItem("kanbo-offline-stash-u1", JSON.stringify([{ id: "q-0" }]));
    const kept = () => ["kanbo-offline-queue:u1", "kanbo-offline-stash-u1"].map((k) => localStorage.getItem(k));
    expect(kept()).not.toContain(null);
    let then: (string | null)[] = [];
    h.auth.signOut.mockImplementationOnce(async () => { then = kept(); return { error: null }; });
    fireEvent.click(screen.getByText("sign out"));
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and discard" }));
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    expect([then, kept()]).toEqual([[null, null], [null, null]]);
  });

  it("a session that has ended elsewhere: nothing's asked, and what waits is kept for their next sign-in here", async () => {
    signedIn();
    const { offlineQueue, nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.setUser("u1"); offlineQueue.enqueueUpdate("t1", { title: "offline edit" }, "u1");
    h.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status: 403, code: "session_not_found", message: "Session from session_id claim in JWT does not exist" } });
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect([offlineQueue.size(), offlineQueue.currentUser()]).toEqual([0, null]); // (nobody's here now…)
    offlineQueue.setUser("u1");
    expect(offlineQueue.all()).toEqual([expect.objectContaining({ kind: "update", patch: { title: "offline edit" } })]); // (…and it's theirs when they're back)
  });

  it("a session that ends while the question is up isn't an answer to it: what waits is kept", async () => {
    signedIn();
    const { offlineQueue, nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.setUser("u1"); offlineQueue.enqueueUpdate("t1", { title: "offline edit" }, "u1");
    fireEvent.click(screen.getByText("sign out"));
    await screen.findByRole("alertdialog");
    h.state.session = null;
    await act(async () => { offlineQueue.setUser(null); }); // (what the store does as it hears of it)
    await emit("SIGNED_OUT");
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    offlineQueue.setUser("u1");
    expect(offlineQueue.size()).toBe(1);
  });

  it("syncs unsaved edits and then carries on signing out", async () => {
    signedIn();
    const { offlineQueue } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.enqueueUpdate("t1", { title: "dropped mid-flight" });
    h.flush.mockImplementation(async () => { offlineQueue.clear(); return 1; });

    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
    expect(h.flush).toHaveBeenCalledTimes(1);
  });

  it("on the website the window never speaks of pictures, not even as the last change is saved", async () => {
    signedIn(); const { offlineQueue } = await boot("/"); await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.enqueueUpdate("t1", { title: "dropped mid-flight" }); let save = () => {};
    h.flush.mockImplementation(() => new Promise((r) => { save = () => { offlineQueue.clear(); r(1); }; }));
    const shown = new Set<string>(), look = () => { const t = screen.queryByRole("alertdialog")?.textContent; if (t) shown.add(t); };
    const watch = new MutationObserver(look); watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    fireEvent.click(screen.getByText("sign out")); await screen.findByRole("alertdialog");
    await act(async () => { offlineQueue.clear(); }); look(); await act(async () => { save(); }); await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled()); watch.disconnect();
    expect([...shown]).toEqual([expect.stringMatching(/^Syncing your changes…Saving 1 change before you sign out\./)]);
  });

  it("says honestly when the sync failed and offers to try again", async () => {
    signedIn();
    const { offlineQueue } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.enqueueUpdate("t1", { title: "keeps failing" });
    h.flush.mockRejectedValueOnce(new Error("500"));

    fireEvent.click(screen.getByText("sign out"));
    const retry = await screen.findByRole("button", { name: /Try again/ }, { timeout: 2000 });
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/couldn’t save 1 change/);
    expect(screen.getByRole("alertdialog")).not.toHaveTextContent(/Syncing/);
    h.flush.mockImplementation(async () => { offlineQueue.clear(); return 1; });
    fireEvent.click(retry);
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
  });

  describe("in the phone app, with pictures that aren't on their task yet", () => {
    type Item = { id: string; user: string; title: string; task?: string; no?: boolean; reply?: boolean; sent: number; files: { id: string; name: string; mime: string; size: number }[]; words?: string };
    let kept: Item[], asked: string[], share: () => unknown; const w = window as { Capacitor?: unknown };
    const pictures = (many: number): Item => ({ id: "w1", user: "u1", title: "Call the printer", task: "t1", sent: 0, files: Array.from({ length: many }, (_, i) => ({ id: `f${i}`, name: `Picture ${i + 1}.jpg`, mime: "image/jpeg", size: 1 })) });
    beforeEach(() => { asked = []; share = () => ({ activityType: "" }); h.attach.mockImplementation(async () => ({ title: "Call the printer" })); w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", addListener: () => {}, nativePromise: async (p: string, m: string, o: { user?: string; file?: string; all?: boolean }) => {
      asked.push(`${p}.${m}`); if (p === "Share") return share(); if (p !== "Brought") return {}; if (m === "out") return { files: ["file:///cache/brought/1/Picture 1.jpg"] };
      if (m === "done") { kept = kept.map((i) => ({ ...i, files: i.files.filter((f) => f.id !== o.file) })).filter((i) => i.files.length); return {}; }
      if (m === "forget") { kept = kept.map((i) => (i.user === o.user && !o.all ? { ...i, files: [] } : i)).filter((i) => i.user !== o.user || (!o.all && !i.task)); return {}; }
      const mine = kept.filter((i) => i.user === o.user); return m === "list" ? { tasks: mine.filter((i) => !i.task && !i.no).length, items: mine.filter((i) => i.no || i.files.length) } : { data: "eA==" };
    } }; });
    afterEach(() => { delete w.Capacitor; });
    const inKanbo = async () => { const b = await boot("/"); await waitFor(() => expect(text("user")).toBe("u1")); const { keepBrought } = await import("../lib/brought"); return { ...b, keepBrought }; };

    it("they're added first, and then it carries on signing out", async () => {
      signedIn(); kept = []; const { keepBrought, nav } = await inKanbo(); const stop = keepBrought("u1", () => {}); kept = [pictures(2)];
      fireEvent.click(screen.getByText("sign out")); await waitFor(() => expect(nav.restart).toHaveBeenCalled(), { timeout: 3000 });
      expect(h.attach).toHaveBeenCalledTimes(2); expect(kept).toEqual([]); expect(asked).not.toContain("Brought.forget"); stop();
      // (files that went to the phone's sheet, and a card that was read for nobody, go from the phone as well)
      expect(asked).toEqual(expect.arrayContaining(["Filesystem.rmdir", "KanboCards.forget"]));
    });
    it("they can't be: it says so, in their own words; staying keeps them, and signing out takes them along, for nobody else to have", async () => {
      signedIn(); kept = [pictures(2), { ...pictures(1), id: "w2", user: "u2" }]; h.attach.mockResolvedValue("later");
      const { keepBrought, nav, offlineQueue } = await inKanbo(); const stop = keepBrought("u1", () => {});
      fireEvent.click(screen.getByText("sign out")); await screen.findByRole("button", { name: /Try again/ }, { timeout: 3000 });
      expect(screen.getByRole("alertdialog", { name: "Your pictures aren’t in Kanbo yet" })).toHaveTextContent("Kanbo couldn’t add 2 pictures just now. Try again, or stay signed in and Kanbo adds them later. Signing out now discards them.");
      fireEvent.click(screen.getByRole("button", { name: "Stay signed in" })); await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(kept).toHaveLength(2); expect(h.auth.signOut).not.toHaveBeenCalled();
      offlineQueue.enqueueUpdate("t1", { title: "offline edit" }); h.flush.mockRejectedValue(new Error("500"));
      fireEvent.click(screen.getByText("sign out")); await screen.findByRole("button", { name: /Try again/ }, { timeout: 3000 });
      expect(screen.getByRole("alertdialog")).toHaveTextContent("couldn’t save 1 change and 2 pictures");
      fireEvent.click(screen.getByRole("button", { name: "Sign out and discard" })); await waitFor(() => expect(nav.restart).toHaveBeenCalled());
      expect(kept.map((i) => i.user)).toEqual(["u2"]); h.attach.mockResolvedValue({ title: "Call the printer" }); stop();
    });
    it("their task has gone: it says so and promises no later, they can be kept somewhere else, and nothing goes before they sign out", async () => {
      signedIn(); kept = [pictures(1)]; h.attach.mockResolvedValue("gone"); const { keepBrought, nav } = await inKanbo(); const stop = keepBrought("u1", () => {});
      fireEvent.click(screen.getByText("sign out")); const ask = await screen.findByRole("alertdialog", { name: "Your picture couldn’t be added" }, { timeout: 3000 });
      expect(ask).toHaveTextContent("“Call the printer” isn’t there any more, or you can’t change it. Its picture is still on this phone. Signing out deletes it.");
      expect(ask).not.toHaveTextContent(/later|just now/); await act(async () => { await new Promise((r) => setTimeout(r, 800)); }); expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
      share = () => { throw new Error("Share canceled"); }; await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Keep it somewhere else" })); }); expect(ask).not.toHaveTextContent("Once you’ve");
      share = () => { throw new Error("no room"); }; await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Keep it somewhere else" })); }); expect(screen.getByRole("alert")).toHaveTextContent("couldn’t open it");
      share = () => ({ activityType: "" }); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Keep it somewhere else" })); }); expect(ask).toHaveTextContent("Once you’ve saved it, you can sign out.");
      expect(kept).toHaveLength(1); expect(asked).not.toContain("Brought.drop"); expect(h.auth.signOut).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Sign out and discard" })); await waitFor(() => expect(nav.restart).toHaveBeenCalled()); expect(kept).toEqual([]); stop();
    });
    it("…also when they'd been asked about it before and had closed the question; and back from the bin meanwhile, it goes after all", async () => {
      signedIn(); kept = [pictures(1)]; h.attach.mockResolvedValue("gone"); const { keepBrought, nav } = await inKanbo(), { notNow, stuckNow } = await import("../lib/brought"); const stop = keepBrought("u1", () => {});
      await waitFor(() => expect(stuckNow()).not.toBeNull()); notNow(stuckNow()!);
      fireEvent.click(screen.getByText("sign out")); expect(await screen.findByRole("alertdialog", { name: "Your picture couldn’t be added" })).toHaveTextContent("isn’t there any more");
      fireEvent.click(screen.getByRole("button", { name: "Stay signed in" })); await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull()); expect(kept).toHaveLength(1);
      h.attach.mockResolvedValue({ title: "Call the printer" }); fireEvent.click(screen.getByText("sign out")); await waitFor(() => expect(nav.restart).toHaveBeenCalled(), { timeout: 3000 }); expect(kept).toEqual([]); stop();
    });
    it("one can still go, one was never added, and one is a file Kanbo won't have: each in its own words", async () => {
      signedIn(); kept = [{ ...pictures(1), id: "w2", title: "Order the sign", task: undefined, no: true }, { ...pictures(1), id: "w3", title: "Paint the door", files: [{ id: "f9", name: "Film.mov", mime: "video/quicktime", size: 1 }] }, { ...pictures(2), files: pictures(3).files.slice(1) }];
      h.attach.mockImplementation(async (...a) => ((a[1] as { id: string }).id === "f9" ? "no" : "later")); const { keepBrought } = await inKanbo(); const stop = keepBrought("u1", () => {});
      fireEvent.click(screen.getByText("sign out")); await screen.findByRole("button", { name: /Try again/ }, { timeout: 3000 }); const ask = screen.getByRole("alertdialog", { name: "Your pictures aren’t in Kanbo yet" });
      expect(ask).toHaveTextContent("Kanbo couldn’t add 2 pictures just now."); expect(ask).toHaveTextContent("Kanbo couldn’t add the task you shared, or it has been deleted since. Its picture is still on this phone.");
      expect(ask).toHaveTextContent("Kanbo couldn’t take “Film.mov” for “Paint the door”, so it’s still on this phone."); expect(screen.getAllByRole("button", { name: "Keep it somewhere else" })).toHaveLength(2); stop();
    });
    it("tasks of only words that still wait: it asks, says how many, and that they stay for them; signing out throws nothing away", async () => {
      signedIn(); kept = [1, 2, 3].map((n) => ({ ...pictures(0), id: `w${n}`, task: undefined })); const { nav } = await inKanbo(), off = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      fireEvent.click(screen.getByText("sign out")); const ask = await screen.findByRole("alertdialog", { name: "Your tasks aren’t in Kanbo yet" }, { timeout: 3000 });
      expect(ask).toHaveTextContent("3 tasks you added here haven’t reached Kanbo yet. If you sign out, they stay on this phone, and they’re added when you sign in here again."); expect(ask).not.toHaveTextContent(/discard|lost|deletes/);
      fireEvent.click(screen.getByRole("button", { name: "Stay signed in" })); await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull()); expect(h.auth.signOut).not.toHaveBeenCalled();
      kept.push({ ...pictures(0), id: "w9", task: undefined, no: true, words: "Order the sign" }); fireEvent.click(screen.getByText("sign out")); expect(await screen.findByRole("alertdialog")).toHaveTextContent("Kanbo couldn’t add 1 task you wrote. It stays on this phone, and you’re asked about it when you sign in here again.");
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })); await waitFor(() => expect(nav.restart).toHaveBeenCalled()); expect(kept).toHaveLength(4); expect(asked).not.toContain("Brought.forget"); off.mockRestore();
    });
    it("a reply that Kanbo wouldn't have, and nothing else: it's called a reply, and stays", async () => {
      signedIn(); kept = [{ ...pictures(0), id: "w1", task: undefined, no: true, reply: true, words: "The large one" }]; const { nav } = await inKanbo();
      fireEvent.click(screen.getByText("sign out")); const ask = await screen.findByRole("alertdialog", { name: "Your reply isn’t in Kanbo" }, { timeout: 3000 });
      expect(ask).toHaveTextContent("A reply you wrote couldn’t be sent. It stays on this phone, and you’re asked about it when you sign in here again."); expect(ask).not.toHaveTextContent(/task|discard/);
      fireEvent.click(screen.getByRole("button", { name: "Sign out" })); await waitFor(() => expect(nav.restart).toHaveBeenCalled()); expect(kept).toHaveLength(1); expect(asked).not.toContain("Brought.forget");
    });
    it("a picture whose task waits as well: the picture goes when they say so, the task stays, and both are said", async () => {
      signedIn(); kept = [{ ...pictures(1), task: undefined }]; const { nav } = await inKanbo(); const off = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      fireEvent.click(screen.getByText("sign out")); const ask = await screen.findByRole("alertdialog", { name: "Your picture isn’t in Kanbo yet" }, { timeout: 3000 }); expect(ask).toHaveTextContent("If you sign out now, it’ll be lost."); expect(ask).toHaveTextContent("1 task you added here hasn’t reached Kanbo yet. If you sign out, it stays on this phone,");
      fireEvent.click(screen.getByRole("button", { name: "Sign out and discard" })); await waitFor(() => expect(nav.restart).toHaveBeenCalled()); expect(kept).toMatchObject([{ id: "w1", files: [] }]); off.mockRestore();
    });
    it.each(["deleted it here", "sign out"])("their account has been deleted (%s): nothing is asked, and everything of theirs goes from the phone, words included; nobody else's does", async (how) => {
      signedIn(); kept = [{ ...pictures(1), task: undefined }, { ...pictures(0), id: "w2", task: undefined }, { ...pictures(0), id: "w3", no: true, task: undefined }, { ...pictures(0), id: "w4", user: "u2", task: undefined }]; const { nav } = await inKanbo();
      if (how === "sign out") h.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status: 403, code: "user_not_found", message: "User from sub claim in JWT does not exist" } });
      fireEvent.click(screen.getByText(how)); await waitFor(() => expect(nav.restart).toHaveBeenCalled()); expect(screen.queryByRole("alertdialog")).toBeNull(); expect(kept.map((i) => i.id)).toEqual(["w4"]);
    });
    it("a session that has ended elsewhere: nothing's asked, and they're there for their next sign-in here", async () => {
      signedIn(); kept = [pictures(1)]; const { nav } = await inKanbo();
      h.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status: 403, code: "session_not_found", message: "Session does not exist" } });
      fireEvent.click(screen.getByText("sign out")); await waitFor(() => expect(nav.restart).toHaveBeenCalled());
      expect(screen.queryByRole("alertdialog")).toBeNull(); expect(kept).toHaveLength(1);
    });
  });

  it("signs straight out when nothing is waiting to sync", async () => {
    signedIn();
    await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("runs the push sign-out guard for the life of the page, and drops this device's push before signing out", async () => {
    signedIn();
    await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    expect(h.watchPush).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
    expect(h.disablePush).toHaveBeenCalledTimes(1);
    expect(h.disablePush.mock.invocationCallOrder[0]).toBeLessThan(h.auth.signOut.mock.invocationCallOrder[0]);
  });

  it("in the phone app “Scan a card” goes from the icon before they're signed out", async () => {
    const said: string[] = []; h.auth.signOut.mockImplementationOnce(async () => { said.push("signed out"); return { error: null }; });
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", nativePromise: async (_: string, m: string, o: { open?: boolean }) => { if (m === "scan") said.push(`scan ${o.open}`); return {}; } };
    try {
      signedIn(); await boot("/"); await waitFor(() => expect(text("user")).toBe("u1")); expect(said).toEqual([]);
      fireEvent.click(screen.getByText("sign out")); await waitFor(() => expect(said).toEqual(["scan false", "signed out"]));
    } finally { delete (window as { Capacitor?: unknown }).Capacitor; }
  });

  it("signs out of this device only, and forgets unsent comments and unsaved task text", async () => {
    signedIn();
    const { nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    sessionStorage.setItem("kanbo-draft:u1:t1", "half a comment");
    sessionStorage.setItem("kanbo-unsaved:u1:t1:description", "half a description");
    sessionStorage.setItem("kanbo-something-else", "kept");
    localStorage.setItem("kanbo-crm-drafts", "a half-written email");
    sessionStorage.setItem("kanbo-crm-chat:ws:u1", "what they asked");
    localStorage.setItem("kanbo-crm-theme", "dark");
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    expect(h.auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(sessionStorage.getItem("kanbo-draft:u1:t1")).toBeNull();
    expect(sessionStorage.getItem("kanbo-unsaved:u1:t1:description")).toBeNull();
    expect(sessionStorage.getItem("kanbo-something-else")).toBe("kept");
    expect(localStorage.getItem("kanbo-crm-drafts")).toBeNull();
    expect(sessionStorage.getItem("kanbo-crm-chat:ws:u1")).toBeNull();
    expect(localStorage.getItem("kanbo-crm-theme")).toBe("dark");
  });

  it("doesn't ask about unsynced edits once the account no longer exists", async () => {
    signedIn();
    const { offlineQueue } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    offlineQueue.enqueueUpdate("t1", { title: "can never sync" });
    h.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status: 403, code: "user_not_found", message: "User from sub claim in JWT does not exist" } });
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(offlineQueue.size()).toBe(0);
  });

  it("still signs out when the logout request fails (offline): the stored session is removed", async () => {
    signedIn();
    localStorage.setItem("sb-abcd-auth-token", JSON.stringify({ access_token: "a", refresh_token: "r" }));
    const { nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    h.auth.signOut.mockResolvedValueOnce({ error: { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" } });
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    // the reload would otherwise sign the same person straight back in
    expect(localStorage.getItem("sb-abcd-auth-token")).toBeNull();
  });

  it("leaves the stored session to supabase-js when logout succeeds", async () => {
    signedIn();
    localStorage.setItem("sb-abcd-auth-token", "{}");
    const { nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    // (the fake client doesn't remove it; we only step in when logout failed)
    expect(localStorage.getItem("sb-abcd-auth-token")).toBe("{}");
  });
});

describe("switching accounts on one device", () => {
  it("reloads before showing a different account than the one this device last held", async () => {
    localStorage.setItem("kanbo-local-owner", "user-a");
    localStorage.setItem("kanbo-filters:my", JSON.stringify({ priority: "high" }));
    signedIn("user-b");
    const { nav } = await boot("/");
    await waitFor(() => expect(nav.reload).toHaveBeenCalled());
    expect(text("user")).toBe("none");
    expect(localStorage.getItem("kanbo-filters:my")).toBeNull();
    expect(localStorage.getItem("kanbo-local-owner")).toBe("user-b");
  });

  it("parks this tab's edits when the session ends elsewhere, so the next account can't replay them", async () => {
    signedIn("user-a");
    const { offlineQueue, nav } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("user-a"));
    offlineQueue.enqueueUpdate("t1", { title: "A's edit" });
    offlineQueue.enqueueDelete("t2");

    h.state.session = null;
    await emit("SIGNED_OUT"); // signed out in another tab
    expect(text("user")).toBe("none");
    expect(offlineQueue.size()).toBe(0);

    signedIn("user-b");
    await emit("SIGNED_IN"); // someone else signs in (here or in another tab)
    expect(nav.reload).toHaveBeenCalled();
    expect(text("user")).toBe("none");
    expect(offlineQueue.size()).toBe(0);
    expect(JSON.parse(localStorage.getItem("kanbo-offline-stash-user-a") || "[]")).toHaveLength(2);
  });

  it("treats the stored session vanishing (another tab signed out offline) as a sign-out here too", async () => {
    signedIn("user-a");
    const { offlineQueue } = await boot("/");
    await waitFor(() => expect(text("user")).toBe("user-a"));
    offlineQueue.enqueueUpdate("t1", { title: "A's edit" });
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "sb-abcd-auth-token", oldValue: "{}", newValue: null })); });
    expect(text("user")).toBe("none");
    expect(offlineQueue.size()).toBe(0);
    expect(JSON.parse(localStorage.getItem("kanbo-offline-stash-user-a") || "[]")).toHaveLength(1);
  });

  it("forgets an old link error once someone is signed in", async () => {
    signedIn();
    await boot("/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
    await waitFor(() => expect(text("user")).toBe("u1"));
    expect(text("link-error")).toBe("none");
  });

  it("sends an expired confirmation link to sign-in rather than password reset", async () => {
    h.auth.verifyOtp.mockResolvedValue({ data: { session: null, user: null }, error: { name: "AuthApiError", status: 403, code: "otp_expired", message: "Email link is invalid or has expired" } });
    await boot("/?token_hash=old&type=signup");
    fireEvent.click(screen.getByText("verify"));
    await waitFor(() => expect(text("link-error")).toBe("confirm-expired"));
  });
});

describe("a sign-in that can't be renewed just now", () => {
  const KEPT = JSON.stringify({ refresh_token: "r1", access_token: "a1", expires_at: 1, user: { id: "u1", email: "u1@company.com", user_metadata: {} } });
  const dropped = { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" };
  const keep = () => { localStorage.setItem("sb-test-auth", KEPT); Object.assign(h.auth, { storage: localStorage, storageKey: "sb-test-auth" }); };
  const signal = (on: boolean) => vi.spyOn(navigator, "onLine", "get").mockReturnValue(on);
  const { storage, storageKey } = h.auth as { storage?: unknown; storageKey?: unknown };
  afterEach(() => { Object.assign(h.auth, { storage, storageKey }); vi.restoreAllMocks(); h.auth.getSession.mockImplementation(async () => ({ data: { session: h.state.session } })); });

  it("without a signal, opens at once with who's kept here, though the library is still trying", async () => {
    keep(); signal(false);
    h.auth.getSession.mockImplementation(() => new Promise(() => {}));
    await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
  });

  it("with a weak one, after a moment", async () => {
    keep(); signal(true);
    h.auth.getSession.mockImplementation(() => new Promise(() => {}));
    await boot("/");
    expect(text("user")).toBe("none");
    await waitFor(() => expect(text("user")).toBe("u1"), { timeout: 3000 });
  });

  it("the phone app doesn't wait for it; if the server then says no, they're out", async () => {
    keep(); signal(true);
    (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", nativePromise: async () => ({}) };
    let say = (_: unknown) => {};
    h.auth.getSession.mockImplementation(() => new Promise((r) => { say = r as typeof say; }));
    try {
      await boot("/");
      await waitFor(() => expect(text("user")).toBe("u1"), { timeout: 700 });
      await act(async () => { say({ data: { session: null }, error: { name: "AuthApiError", status: 400, message: "Invalid Refresh Token" } }); });
      expect(text("user")).toBe("none");
    } finally { delete (window as { Capacitor?: unknown }).Capacitor; }
  });

  it("stays signed in when the library gives up, and signs out when the server has", async () => {
    keep(); signal(true);
    h.auth.getSession.mockImplementation(async () => ({ data: { session: null }, error: dropped }) as never);
    await boot("/");
    await waitFor(() => expect(text("user")).toBe("u1"));
    await emit("INITIAL_SESSION"); // "nobody": what it also says when it couldn't ask
    expect(text("user")).toBe("u1");
    await emit("SIGNED_OUT");
    expect(text("user")).toBe("none");
  });

  it("doesn't open for a sign-in the server refused, nor on the way in with another one", async () => {
    keep(); signal(true);
    h.auth.getSession.mockImplementation(async () => ({ data: { session: null }, error: { name: "AuthApiError", status: 400, message: "Invalid Refresh Token" } }) as never);
    await boot("/");
    expect(text("user")).toBe("none");
    h.auth.getSession.mockImplementation(() => new Promise(() => {}));
    signal(false);
    await boot("/#access_token=x&refresh_token=y&token_type=bearer");
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getAllByTestId("user").map((e) => e.textContent)).toEqual(["none", "none"]);
  });
});

describe("password reset", () => {
  it("says to try again in a minute when the email service just refused, instead of failing twice", async () => {
    await boot("/");
    h.invoke.mockResolvedValueOnce({ data: { ok: true, fallback: true, retryAfter: 60 }, error: null });
    fireEvent.click(screen.getByText("reset"));
    await waitFor(() => expect(text("reset")).toBe("We couldn't send that just now. Try again in a minute."));
    expect(h.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("falls back to the built-in reset straight away when the function asks for it", async () => {
    await boot("/");
    h.invoke.mockResolvedValueOnce({ data: { ok: true, fallback: true }, error: null });
    fireEvent.click(screen.getByText("reset"));
    await waitFor(() => expect(text("reset")).toBe("sent"));
    expect(h.auth.resetPasswordForEmail).toHaveBeenCalledWith("sam@company.com", expect.anything());
  });

  it("treats a throttled request as sent (the earlier link still works)", async () => {
    await boot("/");
    h.invoke.mockResolvedValueOnce({ data: { ok: true, throttled: true, retryAfter: 42 }, error: null });
    fireEvent.click(screen.getByText("reset"));
    await waitFor(() => expect(text("reset")).toBe("sent"));
    expect(h.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });
});

describe("in the iPhone and Android app", () => {
  const w = window as { Capacitor?: unknown };
  let back: Record<string, unknown>, asked: string[];
  beforeEach(() => {
    back = {}; asked = [];
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios",
      nativePromise: async (plugin: string, method: string, o: Record<string, unknown>) => { asked.push(`${plugin}.${method} ${String(o.key ?? o.url ?? "")}`); return method === "signIn" ? back : {}; } };
  });
  afterEach(() => { delete w.Capacitor; });
  const google = () => act(async () => { fireEvent.click(screen.getByText("google")); });

  it("Google opens in the phone's window, and what it sends back signs them in", async () => {
    back = { url: "uk.co.kanbo.app://open?code=abc" };
    await boot("/");
    await google();
    await waitFor(() => expect(text("reset")).toBe("in"));
    expect(h.auth.signInWithOAuth).toHaveBeenCalledWith({ provider: "google", options: { redirectTo: "uk.co.kanbo.app://open", skipBrowserRedirect: true, queryParams: { prompt: "select_account", hd: "acme.co.uk" } } });
    expect(asked).toContain("Kanbo.signIn https://x.supabase.co/auth/v1/authorize?provider=google");
    expect(h.auth.exchangeCodeForSession).toHaveBeenCalledWith("abc");
  });

  it("says why Google refused, and nothing when they closed the window", async () => {
    back = { url: "uk.co.kanbo.app://open?error=access_denied&error_description=Signups+not+allowed" };
    await boot("/");
    await google();
    await waitFor(() => expect(text("reset")).toBe("Signups not allowed"));
    back = {};
    await google();
    await waitFor(() => expect(text("reset")).toBe("closed"), { timeout: 3000 });
    expect(h.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("Apple's own sheet signs them in, and its code goes to our function after that", async () => {
    const w2 = w.Capacitor as { nativePromise: (p: string, m: string, o: object) => Promise<unknown> }, before = w2.nativePromise;
    w2.nativePromise = async (p, m, o) => (m === "apple" ? { token: "a.b.c", user: "001", code: "c0de" } : before(p, m, o));
    h.auth.signInWithIdToken.mockImplementationOnce(async () => { signedIn("u7"); await emit("SIGNED_IN"); return { data: { user: h.state.session!.user }, error: null }; });
    await boot("/");
    await act(async () => { fireEvent.click(screen.getByText("apple")); });
    await waitFor(() => expect(text("reset")).toBe("{}"));
    expect(h.auth.signInWithIdToken).toHaveBeenCalledWith({ provider: "apple", token: "a.b.c", nonce: expect.any(String) });
    expect(h.invoke).toHaveBeenCalledWith("apple", { body: { action: "code", code: "c0de" } });
    h.invoke.mockClear();
    h.auth.signInWithIdToken.mockResolvedValueOnce({ data: {}, error: { message: "Provider is not enabled" } });
    await act(async () => { fireEvent.click(screen.getByText("apple")); });
    await waitFor(() => expect(text("reset")).toContain("isn’t switched on yet"));
    expect(h.invoke).not.toHaveBeenCalled();
  });

  it("finishes the sign-in when the phone had closed Kanbo meanwhile, and says so when it's too late", async () => {
    signedIn("u5");
    await boot("/?code=abc");
    await waitFor(() => expect(text("user")).toBe("u5"));
    expect(h.auth.exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(window.location.search).toBe("");
    cleanup(); h.state.session = null;
    h.auth.exchangeCodeForSession.mockResolvedValueOnce({ data: {}, error: { message: "invalid flow state, no valid flow state found" } });
    await boot("/?code=old");
    await waitFor(() => expect(text("link-error")).toBe("failed"));
  });

  it("signing out empties the phone's safe too when the server can't be reached", async () => {
    signedIn("u6");
    h.auth.signOut.mockResolvedValueOnce({ error: new Error("offline") });
    const { nav } = await boot("/");
    await act(async () => { fireEvent.click(screen.getByText("sign out")); });
    await waitFor(() => expect(nav.restart).toHaveBeenCalled());
    expect(asked.filter((a) => a.startsWith("Kanbo.forget"))).toEqual(["Kanbo.forget kanbo-phone", "Kanbo.forget sb-x-auth-token", "Kanbo.forget sb-x-auth-token-code-verifier", "Kanbo.forget sb-x-auth-token-user"]);
  });

  it("on the website a code in the address is left to the site", async () => {
    delete w.Capacitor;
    await boot("/?code=abc");
    expect(h.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?code=abc");
  });
});

const CLAIM = "c".repeat(43), STATE = `web.${"s".repeat(43)}`;
const claimKept = () => (JSON.parse(sessionStorage.getItem("kanbo-claim") ?? "null") as { t: string } | null)?.t ?? null;

describe("an invitation's secret (0066)", () => {
  it("leaves the address before anything reads it, and waits while they sign in, through a reload for another account", async () => {
    localStorage.setItem("kanbo-local-owner", "u-before");
    const { nav } = await boot(`/?claim=${CLAIM}`);
    expect(window.location.search).toBe("");
    expect(claimKept()).toBe(CLAIM);
    signedIn(); await emit("SIGNED_IN");
    expect(nav.reload).toHaveBeenCalled();                        // (the last person's data is on this device)
    expect(claimKept()).toBe(CLAIM);
  });
  it("on a set-up link: the link works as ever, and the invitation waits for its question (nothing is asked of whoever it was sent to, unless somebody else has used it)", async () => {
    h.auth.verifyOtp.mockImplementation(async () => {
      h.state.session = { user: { id: "u-new", email: "ana@acme.example", user_metadata: {} } };
      return { data: { session: h.state.session, user: h.state.session.user }, error: null };
    });
    await boot(`/?token_hash=th1&type=invite&claim=${CLAIM}`);
    expect(text("recovery")).toBe("true");
    expect(window.location.search).toBe("?token_hash=th1&type=invite");
    fireEvent.click(screen.getByText("verify"));
    await waitFor(() => expect(text("reason")).toBe("invite"));
    expect(h.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "th1", type: "invite" });
    expect(claimKept()).toBe(CLAIM);
  });
  it("another account instead: the set-up link stays unused, the invitation waits", async () => {
    await boot(`/?token_hash=th1&type=invite&claim=${CLAIM}`);
    fireEvent.click(screen.getByText("another account"));
    expect(text("recovery")).toBe("false");
    expect(window.location.search).toBe("");
    expect(h.auth.verifyOtp).not.toHaveBeenCalled();
    expect(claimKept()).toBe(CLAIM);
  });
  it("goes with whoever signs out, here or in another tab", async () => {
    signedIn();
    await boot(`/?claim=${CLAIM}`);
    fireEvent.click(screen.getByText("sign out"));
    await waitFor(() => expect(h.auth.signOut).toHaveBeenCalled());
    await waitFor(() => expect(claimKept()).toBeNull());
    cleanup();
    signedIn();
    await boot(`/?claim=${CLAIM}`);
    expect(claimKept()).toBe(CLAIM);
    h.state.session = null; await emit("SIGNED_OUT");
    expect(claimKept()).toBeNull();
  });
});

describe("Sign in with Apple", () => {
  const ask = (over: object = {}) => sessionStorage.setItem("kanbo-apple", JSON.stringify({ state: STATE, nonce: "n0nce", why: "in", at: Date.now(), ...over }));
  const BACK = `/#apple=1&state=${STATE}&id_token=a.b.c&name=Ada%20Lovelace`;
  const letsIn = () => h.auth.signInWithIdToken.mockImplementation(async () => {
    signedIn("u-apple"); h.listeners.forEach((l) => l("SIGNED_IN", h.state.session));
    return { data: { session: h.state.session, user: h.state.session!.user }, error: null };
  });

  it("back from Apple's page: in, with the name, once, and never the sign-in page in between", async () => {
    ask(); letsIn();
    let go!: () => void;
    h.auth.updateUser.mockImplementationOnce(() => new Promise((r) => { go = () => r({ data: {}, error: null }); }));
    await boot(BACK);
    expect(window.location.hash).toBe("");
    expect(text("loading")).toBe("true");
    await act(async () => { go(); });
    expect(text("loading")).toBe("false");
    expect(text("user")).toBe("u-apple");
    expect(h.auth.signInWithIdToken).toHaveBeenCalledTimes(1);
    expect(h.auth.signInWithIdToken).toHaveBeenCalledWith({ provider: "apple", token: "a.b.c", nonce: "n0nce" });
    expect(h.auth.updateUser).toHaveBeenCalledWith({ data: { name: "Ada Lovelace" } });
  });
  it("a link nobody here asked for signs nobody in and says nothing", async () => {
    for (const kept of [null, { state: `web.${"x".repeat(43)}` }]) {
      sessionStorage.clear(); if (kept) ask(kept);
      await boot(BACK);
      expect(window.location.hash).toBe("");
      expect(h.auth.signInWithIdToken).not.toHaveBeenCalled();
      expect(text("link-error")).toBe("none");
      expect(text("loading")).toBe("false");
      cleanup();
    }
  });
  it("cancelled, too late, or refused: the sign-in page says so", async () => {
    const words = async () => { const w = [text("link-error"), text("link-words"), text("user")]; cleanup(); return w; };
    ask(); await boot(`/#apple=1&state=${STATE}&error=cancelled`);
    expect(await words()).toEqual(["failed", expect.stringContaining("cancelled"), "none"]);
    ask({ at: Date.now() - 11 * 60_000 }); await boot(BACK);
    expect(await words()).toEqual(["failed", expect.stringContaining("too long"), "none"]);
    expect(h.auth.signInWithIdToken).not.toHaveBeenCalled();
    ask(); h.auth.signInWithIdToken.mockResolvedValue({ data: { user: null, session: null }, error: { message: "raw words", status: 400 } });
    await boot(BACK);
    expect(await words()).toEqual(["failed", expect.not.stringContaining("raw words"), "none"]);
  });
  it("the invitation they opened first is still there when they're back", async () => {
    await boot(`/?claim=${CLAIM}`); cleanup();
    ask(); letsIn();
    await boot(BACK);
    expect(text("user")).toBe("u-apple");
    expect(claimKept()).toBe(CLAIM);
  });
  it("both buttons leave for Apple's page, for the person who pressed", async () => {
    signedIn("u1");
    await boot("/");
    const { appleNav } = await import("./apple");
    const leave = vi.spyOn(appleNav, "leave").mockImplementation(() => {});
    await act(async () => { fireEvent.click(screen.getByText("connect")); });
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(JSON.parse(sessionStorage.getItem("kanbo-apple")!)).toMatchObject({ why: "connect", user: "u1" });
    await act(async () => { fireEvent.click(screen.getByText("apple")); });
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(2));
    expect(JSON.parse(sessionStorage.getItem("kanbo-apple")!)).toMatchObject({ why: "in" });
    expect(text("reset")).toBe("{}");
  });

  describe("back to connect it", () => {
    async function back(uid: string | null) {
      ask({ why: "connect", user: "u1" });
      if (uid) signedIn(uid);
      window.history.replaceState(null, "", BACK); vi.resetModules();
      const { AuthProvider } = await import("./AuthProvider"), { AppleConnected } = await import("./AppleConnected"), { ToastProvider } = await import("../components/Toast");
      await act(async () => { render(<StrictMode><ToastProvider><AuthProvider><AppleConnected /></AuthProvider></ToastProvider></StrictMode>); });
    }
    it("the same person: connected, once, and said", async () => {
      await back("u1");
      expect(h.auth.linkIdentity).toHaveBeenCalledTimes(1);
      expect(h.auth.linkIdentity).toHaveBeenCalledWith({ provider: "apple", token: "a.b.c", nonce: "n0nce" });
      expect(h.auth.signInWithIdToken).not.toHaveBeenCalled();
      expect(screen.getByText(/Apple is connected/)).toBeInTheDocument();
    });
    it("somebody else, or nobody: nothing happens", async () => {
      for (const uid of ["u2", null]) {
        h.state.session = null;
        await back(uid);
        expect(h.auth.linkIdentity).not.toHaveBeenCalled();
        expect(h.auth.signInWithIdToken).not.toHaveBeenCalled();
        expect(screen.queryByText(/Apple/)).toBeNull();
        cleanup();
      }
    });
    it("another account has it already: said in plain words", async () => {
      h.auth.linkIdentity.mockResolvedValueOnce({ data: {}, error: { code: "identity_already_exists", message: "Identity is already linked to another user" } });
      await back("u1");
      expect(screen.getByText("That Apple account already belongs to another Kanbo account.")).toBeInTheDocument();
    });
  });
});
