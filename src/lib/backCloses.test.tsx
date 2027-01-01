import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Popover } from "../components/primitives/Popover";
import { __stayForTests, backCloses, leaveFresh, ownStep, pageRemembers } from "./backSteps";
import { currentRoute, go } from "../crm/router";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { useBackCloses } from "./backCloses";

const beat = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
/** A press of Back, and everything it leads to. */
const back = async () => { window.history.back(); await beat(); };
const here = () => window.location.pathname + window.location.search;

/** Something open over the page: it goes when it's closed, unless it says not now. */
let shown: string[] = [], draw = () => {};
const refuse = new Set<string>();
const close = vi.fn((name: string) => { if (refuse.has(name)) return; shown = shown.filter((x) => x !== name); draw(); });
function Over({ name }: { name: string }) { useBackCloses(true, () => close(name)); return <p>{name}</p>; }
function Page() { return <>{shown.map((n) => <Over key={n} name={n} />)}</>; }
const show = async (...names: string[]) => { shown = names; draw(); await beat(); };

beforeEach(async () => {
  window.history.pushState({}, "", "/crm/before");
  window.history.pushState({}, "", "/crm/o/deals");
  shown = []; refuse.clear(); close.mockClear();
  const r = render(<Page />);
  draw = () => act(() => r.rerender(<Page />));
  act(() => backCloses(true));
  await beat();
});
afterEach(async () => { __stayForTests(); cleanup(); act(() => backCloses(false)); await beat(); });

