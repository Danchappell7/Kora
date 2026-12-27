/* The CRM opens light and keeps its own choice, whatever Kanbo is set to. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crmTheme } from "../../lib/crmTheme";
import { useCrmTheme } from "./prefs";

const painted = () => document.documentElement.getAttribute("data-theme");
beforeEach(() => { localStorage.clear(); document.documentElement.removeAttribute("data-theme"); });

describe("the CRM's theme", () => {
  it("opens light, even when Kanbo is dark", () => {
    localStorage.setItem("kanbo-theme", "dark");
    const { result } = renderHook(() => useCrmTheme());
    expect(result.current.theme).toBe("light");
    expect(painted()).toBe("light");
  });

  it("a switch to dark is remembered, and leaves Kanbo's own choice alone", () => {
    localStorage.setItem("kanbo-theme", "light");
    const first = renderHook(() => useCrmTheme());
    act(() => first.result.current.flip());
    expect(painted()).toBe("dark");
    expect(localStorage.getItem("kanbo-theme")).toBe("light");
    first.unmount();
    expect(renderHook(() => useCrmTheme()).result.current.theme).toBe("dark");
  });

  it("follows a change made in another tab, but not a change to Kanbo's", () => {
    const { result } = renderHook(() => useCrmTheme());
    localStorage.setItem("kanbo-theme", "dark");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "kanbo-theme" })); });
    expect(result.current.theme).toBe("light");
    localStorage.setItem("kanbo-crm-theme", "dark");
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key: "kanbo-crm-theme" })); });
    expect(result.current.theme).toBe("dark");
  });
});

/** What's drawn before the app is there (public/theme-init.js) must be what the app then draws, or the page flashes. */
describe("before the first paint", () => {
  const nodeFs = "node:fs", cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  let first: string, device = false, onChange: (() => void)[] = [];
  beforeEach(async () => {
    first = ((await import(/* @vite-ignore */ nodeFs)) as { readFileSync(p: string, e: string): string }).readFileSync(`${cwd}/public/theme-init.js`, "utf8");
    onChange = [];
    vi.stubGlobal("matchMedia", (q: string) => ({ get matches() { return q.includes("prefers-color-scheme: dark") ? device : false; }, addEventListener: (_: string, f: () => void) => onChange.push(f), removeEventListener: (_: string, f: () => void) => { onChange = onChange.filter((x) => x !== f); } }));
    window.history.replaceState({}, "", "/crm/tasks");
  });
  afterEach(() => { vi.unstubAllGlobals(); device = false; window.history.replaceState({}, "", "/"); });

  for (const saved of [null, "light", "dark", "system", "nonsense"]) for (const night of [false, true]) {
    it(`agrees: ${saved ?? "nothing"} picked, on a ${night ? "dark" : "light"} device`, () => {
      device = night;
      localStorage.setItem("kanbo-theme", "dark");
      if (saved) localStorage.setItem("kanbo-crm-theme", saved);
      new Function(first)();
      const before = painted(), want = saved === "dark" || (saved === "system" && night) ? "dark" : "light";
      expect(before).toBe(want);
      expect(crmTheme()).toBe(want);
      renderHook(() => useCrmTheme());
      expect(painted()).toBe(before);
    });
  }

  it("Same as this device follows it as it changes, and only then", () => {
    const { result } = renderHook(() => useCrmTheme());
    act(() => result.current.choose("system"));
    expect(result.current).toMatchObject({ choice: "system", theme: "light" });
    device = true;
    act(() => onChange.forEach((f) => f()));
    expect(painted()).toBe("dark");
    act(() => result.current.choose("light"));
    act(() => onChange.forEach((f) => f()));
    expect(painted()).toBe("light");
  });
});
