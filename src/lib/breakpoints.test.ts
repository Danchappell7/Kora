/* Where the phone's layout ends and the computer's begins: one number in
   breakpoints.ts, and the same one written out in every style sheet. */
import { describe, expect, it } from "vitest";
import { ONE_PANE, PHONE, PHONE_BELOW } from "./breakpoints";

const nodeFs = "node:fs";
const { readFileSync, readdirSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync(p: string, enc: string): string; readdirSync(p: string, o: { recursive: true }): string[] };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const src = `${cwd()}/src`;
const files = readdirSync(src, { recursive: true }).filter((f) => /\.(css|tsx?)$/.test(f) && !/\.test\./.test(f)).map((f) => ({ f, text: readFileSync(`${src}/${f}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "") }));
const sheet = (f: string) => files.find((x) => x.f === f)!.text;

/** every question about the window's width, in a style sheet or in code: [file, the whole query] */
const asked = files.flatMap(({ f, text }) => [...text.matchAll(/@media[^{]*|["'`](\([^"'`]*width[^"'`]*)["'`]/g)].map((m) => [f, m[1] ?? m[0]] as const)).filter(([, q]) => /-width:\s*\d/.test(q));
/** what's inside `@media <query> { … }`, all of them in one sheet put together */
function inside(css: string, query: string): string {
  let out = "";
  for (let at = css.indexOf(`@media ${query} {`); at >= 0; at = css.indexOf(`@media ${query} {`, at + 1)) {
    let i = css.indexOf("{", at) + 1, depth = 1; const from = i;
    for (; i < css.length && depth; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
    out += css.slice(from, i - 1);
  }
  return out;
}

describe("the width that decides", () => {
  it("is 800: an iPad mini held upright has a phone's layout, and every bigger one a computer's", () => {
    expect(PHONE_BELOW).toBe(800);
    expect(PHONE).toBe("(max-width: 799px)");
    expect(ONE_PANE).toBe("(max-width: 1024px)");
  });

  it("is the only one: nothing still changes at the old 860", () => {
    expect(asked.length).toBeGreaterThan(150);          // (or this would pass by finding nothing)
    expect(asked.filter(([, q]) => /width:\s*8(59|60|61)(\.\d+)?px/.test(q))).toEqual([]);
  });

  it("leaves no width without a layout, and none with both", () => {
    // 800 belongs to the computer: a phone's rule stops at 799, a computer's starts at 800
    expect(asked.filter(([, q]) => /max-width:\s*800px|min-width:\s*799px|(max|min)-width:\s*(799|800)\.\d/.test(q))).toEqual([]);
  });

  it("is asked for by name in code", () => {
    const written = files.filter(({ f }) => /\.tsx?$/.test(f) && f !== "lib/breakpoints.ts").flatMap(({ f, text }) => [...text.matchAll(/(useMediaQuery|matchMedia|useNarrow)\??\.?\(\s*["'`]\(m(ax|in)-width:\s*(799|800|1024)px\)/g)].map((m) => `${f}: ${m[0]}`));
    expect(written).toEqual([]);
  });
});

describe("a phone's layout on a small tablet", () => {
  const kanbo = sheet("styles/kanbo.css"), small = inside(kanbo, "(min-width: 600px) and (max-width: 799px)");
  it("holds the page to 680 and puts it in the middle", () => {
    expect(small).toMatch(/--gutter:\s*max\(16px, calc\(\(100vw - 680px\) \/ 2\)\)/);
  });
  it("holds a bottom sheet to 560", () => {
    expect(small).toMatch(/\.ksheet-layer\[data-side\] \.ksheet\s*\{[^}]*width:\s*560px/);
  });
  it("has the bar's five places over the same 680, in Kanbo and in the CRM", () => {
    const held = /padding-inline:\s*max\(4px, calc\(\(100% - 680px\) \/ 2\)\)|paddingInline: "max\(4px, calc\(\(100% - 680px\) \/ 2\)\)"|max\(4px, calc\(\(100% - 680px\) \/ 2\)\)/;
    expect(sheet("components/MobileNav.tsx")).toMatch(held);
    expect(sheet("crm/shell/shell.css")).toMatch(held);
  });
});

describe("a finger on a big screen", () => {
  const touch = inside(sheet("styles/touch.css"), "(pointer: coarse) and (min-width: 800px)");
  it("has rows, menus and fields tall enough to press", () => {
    expect(touch).toMatch(/--row-h:\s*44px/);
    expect(touch).toMatch(/\[data-kpop\] \[role\^="menuitem"\]\s*\{\s*min-height:\s*40px/);
    expect(touch).toMatch(/width:\s*max\(100%, 44px\); height:\s*max\(100%, 44px\)/);
  });
  it("comes after Kanbo's own sheet, whose sizes it changes", () => {
    const main = sheet("main.tsx");
    expect(main.indexOf("styles/kanbo.css")).toBeGreaterThan(-1);
    expect(main.indexOf("styles/touch.css")).toBeGreaterThan(main.indexOf("styles/kanbo.css"));
  });
  it("sees a board column's + and ⋯ without pointing at it", () => {
    const css = sheet("components/tasks/taskViews.css"), at = css.indexOf("position: static; translate: none"), hidden = css.lastIndexOf(".ktv-col-tools {");
    expect(inside(css, "(hover: none), (pointer: coarse)")).toMatch(/\.ktv-col-head \.ktv-col-tools\s*\{[^}]*position:\s*static;[^}]*opacity:\s*1/);
    // (after the rule that hides them, or stronger than it: it once came before, and nothing showed)
    expect(at).toBeGreaterThan(-1); expect(hidden).toBeGreaterThan(-1);
  });
});
