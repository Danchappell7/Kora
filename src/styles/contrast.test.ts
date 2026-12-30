/* Guards the design tokens in kanbo.css against contrast regressions:
   resolves every token per theme (exactly as <html> sees it — `:root` matches
   in BOTH themes) and checks WCAG 2.x ratios for text, chips, controls and
   every accent colour. */
import { describe, it, expect } from "vitest";
import { contrast, mixOklab, over, oklchToRgb, parseColor, rgbToOklch, type RGBA } from "../lib/contrast";
import { ACCENTS, applyAppearance } from "../lib/appearance";
import { projectPaint } from "../components/primitives/kit";
import { MEMBERS, PROJECTS, TAGS } from "../data/data";
import { SPECTRUM, projectIdentity, spectrumColor } from "../lib/projectIdentity";

type Theme = "light" | "dark";

// Read the stylesheet from disk (the test config stubs CSS imports, `?raw`
// included). The module name is a variable so tsc doesn't need @types/node.
const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process; // vitest runs from the project root
const css = readFileSync(`${cwd()}/src/styles/kanbo.css`, "utf8");

/** Custom properties declared on <html> for a theme (top-level rules only). */
function tokens(theme: Theme, inline: Record<string, string> = {}): Record<string, string> {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import[^\n]*\n/g, "");
  const out: Record<string, string> = {};
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const sels = m[1].split(",").map((s) => s.trim());
    if (!sels.some((s) => s === ":root" || s === `[data-theme="${theme}"]`)) continue;
    for (const d of m[2].split(/;(?![^(]*\))/)) {
      const i = d.indexOf(":");
      const k = d.slice(0, i).trim();
      if (i > 0 && k.startsWith("--")) out[k] = d.slice(i + 1).trim();
    }
  }
  return { ...out, ...inline };
}

function resolve(value: string, t: Record<string, string>, depth = 0): string {
  if (depth > 20) throw new Error("var() cycle: " + value);
  const re = /var\(\s*(--[\w-]+)\s*(?:,\s*((?:[^()]|\([^()]*\))*))?\)/;
  let v = value, m: RegExpMatchArray | null;
  while ((m = v.match(re))) {
    const rep = t[m[1]] !== undefined ? resolve(t[m[1]], t, depth + 1) : m[2] ?? "";
    v = v.slice(0, m.index) + rep + v.slice((m.index ?? 0) + m[0].length);
  }
  return v.trim();
}

/** Fold numeric calc(a * b) / calc(a + b) (the spectrum's chroma trims and neighbour hue). */
function calcs(expr: string): string {
  let v = expr, prev = "";
  while (v !== prev) {
    prev = v;
    v = v.replace(/calc\(\s*(-?[\d.]+)\s*([*+-])\s*(-?[\d.]+)\s*\)/g, (_, a, op, b) => String(op === "*" ? +a * +b : op === "+" ? +a + +b : +a - +b));
  }
  return v;
}

/** Evaluate the colour forms the tokens use: oklch/hex, color-mix with transparent / black / white, and in oklab (project tints). */
function color(expr: string): RGBA {
  const s = calcs(expr.trim());
  let m = s.match(/^color-mix\(in oklab,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+)\)$/);
  if (m) return mixOklab(color(m[1]), color(m[3]), parseFloat(m[2]) / 100);
  m = s.match(/^color-mix\(in oklch,\s*(.+?)\s+([\d.]+)%\s*,\s*transparent\s*\)$/);
  if (m) { const c = color(m[1]); return { ...c, a: c.a * parseFloat(m[2]) / 100 }; }
  m = s.match(/^color-mix\(in oklch,\s*oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)\s*,\s*(black|white)\s+([\d.]+)%\s*\)$/);
  if (m) {
    const [L, C, H, p] = [+m[1], +m[2], +m[3], +m[5] / 100];
    return m[4] === "black" ? oklchToRgb(L * (1 - p), C * (1 - p), H) : oklchToRgb(L + (1 - L) * p, C * (1 - p), H);
  }
  const c = parseColor(s);
  if (!c) throw new Error("unparsed colour: " + s);
  return c;
}

const tok = (name: string, t: Record<string, string>) => color(resolve(`var(${name})`, t));
const solid = (c: RGBA, bg: RGBA) => (c.a < 1 ? over(c, bg) : c);

