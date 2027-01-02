// @vitest-environment node
// The words on a block can be read in every colour a calendar can have, in both themes, also when it's over, and when it's chosen.
import { describe, expect, it } from "vitest";
import { projectIdentity } from "../../../lib/projectIdentity";
import { contrast, mixOklab, oklchToRgb, parseColor, type RGBA } from "../../../lib/contrast";
import { paint } from "./paint";

// (kanbo.css, --spec-* and --bg; and grid.css: how much of the ink is left when a block is over, how thin its tint is)
const nodeFs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process, read = (p: string) => readFileSync(`${cwd()}/src/${p}`, "utf8");
const kanbo = read("styles/kanbo.css"), grid = read("components/cal/grid/grid.css");
const both = (name: string) => [...kanbo.matchAll(new RegExp(`--${name}:\\s*([\\d.]+)`, "g"))].map((m) => +m[1]);
const num = (name: string) => { const m = new RegExp(`--${name}:\\s*([\\d.]+)%`).exec(grid); expect(m, name).toBeTruthy(); return +m![1] / 100; };
const THEMES = [0, 1].map((i) => ({ fill: both("spec-fill-l")[i], ink: both("spec-ink-l")[i], inkC: both("spec-ink-c")[i], tint: both("spec-tint")[i] / 100, bg: (i ? parseColor("oklch(0.212 0.004 265)") : parseColor("oklch(1 0 0)")) as RGBA }));
const HUES = Array.from({ length: 36 }, (_, i) => `oklch(0.7 0.14 ${i * 10})`);
const ALL = [...HUES, "#3f7fe0", "#c98a1b", "#8a8f98", "#6b7a90", "#f6bf26", "#33b679", "#616161", "#000000", "#ffffff"];
const parts = (v: string) => /^oklch\((?:var\([^)]*\)|[\d.]+) (?:min\([^,]*\([^)]*\), ([\d.]+)\)|([\d.]+)) ([\d.]+)\)$/.exec(v)!;
const of = (color: string, k: string, l: number, most = 1): RGBA => { const m = parts((paint(color) as Record<string, string>)[k]); expect(m, `${color} ${k}`).toBeTruthy(); return oklchToRgb(l, Math.min(most, +(m[1] ?? m[2])), +m[3]); };

describe("the colours of a block", () => {
  it.each(THEMES.map((t, i) => [i ? "dark" : "light", t] as const))("its words read on its own tint, and still do when it's over (%s)", (_n, t) => {
    for (const c of ALL) {
      const fill = of(c, "--kcb", t.fill), ink = of(c, "--kcb-ink", t.ink, t.inkC), tint = mixOklab(fill, t.bg, t.tint);
      expect(contrast(ink, tint), c).toBeGreaterThanOrEqual(4.5); expect(contrast(ink, t.bg), c).toBeGreaterThanOrEqual(4.5);
      const past = mixOklab(ink, t.bg, num("kcb-past-ink")), faint = mixOklab(fill, t.bg, num("kcb-past-tint"));
      expect(contrast(past, faint), `${c} over`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("white reads on a chosen one", () => { for (const c of ALL) expect(contrast(oklchToRgb(1, 0, 0), of(c, "--kcb-full", 0.52)), c).toBeGreaterThanOrEqual(4.5); });
  it("takes a project's colour, which follows the theme by itself, and the page's own purple", () => {
    const p = projectIdentity({ id: "p", color: "oklch(0.7 0.15 150)" });
    expect((paint(p.fill) as Record<string, string>)["--kcb-full"]).toMatch(new RegExp(` ${p.hue}\\)$`));
    expect(paint("var(--accent)")).toMatchObject({ "--kcb": "var(--accent)" }); expect(paint("nonsense")).toHaveProperty("--kcb"); expect(paint("#3f7fe0")).toBe(paint("#3f7fe0"));
  });
});
describe("what the sheet promises", () => {
  const rule = (sel: string) => { const i = grid.indexOf(`${sel} {`); expect(i, sel).toBeGreaterThanOrEqual(0); return grid.slice(i, grid.indexOf("}", i)); };
  it("an offered time keeps its words in a narrow day", () => expect(rule('.kcb[data-kind="offer"][data-size="m"] .kcb-time')).toContain("display: block"));
  it("a finger has forty for a tick, and never so much of a narrow task that its middle ticks it off", () => {
    const px = (r: string, k: string) => +new RegExp(`[ ;]${k}: (-?\\d+)px`).exec(r)![1], box = rule("  .kcb > .kcb-tick"), all = rule("  .kcb > .kcb-tick > .kglyph::before"), m = rule('.kcb[data-size="m"] > .kcb-tick > .kglyph::before'); expect(px(m, "height")).toBeGreaterThanOrEqual(40);
    // (the box begins 8 in, its area 4 before that)
    const [, most, part, less] = /width: min\((\d+)px, calc\((\d+)% - (\d+)px\)\)/.exec(box)!; expect(px(all, "left")).toBe(-4); expect(all).toContain("width: calc(100% + 4px)"); expect(+most + 4).toBeGreaterThanOrEqual(40); expect([less, +part < 48]).toEqual(["8", true]);
    // (the circle's own box, wider than that in a sliver, takes no finger: only the area does)
    expect(rule("  .kcb > .kcb-tick > .kglyph")).toContain("pointer-events: none"); expect(all).toContain("pointer-events: auto");
  });
  it("on a phone, where its details lie over the days, a chosen one has no dots to pull", () => expect(grid).toContain('.kcg:not([data-narrow]) .kcb[data-sel][data-size="m"] > .kcb-pull { display: block'));
  it("a task taken out of a panel that lies over the days gets to them", () => { const r = rule("html[data-kdnd-active] .kcp-veil, html[data-kdnd-active][data-kcal-held] .kcal-side[data-over]"); expect(r).toContain("pointer-events: none"); expect(r).toContain("opacity: 0"); });
  it("what's over has its tint in a month as well as in the hours", () => expect(rule(".kcg, .kmg")).toContain("--kcb-past-tint"));
  it("the whole-day row scrolls once it's open", () => expect(rule(".kcg-rowscroll[data-open]")).toContain("overflow: hidden auto"));
  it("the hours of a second zone are as dark as the first's, with room for \"10:30 PM\"", () => { expect(rule(".kcg-labels:not([data-main])")).not.toContain("opacity"); expect(+/--zone: (\d+)px/.exec(rule(".kcg[data-twelve]"))![1]).toBeGreaterThanOrEqual(60); });
});
