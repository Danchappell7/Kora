import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { comesBack } from "./pageGoing";
import { __resetNativeForTests, APP_FRONT, appleSheet, arrive, forgetOnPhone, canPrint, elsewhere, fromPhone, isNative, isOurs, keysForField, leaveFor, onArrive, openOutside, phone, platform, safe, saveFile, shareLink, signInWindow, SITE, siteOrigin, startNative, setVibrates } from "./native";

type Call = [plugin: string, method: string, options: Record<string, unknown>];
const g = globalThis as { Capacitor?: unknown };
let calls: Call[], heard: Map<string, (d: Record<string, unknown>) => void>, loads: string[], opened: string[];
const real = { open: window.open, make: URL.createObjectURL, drop: URL.revokeObjectURL };
const settle = () => new Promise((r) => setTimeout(r, 30));

/** The app around the page, as Capacitor puts it there. */
function inApp(on: "ios" | "android" = "ios", answer: (c: Call) => unknown = () => ({})) {
  g.Capacitor = {
    isNativePlatform: () => true, getPlatform: () => on,
    nativePromise: async (plugin: string, method: string, options: Record<string, unknown>) => { calls.push([plugin, method, options]); return answer([plugin, method, options]); },
    addListener: (plugin: string, event: string, cb: (d: Record<string, unknown>) => void) => { heard.set(`${plugin}.${event}`, cb); },
  };
}
const click = (html: string): MouseEvent => {
  document.body.innerHTML = `<div id="root"></div>${html}`;
  const e = new MouseEvent("click", { bubbles: true, cancelable: true });
  document.querySelector("a")!.dispatchEvent(e);
  return e;
};
// (each start adds a listener to the document, as the app does once: take them away again)
const added: [string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined][] = [], add = document.addEventListener.bind(document);
const watching: MutationObserver[] = [], RealObserver = globalThis.MutationObserver;
class Observer extends RealObserver { constructor(cb: MutationCallback) { super(cb); watching.push(this); } }