describe("Back on a phone", () => {
  // (Chrome drops a load it has begun when the page then goes back a step: signing out from the menu left the page standing)
  it("a page that's about to load afresh goes back no more steps, for what closes as it leaves or has just closed", async () => {
    const went = vi.spyOn(window.history, "go"), load = vi.fn();
    try {
      await show("menu"); act(() => { leaveFresh(load); }); await show();
      expect(load).toHaveBeenCalledTimes(1); expect(went).not.toHaveBeenCalled();
      __stayForTests(); act(() => backCloses(true)); await beat(); went.mockClear(); load.mockClear();
      await show("menu"); shown = []; draw(); await vi.waitFor(() => expect(ownStep()).toBe(true), { interval: 1 });
      leaveFresh(load); expect(load).not.toHaveBeenCalled();                     // (that step is being taken: it's let go first)
      await beat(); expect(load).toHaveBeenCalledTimes(1); expect(went).toHaveBeenCalledTimes(1);
    } finally { went.mockRestore(); }
  });
  it("nor for what was still open as the whole app went off the screen: the phone stood there without a page after signing out", async () => {
    const went = vi.spyOn(window.history, "go"), load = vi.fn();
    try {
      await show("menu"); leaveFresh(load); cleanup(); act(() => backCloses(false)); await beat();
      expect(load).toHaveBeenCalledTimes(1); expect(went).not.toHaveBeenCalled();
    } finally { went.mockRestore(); }
  });
  it("a step back that comes later than anybody waited for it takes the load along: it's begun again, and again for as long as the page stands", async () => {
    const went = vi.spyOn(window.history, "go").mockImplementation(() => {}), load = vi.fn();
    try {
      await show("menu"); shown = []; draw(); await vi.waitFor(() => expect(ownStep()).toBe(true), { interval: 1 });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      leaveFresh(load); await vi.advanceTimersByTimeAsync(900); expect(load).not.toHaveBeenCalled();
      __stayForTests(); vi.useRealTimers(); await vi.waitFor(() => expect(ownStep()).toBe(false), { timeout: 2000 });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      leaveFresh(load); expect(load).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new PopStateEvent("popstate")); expect(load).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5_100); expect(load).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(5_100); expect(load).toHaveBeenCalledTimes(3);   // (a slow connection isn't begun anew every few seconds)
      await vi.advanceTimersByTimeAsync(5_100); expect(load).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); went.mockRestore(); }
  });
  it("closes what's open over the page, newest first, then leaves the page", async () => {
    await show("record");
    await show("record", "sheet");
    await back();
    expect(shown).toEqual(["record"]);
    expect(here()).toBe("/crm/o/deals");
    await back();
    expect(shown).toEqual([]);
    expect(here()).toBe("/crm/o/deals");
    await back();
    expect(here()).toBe("/crm/before");
  });

  it("closes a menu, and leaves suggestions under a box out of it", async () => {
    const onClose = vi.fn(), anchor = { current: document.body }, deep = () => window.history.state?.kanboOver?.deep ?? 0;
    const menu = (open: boolean, role?: "menu" | "listbox") => <Popover open={open} role={role} anchorRef={anchor} onClose={onClose}><button type="button" role="menuitem">Edit</button></Popover>;
    const r = render(menu(true)); await beat();
    expect(deep()).toBe(1);
    await back();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(here()).toBe("/crm/o/deals");
    r.rerender(menu(false)); await beat(300);
    expect(deep()).toBe(0);
    r.rerender(menu(true, "listbox")); await beat();
    expect(deep()).toBe(0);
  });

  it("never has a press that does nothing: something closed with its own button takes its step with it", async () => {
    await show("record");
    await show();
    expect(window.history.state?.kanboOver?.deep ?? 0).toBe(0);
    await back();
    expect(here()).toBe("/crm/before");
    expect(close).not.toHaveBeenCalled();
  });

  it("one thing opening as another closes changes nothing", async () => {
    await show("menu");
    const n = window.history.length, push = vi.spyOn(window.history, "pushState"), step = vi.spyOn(window.history, "go");
    await show("sheet");
    expect([push.mock.calls.length, step.mock.calls.length, window.history.length]).toEqual([0, 0, n]);
    push.mockRestore(); step.mockRestore();
    await back();
    expect(shown).toEqual([]);
    expect(here()).toBe("/crm/o/deals");
  });

  it("the page's own step keeps what the page asks it to, as it is when something opens over it", async () => {
    let down = 300; pageRemembers(() => ({ kScroll: down }));
    try {
      await show("menu"); await show();
      down = 450;
      await show("sheet"); await show();
      expect(window.history.state).toMatchObject({ kScroll: 450, kanboOver: { deep: 0 } });
    } finally { pageRemembers(() => ({})); }
  });

  it("what isn't ready to go stays, and Back asks it again", async () => {
    refuse.add("sheet");
    await show("sheet");
    await back();
    await beat(300);
    expect(shown).toEqual(["sheet"]);
    expect(here()).toBe("/crm/o/deals");
    refuse.clear();
    await back();
    expect(shown).toEqual([]);
    expect(here()).toBe("/crm/o/deals");
  });

  it("a page opened from what's over this one: Back comes to this one, with nothing over it", async () => {
    await show("record");
    act(() => go({ page: "record", slug: "deals", id: "d1" }));
    await show();
    expect(here()).toBe("/crm/o/deals/d1");
    await back();
    expect(here()).toBe("/crm/o/deals");
    await back();
    expect(here()).toBe("/crm/before");
  });

  it("the same from two deep: the step in between is passed over", async () => {
    await show("record", "menu");
    act(() => go({ page: "record", slug: "deals", id: "d1" }));
    await show();
    await back();
    expect(here()).toBe("/crm/o/deals");
    await back();
    expect(here()).toBe("/crm/before");
  });

  it("a page that changed its address while something was over it keeps the new one", async () => {
    await show("sheet");
    act(() => go({ page: "object", slug: "deals", view: "v2" }, { replace: true }));
    await back();
    expect(here()).toBe("/crm/o/deals?view=v2");
    await show("sheet");
    act(() => go({ page: "object", slug: "deals", view: "v3" }, { replace: true }));
    await show();
    expect(here()).toBe("/crm/o/deals?view=v3");
  });

  it("going somewhere the moment something closes still gets there", async () => {
    await show("sheet");
    const real = window.history.go.bind(window.history);
    const step = vi.spyOn(window.history, "go").mockImplementation((n) => { real(n); go({ page: "tasks" }); });
    await show();
    step.mockRestore();
    expect(currentRoute()).toEqual({ page: "tasks" });
    await back();
    expect(here()).toBe("/crm/o/deals");
  });

  it("a reload with something open leaves no step behind", async () => {
    act(() => backCloses(false));
    window.history.replaceState({ kanboOver: { page: "p", deep: 0 } }, "");
    window.history.pushState({ kanboOver: { page: "p", deep: 1 } }, "");
    act(() => backCloses(true));
    await beat();
    await back();
    expect(here()).toBe("/crm/before");
  });

  it("nobody else hears of a step that only closed something, and everybody hears of a page", async () => {
    const heard = vi.fn();
    window.addEventListener("popstate", heard);
    await show("record");
    await back();
    expect(heard).not.toHaveBeenCalled();
    await back();
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener("popstate", heard);
  });

  it("what was being typed is finished first", async () => {
    const saved = vi.fn();
    const box = document.createElement("input");
    box.addEventListener("blur", saved);
    document.body.append(box);
    await show("record");
    box.focus();
    close.mockImplementationOnce((name) => { expect(saved).toHaveBeenCalledTimes(1); shown = shown.filter((x) => x !== name); draw(); });
    await back();
    expect(shown).toEqual([]);
    box.remove();
  });

  it("every dialog is one of them, by its focus trap", async () => {
    const shut = vi.fn();
    function Dialog() { return <div ref={useFocusTrap<HTMLDivElement>(true, shut)} role="dialog" aria-modal="true"><button>OK</button></div>; }
    const d = render(<Dialog />);
    await beat();
    await back();
    expect(shut).toHaveBeenCalledTimes(1);
    expect(here()).toBe("/crm/o/deals");
    d.unmount();
  });

  it("Kanbo's first page has only the list of what's open: what works the history comes with the CRM", async () => {
    const nodeFs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
    const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
    const code = readFileSync(`${cwd()}/src/lib/backCloses.ts`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/window|history|\/crm/);
  });

  it("turned off (a wide screen, the rest of Kanbo) it leaves the history alone", async () => {
    act(() => backCloses(false));
    await beat();
    const push = vi.spyOn(window.history, "pushState"), replace = vi.spyOn(window.history, "replaceState");
    await show("record");
    await show("record", "sheet");
    await show();
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    push.mockRestore(); replace.mockRestore();
    await show("record");
    await back();
    expect(here()).toBe("/crm/before");
    expect(close).not.toHaveBeenCalled();
  });
});
