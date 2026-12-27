/* Two things that only show on a real phone, worked out from the stylesheets: an iPhone zooms the whole page into a box
   whose type is under 16px, and a finger needs 44px. One rule in kit.css keeps the first for the whole CRM, so what's
   checked is that it's there and that no sheet's own small size beats it. */
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const { readdirSync, readFileSync, statSync } = (await import(/* @vite-ignore */ nodeFs)) as {
  readdirSync: (p: string) => string[]; readFileSync: (p: string, enc: string) => string; statSync: (p: string) => { isDirectory(): boolean };
};
const ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const read = (p: string) => readFileSync(`${ROOT}/${p}`, "utf8");
const walk = (dir: string): string[] => readdirSync(`${ROOT}/${dir}`).flatMap((n) => { const p = `${dir}/${n}`; return statSync(`${ROOT}/${p}`).isDirectory() ? walk(p) : [p]; });
const files = walk("src/crm"), OURS = files.filter((p) => p.endsWith(".css"));

interface Rule { file: string; media: string; selectors: string[]; body: string }
/** split at commas that aren't inside brackets */
function parts(list: string): string[] {
  const out: string[] = []; let deep = 0, at = "";
  for (const ch of list) { if (ch === "(" || ch === "[") deep++; else if (ch === ")" || ch === "]") deep--; if (ch === "," && !deep) { out.push(at.trim()); at = ""; } else at += ch; }
  return [...out, at.trim()].filter(Boolean);
}
function rules(file: string, css = read(file).replace(/\/\*[\s\S]*?\*\//g, ""), media = ""): Rule[] {
  const out: Rule[] = [];
  for (let i = 0; i < css.length;) {
    const open = css.indexOf("{", i); if (open < 0) break;
    const head = css.slice(i, open).split(";").pop()!.trim(); let deep = 1, end = open + 1;
    for (; end < css.length && deep; end++) deep += css[end] === "{" ? 1 : css[end] === "}" ? -1 : 0;
    const body = css.slice(open + 1, end - 1);
    if (/^@(media|supports|container|layer)/.test(head)) out.push(...rules(file, body, `${media} ${head}`.trim()));
    else if (!head.startsWith("@")) out.push({ file, media, selectors: parts(head), body });
    i = end;
  }
  return out;
}
type Weight = [number, number, number];
const heavier = (a: Weight, b: Weight) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
function weight(selector: string): Weight {
  const w: Weight = [0, 0, 0], add = (x: Weight) => x.forEach((n, i) => { w[i] += n; });
  for (let i = 0; i < selector.length;) {
    const rest = selector.slice(i), fn = /^:(is|not|has|where)\(/.exec(rest);
    if (fn) {
      let deep = 1, end = i + fn[0].length; const from = end;
      for (; deep; end++) deep += selector[end] === "(" ? 1 : selector[end] === ")" ? -1 : 0;
      if (fn[1] !== "where") add(parts(selector.slice(from, end - 1)).map(weight).reduce((m, x) => (heavier(x, m) > 0 ? x : m)));
      i = end; continue;
    }
    const m = /^(::[\w-]+)|^(:[\w-]+(?:\([^)]*\))?|\[[^\]]*\]|\.[\w-]+)|^(#[\w-]+)|^([a-zA-Z][\w-]*)/.exec(rest);
    if (m) add(m[3] ? [1, 0, 0] : m[2] ? [0, 1, 0] : [0, 0, 1]);
    i += m ? m[0].length : 1;
  }
  return w;
}
const SCALE = Object.fromEntries([...read("src/styles/kanbo.css").matchAll(/--t-(\w+):\s*([\d.]+)px/g)].map((m) => [m[1], Number(m[2])]));
/** the type size a rule sets, and whether it insists */
function size(body: string): { px: number; insists: boolean } | null {
  const d = body.split(";").map((x) => /^\s*font(?:-size)?\s*:(.*)$/s.exec(x)?.[1]).filter(Boolean).pop(); if (!d) return null;
  const token = /var\(--t-(\w+)/.exec(d), px = token ? SCALE[token[1]] : Number(/(?:^|\s)([\d.]+)px/.exec(d)?.[1]);
  return px ? { px, insists: d.includes("!important") } : null;
}

describe("on a phone, a box a person types in", () => {
  const kit = rules("src/crm/kit/kit.css").find((r) => r.media === "@media (pointer: coarse)" && /^body:has\(\.kcs\) :is\(input, textarea, select, \[contenteditable="true"\]/.test(r.selectors[0]));
  it("has type of 16px, wherever it is in the CRM", () => {
    expect(kit && size(kit.body)).toEqual({ px: 16, insists: false });
  });
  it("isn't made smaller by a sheet of its own, or on the element", () => {
    const rule = weight(kit!.selectors[0]);
    const beats = [...OURS, "src/components/docs/docs.css", "src/styles/kanbo.css"].flatMap((f) => rules(f)).filter((r) => { const s = size(r.body); return s && s.px < 16 && r.selectors.some((x) => s.insists || heavier(weight(x), rule) >= 0); });
    expect(beats.map((r) => `${r.file}: ${r.selectors.join(", ")}`)).toEqual([]);
    const inline = files.filter((p) => p.endsWith(".tsx") && /<(input|textarea|select)\b[^>]*style=\{\{[^}]*font/.test(read(p)));
    expect(inline).toEqual([]);
  });
  it("weighs selectors as a browser does", () => {
    expect([".a .b", "input.c:focus", ":is(.a, #b) > i", ":where(.a) p::before", '.a:not([data-x="1"], b)'].map(weight)).toEqual([[0, 2, 0], [0, 2, 1], [1, 0, 1], [0, 0, 2], [0, 2, 0]]);
  });
});

describe("what a finger presses", () => {
  /** drawn smaller on purpose: each has the rest of its 44 around it, or stands in a column that's 40 */
  const KNOWN = [/\.kck-(chip|pill|x)\b/, /^\.kcr-fpill > button$/, /^\.kct-head \.kct-tick$/];
  it("is 44px where the CRM gives it a size", () => {
    const small = OURS.flatMap((f) => rules(f)).filter((r) => r.media.includes("pointer: coarse"))
      .flatMap((r) => r.selectors.filter((s) => !KNOWN.some((k) => k.test(s))).flatMap((s) => [...r.body.matchAll(/(?:^|[;\s])((?:min-)?(?:height|width)):\s*(\d+)px/g)].filter((m) => Number(m[2]) >= 24 && Number(m[2]) < 44).map((m) => `${r.file}: ${s} { ${m[1]}: ${m[2]}px }`)));
    expect(small).toEqual([]);
  });
  it("is 44px on a tablet too, not only in a narrow window", () => {
    const at = (file: string, s: string) => rules(file).filter((r) => r.media === "@media (pointer: coarse)" && r.selectors.includes(s)).map((r) => r.body).join(";");
    expect(at("src/crm/views/reports/reports.css", ".kcg-grip")).toMatch(/width: 44px; height: 44px/);
    expect(at("src/crm/views/sequences/sequences.css", ".kce-sq-dot")).toMatch(/min-width: 44px; height: 44px/);
    expect(at("src/crm/views/sequences/sequences.css", ".kce-sq-title")).toMatch(/height: 44px/);
    expect(at("src/crm/shell/shell.css", ".kcs-pal-opt")).toMatch(/min-height: 44px/);
    expect(at("src/crm/views/import/import.css", ".kcx-steps button")).toMatch(/min-height: 44px/);
  });
});

describe("an email without a design, in dark", () => {
  it("has a frame as dark as the page, or the browser paints a box behind its words", () => {
    const css = rules("src/crm/views/email/email.css");
    expect(css.find((r) => r.selectors.includes(".kce-frame:not([data-html])"))?.body).toMatch(/color-scheme: inherit/);
  });
});

describe("where a page came from, in a narrow window", () => {
  it("is an arrow that's still named, and the buttons take a second line, so the page's own name isn't cut", () => {
    const all = rules("src/crm/kit/kit.css"), body = (when: RegExp, s: string) => all.filter((r) => when.test(r.media) && r.selectors.includes(s)).map((r) => r.body).join(";");
    expect(body(/^@media \(max-width: 859px\)$/, ".kck-page-head")).toMatch(/flex-wrap:\s*wrap/);
    const narrow = /^@media \(max-width: 1023px\)$/, name = body(narrow, ".kck-crumbs > a > span");
    expect(body(narrow, ".kck-crumbs > a > svg")).toMatch(/display:\s*block/);
    expect(name).toMatch(/clip-path/); expect(name).not.toMatch(/display:\s*none|visibility/);
  });
});