function surfaces(t: Record<string, string>) {
  const bg = tok("--bg", t);
  return {
    canvas: bg,
    panel: solid(tok("--bg-deep", t), bg),
    card: solid(tok("--surface", t), bg),
    well: solid(tok("--surface-2", t), bg),
    raised: solid(tok("--surface-raised", t), bg),
    solid: solid(tok("--surface-solid", t), bg),
  };
}
const worst = (fg: RGBA, bgs: Record<string, RGBA>) => Math.min(...Object.values(bgs).map((b) => contrast(fg, b)));

/** The inline properties applyAppearance() writes on <html> for an accent. */
function accentInline(accent: (typeof ACCENTS)[number]["id"]): Record<string, string> {
  const props: Record<string, string> = {};
  const root = {
    style: { setProperty: (k: string, v: string) => { props[k] = v; }, removeProperty: (k: string) => { delete props[k]; }, zoom: "" },
    setAttribute() { /* data-ambient */ },
  } as unknown as HTMLElement;
  applyAppearance({ accent, textSize: "normal", ambient: false }, root);
  delete props["--zoom"];
  return props;
}

const TEXT_STATUS = ["--st-todo", "--st-progress", "--st-review", "--st-blocked", "--st-done", "--prio-low", "--prio-medium", "--prio-high", "--prio-urgent", "--signal", "--warn", "--ok"];
const STATUS_FILLS = ["--st-todo-fill", "--st-progress-fill", "--st-review-fill", "--st-blocked-fill", "--st-done-fill", "--warn-fill"];
/** The one colour of a token that's still written as a gradient (--grad and its like: a name kept from the
 *  look before). Throws if its ends differ: Kanbo's purple is plain. */
function plain(gradient: string): RGBA {
  const inside = gradient.match(/^linear-gradient\((.*)\)$/)?.[1] ?? "", ends: string[] = [""];
  let depth = 0;
  for (const ch of inside) {
    if (ch === "(") depth++; else if (ch === ")") depth--;
    if (ch === "," && !depth) ends.push(""); else ends[ends.length - 1] += ch;
  }
  if (ends.length !== 2 || ends[0].trim() !== ends[1].trim()) throw new Error("not one plain colour: " + gradient);
  return color(ends[0].trim());
}
const TAG_PALETTE = ["oklch(0.74 0.16 305)", "oklch(0.74 0.14 230)", "oklch(0.75 0.13 155)", "oklch(0.78 0.15 70)", "oklch(0.66 0.2 20)", "oklch(0.7 0.02 240)", "oklch(0.78 0.1 45)"];

