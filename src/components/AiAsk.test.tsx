import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { aiUnasked, answerAi, DEFAULT_APPEARANCE, loadAppearance, saveAppearance } from "../lib/appearance";
import { mayResearch } from "../crm/shell/nav";
import { AiAsk } from "./AiAsk";

const w = window as { Capacitor?: unknown };
const inApp = () => { w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; };
beforeEach(() => localStorage.clear());
afterEach(() => { delete w.Capacitor; localStorage.clear(); });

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
  it("says who gets it and what, before anything is sent; closing it is a no", () => {
    const answer = vi.fn();
    render(<AiAsk open onAnswer={answer} />);
    const said = screen.getByRole("dialog", { name: "Use Kanbo’s AI?" });
    expect(said).toHaveTextContent("made by Anthropic"); expect(said).toHaveTextContent("tasks, notes, emails and records");
    fireEvent.click(screen.getByRole("button", { name: "Use the AI" })); fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    fireEvent.keyDown(said, { key: "Escape" });
    expect(answer.mock.calls).toEqual([[true], [false], [false]]);
  });
  it("the web is asked about companies there, not about people", () => {
    const site = [{ type: "domain" }], on = { ai: true };
    expect([mayResearch("people", [], on), mayResearch("companies", site, on), mayResearch("deals", [], on)]).toEqual([true, true, false]);
    inApp();
    expect([mayResearch("people", site, on), mayResearch("companies", site, on)]).toEqual([false, true]);
  });
});