beforeEach(() => {
  calls = []; heard = new Map(); loads = []; opened = [];
  window.open = ((u?: string | URL) => { opened.push(String(u)); return null; }) as typeof window.open;
  URL.createObjectURL = () => `blob:${window.location.origin}/${Math.random()}`; URL.revokeObjectURL = () => {};
  document.addEventListener = ((t: string, f: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => { added.push([t, f, o]); add(t, f, o); }) as typeof document.addEventListener;
  globalThis.MutationObserver = Observer;
  document.body.innerHTML = '<div id="root"></div>'; window.history.replaceState(null, "", "/");
  __resetNativeForTests((p) => loads.push(p));
});
afterEach(() => {
  delete g.Capacitor; window.open = real.open; URL.createObjectURL = real.make; URL.revokeObjectURL = real.drop;
  for (const [t, f, o] of added.splice(0)) document.removeEventListener(t, f, o);
  document.addEventListener = add; delete (navigator as { vibrate?: unknown }).vibrate;
  for (const w of watching.splice(0)) w.disconnect();
  globalThis.MutationObserver = RealObserver;
  delete document.documentElement.dataset.native; delete document.documentElement.dataset.keyboard; document.documentElement.removeAttribute("data-theme");
  __resetNativeForTests(); vi.unstubAllGlobals();
});

describe("the phone's answers", () => {
  const shell = globalThis as { androidBridge?: { postMessage(words: string): void } };
  afterEach(() => { delete shell.androidBridge; vi.useRealTimers(); vi.resetModules(); });
  /** Android's shell on a quick day: the answer to a page's very first message goes to the page before. */
  function quick() {
    let first = true; const asked: string[] = [], lost = () => { const was = first; first = false; return was; };
    shell.androidBridge = { postMessage: (words) => { lost(); asked.push(words); } };
    g.Capacitor = { isNativePlatform: () => true, getPlatform: () => "android", nativePromise: (_: string, method: string) => { asked.push(method); return lost() ? new Promise(() => {}) : Promise.resolve({ value: "a sign-in" }); } };
    return asked;
  }
  it("about the sign-in comes, though Android loses the answer to a page's first message", async () => {
    const asked = quick(); vi.resetModules(); const { safe: fresh } = await import("./native");
    expect(await Promise.race([fresh.getItem("k"), new Promise((r) => setTimeout(r, 500, "no answer"))])).toBe("a sign-in");
    expect(asked).toEqual(['{"type":"kanbo"}', "kept"]);   // (the page's first message asks nothing, and the question is asked once)
  });
  it("about the sign-in is asked for once more when none comes, and the first one counts", async () => {
    vi.useFakeTimers(); let asked = 0; inApp("ios"); (g.Capacitor as { nativePromise: unknown }).nativePromise = () => (++asked === 1 ? new Promise(() => {}) : Promise.resolve({ value: "a sign-in" }));
    let got: unknown = "nothing yet"; void safe.getItem("k").then((v) => { got = v; });
    await vi.advanceTimersByTimeAsync(3900); expect([got, asked]).toEqual(["nothing yet", 1]);
    await vi.advanceTimersByTimeAsync(200); expect([got, asked]).toEqual(["a sign-in", 2]);
    inApp("ios", () => ({ value: "at once" })); expect(await safe.getItem("k")).toBe("at once"); await vi.advanceTimersByTimeAsync(20_000); expect(calls).toHaveLength(1);
    inApp("ios", () => { throw new Error("no safe here"); }); expect(await safe.getItem("k")).toBeNull(); await vi.advanceTimersByTimeAsync(20_000); expect(calls).toHaveLength(2);
  });
});

describe("on the website", () => {
  it("nothing here does anything", async () => {
    const open = window.open;
    expect([isNative(), platform(), siteOrigin(), canPrint()]).toEqual([false, "web", window.location.origin, true]);
    startNative();
    expect(window.open).toBe(open);
    expect(document.documentElement.dataset.native).toBeUndefined();
    const go = vi.fn(); onArrive(go)(); expect(go).not.toHaveBeenCalled();
    await expect(phone("Share", "share")).rejects.toThrow("Only in the app");
  });
  it("connecting an account leaves this page", async () => {
    expect(await leaveFor("https://accounts.google.com/x")).toBe(true);
    expect(comesBack()).toBe(true);   // (to whoever keeps in this tab what isn't saved yet)
    expect(loads).toEqual(["https://accounts.google.com/x"]);
    expect(fromPhone()).toEqual({});
  });
  it("the website's address is somebody else's on a copy of it", () => { expect(isOurs(new URL(SITE + "/tasks"))).toBe(false); });
});

describe("in the app", () => {
  it("links that are sent to somebody have the website's address", () => { inApp(); expect([siteOrigin(), platform(), canPrint()]).toEqual([SITE, "ios", false]); inApp("android"); expect(platform()).toBe("android"); });

  describe("a link that arrives", () => {
    beforeEach(() => inApp());
    it("goes there in place, by either address", () => {
      const go = vi.fn(); onArrive(go);
      arrive(`${SITE}/?task=7`); arrive(`${APP_FRONT}/tasks?view=board`); arrive(`${APP_FRONT.toUpperCase()}/crm/o/people#top`); arrive("/calendar"); arrive(APP_FRONT);
      expect(go.mock.calls.flat()).toEqual(["/?task=7", "/tasks?view=board", "/crm/o/people#top", "/calendar", "/"]);
      expect(loads).toEqual([]);
    });
    it("waits until Kanbo is there, and only the last one counts", () => {
      arrive("/tasks"); arrive("/inbox");
      const go = vi.fn(); const stop = onArrive(go); expect(go.mock.calls).toEqual([["/inbox"]]);
      stop(); arrive("/team"); expect(go).toHaveBeenCalledTimes(1);
      const crm = vi.fn(); onArrive(crm); expect(crm.mock.calls).toEqual([["/team"]]);
    });
    it("a search asked for from outside is ready to type in, once its page is there", async () => {
      onArrive(() => {}); arrive("/inbox"); arrive("/search"); await settle();
      document.body.innerHTML += '<input class="ksr-input">'; const field = document.querySelector("input")!;
      await vi.waitFor(() => expect(document.activeElement).toBe(field));
      field.blur(); await new Promise((r) => setTimeout(r, 200)); expect(document.activeElement).toBe(document.body);   // (once: after that the caret is the person's)
    });
    it("one place taking over isn't undone by the one before it leaving", () => {
      const kanbo = vi.fn(), crm = vi.fn(), stop = onArrive(kanbo); onArrive(crm); stop();
      arrive("/crm"); expect([kanbo.mock.calls.length, crm.mock.calls]).toEqual([0, [["/crm"]]]);
    });
    it("loads the page afresh for what's only read then", () => {
      onArrive(vi.fn());
      for (const x of ["/?token_hash=a&type=email", "/today?settings=calendar", "/?calendar=done", "/link/slack?t=1"]) arrive(SITE + x);
      expect(loads).toEqual(["/?token_hash=a&type=email", "/today?settings=calendar", "/?calendar=done", "/link/slack?t=1"]);
    });
    it("leaves the website's own pages to the phone's browser", () => {
      for (const x of ["/privacy", "/terms", "/support", "/delete-account", "/f/abc", "/unsubscribe?x=1", "/admin", "/oauth/authorize"]) arrive(x);
      expect(opened).toEqual(["/privacy", "/terms", "/support", "/delete-account", "/f/abc", "/unsubscribe?x=1", "/admin", "/oauth/authorize"].map((x) => SITE + x));
    });
    it("takes nothing that isn't ours", () => {
      const go = vi.fn(); onArrive(go);
      for (const x of ["https://elsewhere.example/tasks", "//elsewhere.example/tasks", "javascript:alert(1)", "data:text/html,x", "https://www.kanbo.co.uk.elsewhere.example/", "http://", "blob:x"]) arrive(x);
      arrive(`${APP_FRONT}//elsewhere.example/x`);
      expect([opened, loads]).toEqual([[], []]);
      expect(go.mock.calls).toEqual([["/elsewhere.example/x"]]); // (an address in Kanbo, and there's no such page)
    });
  });

  describe("windows", () => {
    beforeEach(() => { inApp("android"); startNative(); });
    it("an empty one is never the app itself", () => { for (const x of [undefined, "", "about:blank", "blob:https://localhost/1", "javascript:1", "data:,x"]) expect(window.open(x, "_blank")).toBeNull(); expect(opened).toEqual([]); });
    it("our own pages open in place, all others outside", () => {
      const go = vi.fn(); onArrive(go);
      window.open("/crm/o/people/r/1", "_blank"); window.open(`${SITE}/tasks`); window.open("https://meet.example/abc", "_blank", "noopener");
      expect(go.mock.calls.flat()).toEqual(["/crm/o/people/r/1", "/tasks"]); expect(opened).toEqual(["https://meet.example/abc"]);
      openOutside("https://maps.example/"); expect(opened).toHaveLength(2);
    });
    it("so do links, however they're written", () => {
      const go = vi.fn(); onArrive(go);
      expect(click('<a href="/crm/tasks" target="_blank"><b>x</b></a>').defaultPrevented).toBe(true);
      expect(click(`<a href="${SITE}/?task=9">x</a>`).defaultPrevented).toBe(true);
      expect(click('<a href="/privacy">x</a>').defaultPrevented).toBe(true);
      expect(click('<a href="/tasks">x</a>').defaultPrevented).toBe(false);                          // (Kanbo's own links look after themselves)
      expect(click('<a href="https://meet.example/abc" target="_blank">x</a>').defaultPrevented).toBe(false);
      expect(go.mock.calls.flat()).toEqual(["/crm/tasks", "/?task=9"]); expect(opened).toEqual([`${SITE}/privacy`]);
    });
  });

  describe("signing in somewhere else", () => {
    const google = "https://accounts.google.com/x";
    it("opens the phone's own window and hears the address it came back with", async () => {
      inApp("ios", () => ({ url: APP_FRONT + "?code=abc" }));
      expect((await signInWindow(google))!.searchParams.get("code")).toBe("abc");
      expect(calls).toEqual([["Kanbo", "signIn", { url: google }]]);
    });
    it("a calendar or a mailbox is finished by the page, read afresh; closing the window changes nothing", async () => {
      let back: unknown = { url: APP_FRONT + "/?calendar=finish&calendar_state=app.phone.1&calendar_code=4%2F0A" };
      inApp("ios", () => back);
      expect(await leaveFor(google)).toBe(true);
      expect(loads).toEqual(["/?calendar=finish&calendar_state=app.phone.1&calendar_code=4%2F0A"]);
      expect(fromPhone()).toEqual({ from: "phone" });
      vi.useFakeTimers();
      try {
        back = {};
        const closed = leaveFor(google);
        await vi.advanceTimersByTimeAsync(1100);
        expect(await closed).toBe(false);
        expect(loads).toHaveLength(1);
      } finally { vi.useRealTimers(); }
    });
    it("where the browser opens a tab instead, the answer is the link that comes to the app", async () => {
      let close = (_: unknown) => {}; inApp("android", () => new Promise((done) => { close = done; }));
      const go = vi.fn(); onArrive(go);
      const back = signInWindow(google);
      arrive(APP_FRONT + "?code=abc"); close({});
      expect((await back)!.searchParams.get("code")).toBe("abc");
      expect([go.mock.calls.length, loads.length]).toEqual([0, 0]);          // (…and it isn't taken for a page)
      arrive(APP_FRONT + "/tasks"); expect(go).toHaveBeenCalledWith("/tasks");
    });
    it("Apple has a sheet of its own on an iPhone: its answer, and nothing when it's closed", async () => {
      let answer: unknown = { token: "a.b.c", user: "001.x", code: "c1", name: "Ada Park" }; inApp("ios", () => answer);
      expect(await appleSheet("abc123")).toEqual(answer); expect(calls).toEqual([["Kanbo", "apple", { nonce: "abc123" }]]);
      answer = {}; expect(await appleSheet("abc123")).toBeNull();
    });
    it("on Android Apple's answer comes back after the #, and one nobody waits for goes nowhere", async () => {
      inApp("android", () => ({ url: APP_FRONT + "#apple=1&state=app.s&id_token=a.b.c" }));
      expect((await signInWindow("https://appleid.apple.com/auth/authorize"))!.hash).toBe("#apple=1&state=app.s&id_token=a.b.c");
      const go = vi.fn(); onArrive(go);
      localStorage.removeItem("kanbo-apple");
      arrive(APP_FRONT + "#apple=1&state=app.s&id_token=a.b.c"); arrive(SITE + "/#apple=1&error=failed");
      expect([go.mock.calls.length, loads.length, opened.length]).toEqual([0, 0, 0]);
    });
    it("Android had closed Kanbo while Apple's page was open: it starts again with the answer, if it had asked", () => {
      inApp("android"); localStorage.setItem("kanbo-apple", "{}");
      arrive(APP_FRONT + "#apple=1&state=app.s&id_token=a.b.c"); localStorage.removeItem("kanbo-apple");
      expect(loads).toEqual(["/?apple=1#apple=1&state=app.s&id_token=a.b.c"]);
    });
    it("an invitation's link is read as Kanbo starts", () => { inApp("ios"); arrive(`${SITE}/?claim=${"x".repeat(43)}`); expect(loads).toEqual([`/?claim=${"x".repeat(43)}`]); });
    it("a phone that closed Kanbo meanwhile finishes when it opens again", () => { inApp("android"); arrive(APP_FRONT + "?code=abc"); expect(loads).toEqual(["/?code=abc"]); });
  });

  it("the sign-in is kept in the phone's safe, and a safe that can't be opened is an empty one", async () => {
    const kept = new Map<string, string>();
    inApp("ios", ([, method, o]) => { const k = String(o.key); if (method === "keep") kept.set(k, String(o.value)); if (method === "forget") kept.delete(k); return method === "kept" && kept.has(k) ? { value: kept.get(k) } : {}; });
    expect(await safe.getItem("sb-x-auth-token")).toBeNull();
    await safe.setItem("sb-x-auth-token", "secret"); expect(await safe.getItem("sb-x-auth-token")).toBe("secret");
    expect(localStorage.getItem("sb-x-auth-token")).toBeNull();
    await safe.removeItem("sb-x-auth-token"); expect(await safe.getItem("sb-x-auth-token")).toBeNull();
    inApp("ios", () => Promise.reject(new Error("The Keychain said -25308")));
    expect(await safe.getItem("sb-x-auth-token")).toBeNull();
    await expect(Promise.all([safe.setItem("a", "b"), safe.removeItem("a")])).resolves.toBeDefined();
  });

  describe("files", () => {
    const files = (): Call[] => calls.filter((c) => c[0] === "Filesystem" || c[0] === "Share");
    it("one goes to the phone's sheet, a large one in whole pieces", async () => {
      inApp("ios", ([, m]) => (m === "getUri" ? { uri: "file:///cache/out/x" } : {}));
      const bytes = new Uint8Array(3 * 256 * 1024 + 5).map((_, i) => i % 251);
      await saveFile("People: 2026/12?.csv", new Blob([bytes]));
      const [empty, first, second, uri, share] = files();
      expect(empty).toEqual(["Filesystem", "rmdir", { path: "out", directory: "CACHE", recursive: true }]);
      expect(first.slice(0, 2)).toEqual(["Filesystem", "writeFile"]); expect(second.slice(0, 2)).toEqual(["Filesystem", "appendFile"]);
      expect(first[2]).toMatchObject({ path: "out/People 2026 12 .csv", directory: "CACHE", recursive: true });
      const back = [first, second].map((c) => atob(String(c[2].data))).join("");
      expect(back.length).toBe(bytes.length); expect(bytes.every((b, i) => back.charCodeAt(i) === b)).toBe(true);
      expect(uri[1]).toBe("getUri"); expect(share).toEqual(["Share", "share", { files: ["file:///cache/out/x"] }]);
    });
    it("an empty file is one too, and closing the sheet isn't an error", async () => {
      inApp("ios", ([, m]) => { if (m === "share") throw new Error("Share canceled"); return m === "getUri" ? { uri: "u" } : {}; });
      await expect(saveFile("", new Blob([]))).resolves.toBeUndefined();
      expect(files().map((c) => c[1])).toEqual(["rmdir", "writeFile", "getUri", "share"]); expect(files()[1][2].path).toBe("out/Kanbo");
    });
    it("what was shared before is gone from the phone when the next one comes, or they sign out; never from under one that's on its way", async () => {
      const there = new Set<string>(); let close = () => {};
      inApp("ios", ([, m, o]) => {
        if (m === "rmdir") { if (!there.size) throw new Error("Folder does not exist."); there.clear(); }
        if (m === "writeFile") there.add(String(o.path));
        return m === "share" ? new Promise<object>((done) => { close = () => done({}); }) : m === "getUri" ? { uri: "u" } : {};
      });
      const one = saveFile("Ana.vcf", new Blob(["a"])); await vi.waitFor(() => expect(files().pop()![1]).toBe("share")); const first = close;
      const two = saveFile("Tom.vcf", new Blob(["b"])); await vi.waitFor(() => expect(files().filter((c) => c[1] === "share")).toHaveLength(2)); expect([...there]).toEqual(["out/Ana.vcf", "out/Tom.vcf"]);
      first(); close(); await Promise.all([one, two]);
      const three = saveFile("Ivy.vcf", new Blob(["c"])); await vi.waitFor(() => expect(files().filter((c) => c[1] === "share")).toHaveLength(3)); expect([...there]).toEqual(["out/Ivy.vcf"]);
      await forgetOnPhone(); expect([...there]).toEqual([]); expect(calls.some((c) => c[0] === "KanboCards" && c[1] === "forget")).toBe(true);
      close(); await three;
      delete g.Capacitor; const n = calls.length; await forgetOnPhone(); expect(calls).toHaveLength(n);
    });
    it("a phone that doesn't answer keeps nobody signed in", async () => {
      vi.useFakeTimers(); inApp("ios", () => new Promise<object>(() => {}));
      const out = vi.fn(); void forgetOnPhone().then(out); await vi.advanceTimersByTimeAsync(1600); expect(out).toHaveBeenCalled(); vi.useRealTimers();
    });
    it("a link goes to the phone's sheet too: closing it is an answer, a phone that can't is told apart", async () => {
      inApp("android");
      expect(await shareLink("Order the sign", `${SITE}/?task=t1`)).toBe(true);
      expect(files()).toEqual([["Share", "share", { title: "Order the sign", text: "Order the sign", url: "https://www.kanbo.co.uk/?task=t1" }]]);
      inApp("ios", () => { throw new Error("Share canceled"); });
      expect(await shareLink("a", "b")).toBe(true);
      inApp("ios", () => { throw new Error("\"Share\" plugin is not implemented on ios"); });
      expect(await shareLink("a", "b")).toBe(false);
      delete g.Capacitor;
      expect(await shareLink("a", "b")).toBe(false);
    });
    it("a download is caught, though its address is taken back in the same breath", async () => {
      inApp("ios", ([, m]) => (m === "getUri" ? { uri: "u" } : {})); startNative();
      const url = URL.createObjectURL(new Blob(["a,b"])), a = document.createElement("a");
      a.href = url; a.download = "Tasks.csv"; document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      await settle();
      expect(files()[1][2]).toMatchObject({ path: "out/Tasks.csv", data: btoa("a,b") }); expect(files().pop()![1]).toBe("share");
    });
    it("one from our files is fetched, and opens outside if it can't be", async () => {
      inApp("ios", ([, m]) => (m === "getUri" ? { uri: "u" } : {})); startNative();
      vi.stubGlobal("fetch", vi.fn(async (u: string) => ({ ok: !u.includes("gone"), status: 404, blob: async () => new Blob(["pdf"]) })));
      click('<a href="https://files.example/a/Offer%20letter.pdf?token=1" download>x</a>'); await settle();
      expect(files()[1][2].path).toBe("out/Offer letter.pdf");
      click('<a href="https://files.example/gone.pdf" download="x.pdf">x</a>'); await settle();
      expect(opened).toEqual(["https://files.example/gone.pdf"]);
    });
  });

  describe("the start", () => {
    it("says which phone it is, and keeps the clock readable in light and dark", async () => {
      inApp("android"); startNative();
      expect(document.documentElement.dataset.native).toBe("android");
      document.documentElement.setAttribute("data-theme", "dark"); await settle();
      expect(calls.filter((c) => c[0] === "SystemBars").map((c) => c[2].style)).toEqual(["LIGHT", "DARK"]);
    });
    describe("the start picture", () => {
      const gone = () => calls.filter((c) => c[0] === "SplashScreen" && c[1] === "hide").length, root = () => document.getElementById("root")!;
      const outline = () => { root().innerHTML = "<div data-loading></div>"; };
      it("goes once the page is there, without the grey outline before it", async () => {
        inApp(); startNative(); await settle(); expect(gone()).toBe(0);
        outline(); await settle(); await settle(); expect(gone()).toBe(0);
        root().innerHTML = "<main><h1>Today</h1></main>"; await settle(); await settle(); expect(gone()).toBe(1);
        outline(); root().innerHTML = "<main></main>"; await settle(); await settle(); expect(gone()).toBe(1);
      });
      it("makes way for the outline when the page is slow, and not for an empty screen", async () => {
        vi.useFakeTimers();
        try {
          inApp(); startNative(); await vi.advanceTimersByTimeAsync(2500); expect(gone()).toBe(0);
          outline(); await vi.advanceTimersByTimeAsync(100); expect(gone()).toBe(1);
          await vi.advanceTimersByTimeAsync(5000); expect(gone()).toBe(1);
        } finally { vi.useRealTimers(); }
      });
    });
    it("Android puts the keyboard away while Kanbo is out of sight and says nothing: the bar at the bottom is there again all the same", () => {
      inApp("android"); startNative(); heard.get("Keyboard.keyboardWillShow")!({});
      document.dispatchEvent(new Event("visibilitychange")); expect(document.documentElement.dataset.keyboard).toBe("");   // (still in sight)
      const out = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange")); out.mockRestore();
      expect(document.documentElement.dataset.keyboard).toBeUndefined();
    });
    it("another day, or more than four hours later: Today; sooner, where it was", () => {
      inApp(); window.history.replaceState(null, "", "/tasks"); startNative(); const go = vi.fn(); onArrive(go);
      const out = (ms: number) => {
        const sight = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"); document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); sight.mockRestore();
        const was = JSON.parse(localStorage.getItem("kanbo-app-away")!) as { at: number }; localStorage.setItem("kanbo-app-away", JSON.stringify({ ...was, at: was.at - ms }));
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      };
      out(0); expect(go).not.toHaveBeenCalled(); out(5 * 3_600_000); expect(go.mock.calls).toEqual([["/today"]]);
    });
    it("a link from another app goes to its place; the keyboard is written on the page", () => {
      inApp(); startNative(); const go = vi.fn(); onArrive(go);
      heard.get("App.appUrlOpen")!({ url: `${APP_FRONT}/tasks` }); heard.get("App.appUrlOpen")!({}); expect(go.mock.calls).toEqual([["/tasks"]]);
      heard.get("Keyboard.keyboardWillShow")!({}); expect(document.documentElement.dataset.keyboard).toBe("");
      heard.get("Keyboard.keyboardWillHide")!({}); expect(document.documentElement.dataset.keyboard).toBeUndefined();
    });
    it("Back goes back inside Kanbo while there's somewhere to go, even from a page a link opened, and then out of the app", async () => {
      window.history.replaceState({ kStep: 0, kScroll: 40 }, "", "/today");                       // (tests share one history: this is its start)
      inApp("android"); startNative(); const back = heard.get("App.backButton")!, left = () => calls.some((c) => c[1] === "minimizeApp");
      window.history.pushState({ mine: 1 }, "", "/crm"); window.history.replaceState({ mine: 2 }, "", "/crm?x=1"); window.history.pushState(null, "", "/crm/o/people");
      expect(window.history.state).toEqual({ kStep: 2 });
      back({ canGoBack: false }); await settle(); expect([window.location.pathname + window.location.search, window.history.state]).toEqual(["/crm?x=1", { mine: 2, kStep: 1 }]);
      back({ canGoBack: false }); await settle(); expect([window.location.pathname, window.history.state, left()]).toEqual(["/today", { kStep: 0, kScroll: 40 }, false]);
      back({ canGoBack: true }); expect(left()).toBe(true);
    });
    it("a link to a place further down the page is a step too", async () => {
      window.history.replaceState({ kStep: 0 }, "", "/today"); inApp("android"); startNative();
      window.location.hash = "notes"; await settle(); expect(window.history.state).toEqual({ kStep: 1 });
      heard.get("App.backButton")!({}); await settle(); expect([window.location.hash, calls.some((c) => c[1] === "minimizeApp")]).toEqual(["", false]);
    });
    it("a window that opens by itself has Android's keyboard up; an iPhone's comes with the caret", async () => {
      const keys = () => calls.filter((c) => c[0] === "Keyboard").map((c) => c[1]);
      inApp("android"); keysForField(); await settle(); expect(keys()).toEqual([]);
      document.body.innerHTML += "<textarea></textarea>"; const field = document.querySelector("textarea")!; field.focus();
      await vi.waitFor(() => expect(keys()).toEqual(["show"]));
      calls = []; inApp("ios"); keysForField(); await settle(); expect(keys()).toEqual([]);
      delete g.Capacitor; keysForField("textarea"); field.blur(); await settle(); expect([keys(), document.activeElement === document.body]).toEqual([[], true]);
    });
    it("says where a link goes", () => { expect(elsewhere()).toBe("in a new tab"); inApp(); expect(elsewhere()).toBe("in the browser"); });
    it("vibrates through the phone, which iPhones don't offer a page", () => {
      inApp(); startNative();
      navigator.vibrate(8); navigator.vibrate(20); navigator.vibrate([10, 40, 10]); navigator.vibrate(0);
      expect(calls.filter((c) => c[0] === "Haptics").map((c) => [c[1], c[2].style ?? c[2].type])).toEqual([["impact", "LIGHT"], ["impact", "MEDIUM"], ["notification", "SUCCESS"]]);
      calls = []; setVibrates(false); navigator.vibrate(8); navigator.vibrate([10, 40, 10]); expect(calls.filter((c) => c[0] === "Haptics")).toEqual([]);   // turned off in Settings
      setVibrates(true); navigator.vibrate(8); expect(calls.filter((c) => c[0] === "Haptics")).toHaveLength(1);
    });
    it("an app without one of these still starts", async () => {
      inApp("ios", () => { throw new Error("not implemented"); }); (g.Capacitor as { addListener?: unknown }).addListener = () => { throw new Error("no"); };
      expect(() => startNative()).not.toThrow(); await settle();
    });
  });
});

describe("the website's build", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); delete (window as { Capacitor?: unknown }).Capacitor; });
  it("is never a phone, whatever stands on the page; the app's is, and so are the demo and the tests", async () => {
    const asks = async (built: { DEV: boolean; VITE_NATIVE: string }) => {
      vi.resetModules(); vi.stubEnv("DEV", built.DEV); vi.stubEnv("VITE_NATIVE", built.VITE_NATIVE);
      (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
      const { isNative, platform } = await import("./native"); return [isNative(), platform()];
    };
    expect(await asks({ DEV: false, VITE_NATIVE: "" })).toEqual([false, "web"]);
    expect(await asks({ DEV: false, VITE_NATIVE: "1" })).toEqual([true, "ios"]);
    expect(await asks({ DEV: true, VITE_NATIVE: "" })).toEqual([true, "ios"]);
  });
});
