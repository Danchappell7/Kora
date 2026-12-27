/* The list's date column. "Mon 4 Jan 2027" and "Tue 29 Dec 15:00" are wider than the 84px the others line up in: with a fixed
   width they ran under the priority beside them, so the column is at least that wide and grows with what's in it. */
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;

describe("the list's date column", () => {
  it("is as wide as the date in it needs, and never fixed", () => {
    const css = readFileSync(`${cwd()}/src/components/tasks/taskViews.css`, "utf8");
    const rules = [...css.matchAll(/([^{}]*\.ktv-due)\s*\{([^}]*)\}/g)].map((m) => [m[1].trim().split("\n").pop()!.trim(), m[2]]);
    expect(rules.find(([s]) => s === ".ktv-due")?.[1]).toMatch(/min-width: 84px/);
    for (const [s, body] of rules) expect(body, s).not.toMatch(/(^|[;\s])width:\s*\d/);
  });
});
