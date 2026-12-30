/* ============================================================
   KANBO — appearance personalization
   Accent hue + text size, persisted locally and applied by overriding
   CSS custom properties / zoom on <html>. No backend — each preference
   is a localStorage key read on boot and re-applied.

   (Accent works via the design-system's CSS vars; text size uses `zoom`
   because the UI is inline-styled in px, so a root font-size wouldn't
   cascade — zoom scales the whole app uniformly, modals included. vh
   units zoom too, so kanbo.css sizes the app shells with the 100% chain
   instead of 100vh; see `#root` there. `--zoom` is published for any code
   that has to convert getBoundingClientRect() pixels back to CSS pixels.)
   ============================================================ */

import { isNative } from "./native";

export type AccentId = "violet" | "blue" | "teal" | "green" | "amber" | "rose" | "magenta";
export type TextSize = "small" | "normal" | "large";
export type ThemeName = "light" | "dark";

export type Density = "comfortable" | "compact";

// ambient: the old opt-in aurora drift. The aurora is retired (Paper & Navy
// has one static halo), so it's kept only so saved preferences still load.
// The optional fields default to comfortable rows, suggestions on and Kanbo's
// AI on (an Appearance saved before they existed reads as those defaults):
//   density     — list row height; applyAppearance sets <html data-density>
//   suggestions — Kanbo's suggested plan on Today (ghost blocks)
//   ai          — AI features; off falls back to on-device rules
export interface Appearance {
  accent: AccentId; textSize: TextSize; ambient: boolean;
  density?: Density; suggestions?: boolean; ai?: boolean;
}

// One colour each, the same in both themes: as bright and as pure as white words still read on, which also shows on every surface. kanbo.css
// works the rest out from it (hover, edge, tints, words on light); `onDark` is what words wear on dark. Violet's are kanbo.css's own.
export const ACCENTS: { id: AccentId; label: string; color: string; onDark: string }[] = [
  { id: "violet", label: "Violet", color: "oklch(0.578 0.231 286)", onDark: "oklch(0.72 0.15 287)" },
  { id: "blue", label: "Blue", color: "oklch(0.566 0.226 262)", onDark: "oklch(0.72 0.15 264)" },
  { id: "teal", label: "Teal", color: "oklch(0.544 0.087 195)", onDark: "oklch(0.72 0.12 195)" },
  { id: "green", label: "Green", color: "oklch(0.54 0.126 155)", onDark: "oklch(0.72 0.15 155)" },
  { id: "amber", label: "Amber", color: "oklch(0.563 0.123 62)", onDark: "oklch(0.72 0.15 75)" },
  { id: "rose", label: "Rose", color: "oklch(0.583 0.221 18)", onDark: "oklch(0.72 0.15 18)" },
  { id: "magenta", label: "Magenta", color: "oklch(0.586 0.235 330)", onDark: "oklch(0.72 0.15 330)" },
];

const ZOOM: Record<TextSize, string> = { small: "0.94", normal: "1", large: "1.08" };

/** The current text-size zoom on <html> (1 when unset) — divide rect pixels by it. */
export function uiZoom(): number {
  if (typeof document === "undefined") return 1;
  const z = parseFloat(document.documentElement.style.getPropertyValue("--zoom"));
  return Number.isFinite(z) && z > 0 ? z : 1;
}

export const DEFAULT_APPEARANCE: Appearance = { accent: "violet", textSize: "normal", ambient: false, density: "comfortable", suggestions: true, ai: true };

export function loadAppearance(): Appearance {
  const get = (k: string, fallback: string) => { try { return localStorage.getItem(k) || fallback; } catch { return fallback; } };
  const accent = get("kanbo-accent", "violet") as AccentId;
  const textSize = get("kanbo-textsize", "normal") as TextSize;
  return {
    accent: ACCENTS.some((a) => a.id === accent) ? accent : "violet",
    textSize: ["small", "normal", "large"].includes(textSize) ? textSize : "normal",
    ambient: get("kanbo-ambient", "off") === "on",
    density: get("kanbo-density", "comfortable") === "compact" ? "compact" : "comfortable",
    suggestions: get("kanbo-suggestions", "on") !== "off",
    ai: get("kanbo-ai", isNative() ? "off" : "on") !== "off",
  };
}
/** The iPhone and Android app uses the AI only once the person has said yes to who it is and what it's sent (Apple 5.1.2, and
 *  Google's rule on people's data): off until then, and asked once (components/AiAsk). The website's stays on unless switched off. */
export const answerAi = (yes: boolean): void => { try { localStorage.setItem("kanbo-ai", yes ? "on" : "off"); } catch { /* asked again next time */ } };
export const aiUnasked = (): boolean => { try { return isNative() && localStorage.getItem("kanbo-ai") === null; } catch { return false; } };

export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement) {
  const accent = ACCENTS.find((x) => x.id === a.accent);
  for (const [k, v] of [["--accent", accent?.color], ["--accent-on-dark", accent?.onDark]] as const) {
    if (v && a.accent !== "violet") root.style.setProperty(k, v); else root.style.removeProperty(k);
  }
  root.style.zoom = ZOOM[a.textSize]; // Chromium/WebKit — scales the whole app uniformly
  root.style.setProperty("--zoom", ZOOM[a.textSize]);
  root.setAttribute("data-ambient", a.ambient ? "on" : "off");
  root.setAttribute("data-density", a.density === "compact" ? "compact" : "comfortable");
}

export function saveAppearance(a: Appearance) {
  try {
    localStorage.setItem("kanbo-accent", a.accent);
    localStorage.setItem("kanbo-textsize", a.textSize);
    localStorage.setItem("kanbo-ambient", a.ambient ? "on" : "off");
    localStorage.setItem("kanbo-density", a.density === "compact" ? "compact" : "comfortable");
    localStorage.setItem("kanbo-suggestions", a.suggestions === false ? "off" : "on");
    if (a.ai !== false || !aiUnasked()) localStorage.setItem("kanbo-ai", a.ai === false ? "off" : "on"); // (a larger text size isn't an answer)
  } catch { /* private mode */ }
  applyAppearance(a);
}
