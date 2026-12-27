/* Windows high contrast takes shadows and tints away, and tables and boards draw where you are with them. Only a real browser shows it, so this guards the rules. */
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
/** a style sheet, split into what's for forced colours and the rest */
function sheet(path: string): { forced: string; rest: string } {
  let rest = readFileSync(`${cwd()}/${path}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""), forced = "";
  for (let at; (at = rest.search(/@media \(forced-colors: active\) \{/)) >= 0;) {
    let i = rest.indexOf("{", at) + 1;
    const from = i;
    for (let depth = 1; i < rest.length && depth; i++) depth += rest[i] === "{" ? 1 : rest[i] === "}" ? -1 : 0;
    forced += rest.slice(from, i - 1); rest = rest.slice(0, at) + rest.slice(i);
  }
  return { forced, rest };
}
const table = sheet("src/crm/views/table/table.css"), kit = sheet("src/crm/kit/kit.css");
const charts = sheet("src/crm/views/reports/charts.css"), reports = sheet("src/crm/views/reports/reports.css");

describe("forced colours (Windows high contrast)", () => {
  it.each([
    ["the cell you're on", table, /\.kct-cell\[data-active\][^{]*\{[^}]*outline:\s*3px solid Highlight/],
    ["the cells selected with it", table, /\.kct-cell\[data-sel\]\s*\{[^}]*outline:\s*1px solid Highlight/],
    ["the lines between rows", table, /\.kct-row,[^{]*\{[^}]*border-bottom:\s*1px solid/],
    ["a group's heading", table, /\.kct-group\s*\{[^}]*border-bottom-width:\s*2px/],
    ["a ticked row", table, /\.kct-row\[data-ticked\]::after\s*\{[^}]*border:\s*1px solid Highlight/],
    ["a filled tick", table, /\.kct-tick\[data-on\] \.kct-box\s*\{[^}]*background:\s*Highlight/],
    ["the edges of columns and cards", table, /\.kct-col, \.kct-card\s*\{[^}]*outline:\s*1px solid/],
    ["the card you're on", table, /\.kct-card:focus-visible\s*\{[^}]*outline:\s*4px solid Highlight/],
    ["the line you're on in a menu or a list", kit, /\.kck-mi\[data-active\], \.kck-line\[data-active\], \.kck-opt\[data-active\]\s*\{[^}]*outline:\s*2px solid Highlight/],
    ["the words in a chart", charts, /\.kcg-plot text\s*\{[^}]*fill:\s*CanvasText/],
    ["the numbers in a chart", charts, /text\.kcg-num\s*\{[^}]*stroke:\s*Canvas;/],
    ["a chart's target line", charts, /\.kcg-plot line\[stroke-dasharray\]\s*\{[^}]*stroke:\s*CanvasText/],
    ["the colours beside a chart's names", charts, /\.kcg-legend i,[^{]*\{[^}]*forced-color-adjust:\s*none/],
    ["how far a target has got", charts, /\.kcg-goal-track i\s*\{[^}]*background:\s*Highlight/],
    ["the edge of a report", reports, /\.kcg-card,[^{]*\{[^}]*outline:\s*1px solid/],
  ])("%s can be seen", (_what, css, rule) => { expect(css.forced).toMatch(rule); });

  it("has a rule for everything in a table or on a board that only a shadow tells you", () => {
    const states = [...table.rest.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, , body]) => /box-shadow:(?!\s*(none|inherit))/.test(body) && !/outline:\s*\d/.test(body))
      .flatMap(([, selectors]) => selectors.split(",").map((s) => s.trim())).filter((s) => /\[data-|:focus/.test(s));
    expect(states.length).toBeGreaterThan(5);
    // (a range's edges are drawn on cells that are selected, and those have an outline)
    expect(states.filter((s) => !table.forced.includes(s) && s !== ".kct-cell[data-edges]:not([data-active])")).toEqual([]);
  });

  it("changes nothing without it", () => {
    for (const { rest } of [table, kit, charts, reports]) expect(rest).not.toMatch(/\b(Highlight|HighlightText|CanvasText|ButtonText|forced-color-adjust)\b/);
  });
});