describe.each(["light", "dark"] as const)("%s theme tokens", (theme) => {
  const t = tokens(theme);
  const bgs = surfaces(t);

  it("declares every light-block token again in the dark block (no light leaks)", () => {
    const lightBlock = css.match(/:root, \[data-theme="light"\] \{([\s\S]*?)\n\}/)![1];
    const darkBlock = css.match(/\n\[data-theme="dark"\] \{([\s\S]*?)\n\}/)![1];
    const names = (b: string) => new Set([...b.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const missing = [...names(lightBlock)].filter((n) => !names(darkBlock).has(n));
    expect(missing).toEqual([]);
  });

  it("body text ≥ 7:1 and secondary/tertiary/meta text ≥ 4.5:1 on every surface", () => {
    expect(worst(tok("--ink", t), bgs)).toBeGreaterThanOrEqual(7);
    for (const n of ["--ink-2", "--ink-3", "--ink-4"]) expect(worst(tok(n, t), bgs), n).toBeGreaterThanOrEqual(4.5);
  });

  it("status and priority colours read as text, including on their own chip tint", () => {
    const fill = 0.14; // the heaviest tint status pills use (project health pill: 14%)
    for (const n of TEXT_STATUS) {
      const c = tok(n, t);
      expect(worst(c, { canvas: bgs.canvas, card: bgs.card, raised: bgs.raised, solid: bgs.solid }), n).toBeGreaterThanOrEqual(4.5);
      for (const under of [bgs.canvas, bgs.card]) expect(contrast(c, over({ ...c, a: fill }, under)), `${n} on tint`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("accent-coloured text (--accent-text) ≥ 4.5:1 on every surface, for every accent", () => {
    for (const a of ACCENTS) expect(worst(tok("--accent-text", tokens(theme, accentInline(a.id))), bgs), a.id).toBeGreaterThanOrEqual(4.5);
  });

  it("text on an accent button (--on-accent on --accent-fill, and on its hover) ≥ 4.5:1, for every accent", () => {
    for (const a of ACCENTS) {
      const ta = tokens(theme, accentInline(a.id));
      expect(contrast(tok("--on-accent", ta), tok("--accent-fill", ta)), a.id).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tok("--on-accent", ta), tok("--accent-hover", ta)), `${a.id} hover`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("focus ring (--accent) and the empty-checkbox outline are ≥ 3:1 (WCAG 1.4.11)", () => {
    for (const a of ACCENTS) expect(contrast(tok("--accent", tokens(theme, accentInline(a.id))), bgs.canvas), a.id).toBeGreaterThanOrEqual(3);
    expect(worst(tok("--control-border", t), bgs)).toBeGreaterThanOrEqual(3);
  });

  it("white text on the destructive fill ≥ 4.5:1", () => {
    expect(css).toMatch(/\.kbtn\[data-variant="danger"\] \{ background: var\(--danger-fill\);[^}]* color: oklch\(1 0 0\)/);
    expect(contrast(parseColor("oklch(1 0 0)")!, tok("--danger-fill", t))).toBeGreaterThanOrEqual(4.5);
  });

  it("status fills (glyphs, bars, charts) are ≥ 3:1 on the canvas and on cards", () => {
    for (const n of STATUS_FILLS) {
      for (const [k, under] of [["canvas", bgs.canvas], ["card", bgs.card]] as const) expect(contrast(tok(n, t), under), `${n} on ${k}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("quiet icons (--icon-quiet) are ≥ 3:1 on every surface", () => {
    expect(worst(tok("--icon-quiet", t), bgs)).toBeGreaterThanOrEqual(3);
  });

  it("the focus ring (--accent) is ≥ 3:1 on every surface, for every accent", () => {
    for (const a of ACCENTS) expect(worst(tok("--accent", tokens(theme, accentInline(a.id))), bgs), a.id).toBeGreaterThanOrEqual(3);
  });

  it("Today's focus phrase (--grad-text) is one plain colour, ≥ 4.5:1 on every surface, for every accent", () => {
    for (const a of ACCENTS) expect(worst(plain(resolve("var(--grad-text)", tokens(theme, accentInline(a.id)))), bgs), a.id).toBeGreaterThanOrEqual(4.5);
  });

  it("meters and bars (--grad) are one plain colour, ≥ 3:1 on every surface, for every accent", () => {
    for (const a of ACCENTS) expect(worst(plain(resolve("var(--grad)", tokens(theme, accentInline(a.id)))), bgs), a.id).toBeGreaterThanOrEqual(3);
  });

  it("the page's one big action (--grad-action, and under the pointer) is plain, and its words read ≥ 4.5:1, for every accent", () => {
    for (const a of ACCENTS) for (const name of ["--grad-action", "--grad-action-hover"]) {
      const ta = tokens(theme, accentInline(a.id));
      expect(contrast(tok("--on-accent", ta), plain(resolve(`var(${name})`, ta))), `${a.id} ${name}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("pill text reads on its tint (and its hover tint) on every surface — sidebar, lanes and wells too — for every tone and accent", () => {
    // as kanbo.css draws it: the tone mixed toward --pill-ink-mix by --pill-ink-shift,
    // on the tone at the .kpill tint (and the deeper tint of a hovered button pill)
    const pct = (re: RegExp) => parseFloat(css.match(re)![1]) / 100;
    const tints = [pct(/\n\.kpill \{[^}]*background: color-mix\(in oklch, var\(--pill\) ([\d.]+)%/), pct(/\nbutton\.kpill:hover \{ background: color-mix\(in oklch, var\(--pill\) ([\d.]+)%/)];
    const mix = resolve("var(--pill-ink-mix)", t), shift = parseFloat(resolve("var(--pill-ink-shift)", t)) / 100;
    expect(css).toMatch(/\n\.kpill \{[^}]*color: color-mix\(in oklch, var\(--pill\), var\(--pill-ink-mix\) var\(--pill-ink-shift\)\);/);
    const ink = (c: RGBA) => {
      const o = rgbToOklch(c);
      return mix === "black" ? oklchToRgb(o.l * (1 - shift), o.c * (1 - shift), o.h) : oklchToRgb(o.l + (1 - o.l) * shift, o.c * (1 - shift), o.h);
    };
    const check = (c: RGBA, what: string) => {
      for (const a of tints) for (const [k, under] of Object.entries(bgs)) {
        expect(contrast(ink(c), over({ ...c, a }, under)), `${what} on ${k} at ${a * 100}%`).toBeGreaterThanOrEqual(4.5);
      }
    };
    for (const n of ["--ok", "--warn", "--signal", "--ink-3"]) check(tok(n, t), n);
    for (const a of ACCENTS) check(tok("--accent-text", tokens(theme, accentInline(a.id))), a.id);
  });

  it("meta text stays AA on hovered, pressed and selected rows", () => {
    const rows = {
      hover: over(tok("--fill-1", t), bgs.canvas),
      pressed: over(tok("--fill-2", t), bgs.canvas),
      selected: over(tok("--bg-selected", t), bgs.canvas),
      "sidebar hover": over(tok("--fill-1", t), bgs.panel),
    };
    for (const n of ["--ink-3", "--ink-4"]) expect(worst(tok(n, t), rows), n).toBeGreaterThanOrEqual(4.5);
    expect(worst(tok("--accent-text", t), rows), "accent text").toBeGreaterThanOrEqual(4.5);
  });

  it("the sidebar row you're on (a flat grey, both sidebars): its name, its count and the red count read, and its icon shows", () => {
    const row = over(tok("--fill-2", t), bgs.panel);
    for (const n of ["--ink", "--ink-3", "--signal"]) expect(contrast(tok(n, t), row), n).toBeGreaterThanOrEqual(4.5);
    for (const a of ACCENTS) expect(contrast(tok("--accent-text", tokens(theme, accentInline(a.id))), row), a.id).toBeGreaterThanOrEqual(3);
  });

  it("tooltips (--bg on --ink) and avatar initials read clearly", () => {
    expect(contrast(tok("--bg", t), tok("--ink", t))).toBeGreaterThanOrEqual(7);
    const n = (k: string) => parseFloat(resolve(`var(${k})`, t));
    for (let h = 0; h < 360; h += 15) {
      const disc = oklchToRgb(n("--av-bg-l"), n("--av-bg-c"), h);
      expect(contrast(oklchToRgb(n("--av-fg-l"), n("--av-fg-c"), h), disc), `hue ${h}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("project and tag dots (projectPaint at --pl) are ≥ 3:1 on the canvas and the sidebar", () => {
    const palette = [...PROJECTS.map((p) => p.color), ...Object.values(TAGS).map((g) => g.color), ...MEMBERS.map((m) => m.color), "#1f6feb", "not a colour"];
    for (const c of palette) {
      const dot = color(resolve(projectPaint(c).solid, t));
      for (const [k, under] of [["canvas", bgs.canvas], ["sidebar", bgs.panel]] as const) expect(contrast(dot, under), `${c} on ${k}`).toBeGreaterThanOrEqual(3);
    }
  });

  describe("project spectrum (lib/projectIdentity.ts): all twelve hues", () => {
    const ids = SPECTRUM.map((sp) => ({ sp, id: projectIdentity({ id: `p-${sp.key}`, color: spectrumColor(sp.key) }) }));
    const raised = bgs.raised;

    it("the fill (block edges, the Daybeam, active bars) is ≥ 3:1 on every surface", () => {
      for (const { sp, id } of ids) expect(worst(color(resolve(id.fill, t)), bgs), sp.name).toBeGreaterThanOrEqual(3);
    });

    it("the ink (project-coloured text) is ≥ 4.5:1 on its own tint and on every surface", () => {
      for (const { sp, id } of ids) {
        const ink = color(resolve(id.ink, t)), tint = color(resolve(id.tint, t));
        expect(contrast(ink, tint), `${sp.name} ink on tint`).toBeGreaterThanOrEqual(4.5);
        expect(worst(ink, bgs), `${sp.name} ink`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("text on the tint (Today blocks, hovered chips) stays AA: --ink, --ink-2 and --ink-3", () => {
      for (const { sp, id } of ids) {
        const tint = color(resolve(id.tint, t));
        for (const n of ["--ink", "--ink-2", "--ink-3"]) expect(contrast(tok(n, t), tint), `${n} on ${sp.name} tint`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it("the tint is a quiet wash: the fill mixed at --spec-tint over --bg-raised", () => {
      const pct = parseFloat(resolve("var(--spec-tint)", t)) / 100;
      for (const { sp, id } of ids) {
        const tint = color(resolve(id.tint, t)), fill = color(resolve(id.fill, t)), mixed = mixOklab(fill, raised, pct);
        for (const k of ["r", "g", "b"] as const) expect(tint[k], sp.name).toBeCloseTo(mixed[k], 6);
        expect(contrast(tint, raised), sp.name).toBeLessThan(1.6);   // a wash, never a loud fill
      }
    });

    it("fill and ink sit inside sRGB, so what's on screen is what's measured here (no clipping, no wide-gamut drift)", () => {
      for (const { sp, id } of ids) {
        for (const expr of [id.fill, id.ink]) {
          const m = calcs(resolve(expr, t)).match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)!;
          const [L, C, H] = [+m[1], +m[2], +m[3]];
          const back = rgbToOklch(oklchToRgb(L, C, H));
          expect(Math.abs(back.l - L), `${sp.name} ${expr}`).toBeLessThan(0.003);
          expect(Math.abs(back.c - C), `${sp.name} ${expr}`).toBeLessThan(0.003);
        }
      }
    });
  });

  it("tag chips (chipInk on chipFill) ≥ 4.5:1 for the whole tag palette", () => {
    const fill = parseFloat(resolve("var(--chip-fill)", t)) / 100;
    const mix = resolve("var(--chip-ink-mix)", t), shift = resolve("var(--chip-ink-shift)", t);
    for (const c of TAG_PALETTE) {
      const ink = color(`color-mix(in oklch, ${c}, ${mix} ${shift})`);
      for (const under of [bgs.card, bgs.canvas]) expect(contrast(ink, over({ ...parseColor(c)!, a: fill }, under)), c).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("the accents (appearance.ts ↔ kanbo.css)", () => {
  it("violet's in the list is the styles' own, and it leaves nothing on <html>", () => {
    expect(resolve("var(--accent)", tokens("light"))).toBe(ACCENTS[0].color);
    expect(resolve("var(--accent)", tokens("dark"))).toBe(ACCENTS[0].color);
    expect(resolve("var(--accent-text)", tokens("dark"))).toBe(ACCENTS[0].onDark);
    expect(accentInline("violet")).toEqual({});
    expect(accentInline("teal")).toEqual({ "--accent": ACCENTS[2].color, "--accent-on-dark": ACCENTS[2].onDark });
  });

  it("each is as bright as white words allow, and pure: vivid, or at the edge of what a screen shows, and never past it (what's drawn is what's measured here)", () => {
    for (const a of ACCENTS) {
      const [L, C, H] = a.color.match(/[\d.]+/g)!.map(Number), white = contrast(parseColor("oklch(1 0 0)")!, parseColor(a.color)!);
      expect(white, a.id).toBeGreaterThanOrEqual(4.6); expect(white, a.id).toBeLessThan(4.9);
      const drawn = rgbToOklch(oklchToRgb(L, C, H)), purer = rgbToOklch(oklchToRgb(L, C * 1.12, H));
      expect(Math.abs(drawn.c - C), a.id).toBeLessThan(0.003);
      expect(C >= 0.22 || Math.abs(purer.c - C * 1.12) > 0.003, `${a.id} could be purer`).toBe(true);
    }
  });

  it("a filled button has a line round it that's a little darker than it is, under the pointer too", () => {
    for (const a of ACCENTS) {
      const t = tokens("light", accentInline(a.id)), [fill, hover, edge] = ["--accent-fill", "--accent-hover", "--accent-edge"].map((n) => contrast(parseColor("oklch(1 0 0)")!, tok(n, t)));
      expect(hover, a.id).toBeGreaterThan(fill); expect(edge, a.id).toBeGreaterThan(hover); expect(edge / fill, a.id).toBeLessThan(1.45);
    }
  });
});

/* A record's or a list's tile in the CRM: plain colour, its sign in white, the same in both themes. */
it("the CRM's tiles: the white sign on each of the nine colours is ≥ 3:1, and each is a colour a screen can show", () => {
  const kit = readFileSync(`${cwd()}/src/crm/kit/kit.css`, "utf8"), solids = [...kit.matchAll(/--kck-solid: (oklch\(([\d.]+) ([\d.]+) [\d.]+\));/g)];
  expect(kit).toMatch(/\.kck-obj \{[^}]*background: var\(--kck-solid\); color: oklch\(1 0 0\);/);
  expect(solids).toHaveLength(9);
  for (const [, c, , chroma] of solids) {
    expect(contrast(parseColor("oklch(1 0 0)")!, parseColor(c)!), c).toBeGreaterThanOrEqual(3.2);
    expect(Math.abs(rgbToOklch(parseColor(c)!).c - +chroma), c).toBeLessThan(0.004);
  }
});

/* A project without an emoji: its initial in white on a solid colour, the same in both themes; the colours to pick from are the same twelve. */
it("a project's initial: white on each of the twelve colours is ≥ 3:1, each stands out on every surface, and eight are the CRM's own", () => {
  const solids = new Map([...css.matchAll(/\[data-spectrum="(\w+)"\] \{ --p-solid: (oklch\(([\d.]+) ([\d.]+) [\d.]+\)); \}/g)].map(([, key, c, , chroma]) => [key, { c, chroma: +chroma }]));
  expect([...solids.keys()].sort()).toEqual(SPECTRUM.map((s) => s.key).sort());
  for (const [key, { c, chroma }] of solids) {
    expect(contrast(parseColor("oklch(1 0 0)")!, parseColor(c)!), key).toBeGreaterThanOrEqual(3.2);
    expect(Math.abs(rgbToOklch(parseColor(c)!).c - chroma), key).toBeLessThan(0.004);
    for (const theme of ["light", "dark"] as const) {
      const t = tokens(theme);
      for (const bg of ["--bg", "--bg-deep", "--surface", "--surface-raised"]) expect(contrast(parseColor(c)!, parseColor(resolve(t[bg], t))!), `${key} on ${theme} ${bg}`).toBeGreaterThanOrEqual(2.9);
    }
  }
  const kit = readFileSync(`${cwd()}/src/crm/kit/kit.css`, "utf8"), theirs = new Set([...kit.matchAll(/--kck-solid: (oklch\([^)]+\));/g)].map((m) => m[1]));
  expect([...solids.values()].filter((s) => theirs.has(s.c))).toHaveLength(8);
});

/* The amber notice in Settings › Developers: "This isn't switched on yet" (everyone sees it from the
   moment the site ships until 0050 is live; demo mode can't show it, so a screenshot won't catch this)
   and a new API key's "shown once" warning. Read from its own stylesheet, on every surface. */
describe.each(["light", "dark"] as const)("%s theme: the notice in Settings › Developers", (theme) => {
  const t = tokens(theme);
  const dev = readFileSync(`${cwd()}/src/components/settings/developers.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => {
    const at = dev.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`no rule for ${selector}`);
    return dev.slice(at + selector.length + 2, dev.indexOf("}", at));
  };
  const prop = (block: string, name: string) => {
    const m = block.match(new RegExp(`(?:^|[\\s;])${name}:\\s*([^;]+);`));
    if (!m) throw new Error(`no ${name} in ${block}`);
    return color(resolve(m[1], t));
  };
  const box = rule(".kdev-warn");
  const fill = prop(box, "background");
  const ink = prop(box, "color");
  const icon = prop(rule(".kdev-warn > svg"), "color");

  it.each(Object.entries(surfaces(t)))("reads on %s: text ≥ 4.5:1, icon ≥ 3:1", (_, under) => {
    const behind = solid(fill, under);
    expect(contrast(solid(ink, behind), behind)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(solid(icon, behind), behind)).toBeGreaterThanOrEqual(3);
  });
});
