import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { __resetAiThereForTests } from "../lib/aiThere";
import { aiUnasked, answerAi, DEFAULT_APPEARANCE, loadAppearance, saveAppearance } from "../lib/appearance";
import { mayResearch } from "../crm/shell/nav";
const h = vi.hoisted(() => ({ may: true }));
vi.mock("../lib/agreements", () => ({ aiMayAsk: async () => h.may }));
import { AiAsk } from "./AiAsk";

const w = window as { Capacitor?: unknown };
const inApp = () => { w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; };
/** What the server says to "is there an AI?" (undefined: nobody answers). */
const server = (ai?: boolean) => { const asks = vi.fn(async (_at: string) => { if (ai === undefined) throw new TypeError("Failed to fetch"); return new Response(JSON.stringify({ ok: true, ai })); }); vi.stubGlobal("fetch", asks); return asks; };
/** Until what was asked has been answered, and drawn. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
beforeEach(() => { localStorage.clear(); __resetAiThereForTests(); vi.stubEnv("VITE_SUPABASE_URL", "https://kanbo.example"); });
afterEach(() => { delete w.Capacitor; localStorage.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("Kanbo's AI in the phone app", () => {
  it("is off until they've said yes, and asked only once", () => {
    inApp();
    expect([loadAppearance().ai, aiUnasked()]).toEqual([false, true]);
    saveAppearance({ ...loadAppearance(), textSize: "large" });                 // …which says nothing about the AI
    expect([loadAppearance().ai, aiUnasked()]).toEqual([false, true]);
    answerAi(false);
    expect([loadAppearance().ai, aiUnasked()]).toEqual([false, false]);
    saveAppearance({ ...loadAppearance(), ai: true });                          // (Settings › Appearance)
    expect([loadAppearance().ai, aiUnasked()]).toEqual([true, false]);
  });
  it("on the website it's as it was: on unless switched off, and never asked", () => {
    expect([loadAppearance().ai, aiUnasked()]).toEqual([true, false]);
    saveAppearance({ ...DEFAULT_APPEARANCE, ai: false });
    expect(loadAppearance().ai).toBe(false);
  });
  it("says who gets it and what, before anything is sent; closing it is a no", async () => {
    const answer = vi.fn(), asks = server(true);
    render(<AiAsk open onAnswer={answer} />); await settle();
    const said = screen.getByRole("dialog", { name: "Use Kanbo’s AI?" });
    expect(asks.mock.calls.map(([at]) => at)).toEqual(["https://kanbo.example/functions/v1/crm?action=ping"]);
    expect(said).toHaveTextContent("made by Anthropic"); expect(said).toHaveTextContent("tasks, notes, emails and records");
    fireEvent.click(screen.getByRole("button", { name: "Use the AI" })); fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    fireEvent.keyDown(said, { key: "Escape" });
    expect(answer.mock.calls).toEqual([[true], [false], [false]]);
  });
  it("asks nobody about an AI that isn't there, and looks again the next time", async () => {
    const quiet = async (ai?: boolean) => { const asks = server(ai), shown = render(<AiAsk open onAnswer={() => {}} />); await settle(); expect(asks).toHaveBeenCalled(); const there = !!screen.queryByRole("dialog"); shown.unmount(); return there; };
    expect(await quiet(undefined)).toBe(false);           // no connection: not known, so asked again
    expect(await quiet(false)).toBe(false);               // no key for it
    __resetAiThereForTests();                             // (Kanbo opened again, with a key by now)
    expect(await quiet(true)).toBe(true);
  });
  it("nor while it isn't known whether they've said yes on another phone", async () => {
    h.may = false; server(true);
    try { render(<AiAsk open onAnswer={() => {}} />); await settle(); expect(screen.queryByRole("dialog")).toBeNull(); } finally { h.may = true; }
  });
  it.each([["they've touched something meanwhile", 3_000, true], ["it took very long", 11_000, false]] as const)("not in the middle of things: an answer that took its time waits for the next opening (%s)", async (_, took, touched) => {
    let say = (_r: Response) => {}; vi.stubGlobal("fetch", () => new Promise<Response>((done) => { say = done; }));
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      const shown = render(<AiAsk open onAnswer={() => {}} />); now.mockReturnValue(1_000 + took);
      if (touched) fireEvent.pointerDown(document.body);
      say(new Response(`{"ok":true,"ai":true}`)); await settle();
      shown.rerender(<AiAsk open={false} onAnswer={() => {}} />); shown.rerender(<AiAsk open onAnswer={() => {}} />);
      await settle(); expect(screen.queryByRole("dialog")).toBeNull();
    } finally { now.mockRestore(); }
  });
  it("a slow phone that nobody has touched since is asked all the same", async () => {
    let say = (_r: Response) => {}; vi.stubGlobal("fetch", () => new Promise<Response>((done) => { say = done; }));
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try { render(<AiAsk open onAnswer={() => {}} />); now.mockReturnValue(8_000); say(new Response(`{"ok":true,"ai":true}`)); await settle(); expect(screen.getByRole("dialog")).toBeInTheDocument(); } finally { now.mockRestore(); }
  });
  it("the web is asked about companies there, not about people", () => {
    const site = [{ type: "domain" }], on = { ai: true };
    expect([mayResearch("people", [], on), mayResearch("companies", site, on), mayResearch("deals", [], on)]).toEqual([true, true, false]);
    inApp();
    expect([mayResearch("people", site, on), mayResearch("companies", site, on)]).toEqual([false, true]);
  });
});
