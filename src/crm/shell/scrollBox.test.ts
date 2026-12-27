import { expect, it } from "vitest";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const css = readFileSync(`${cwd()}/src/crm/shell/shell.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

it("keeps what's placed in the sidebar's scrolling part inside it, so a long list of lists never makes the page taller than the window", () => {
  const rules = [...css.matchAll(/(?:^|\})\s*\.kcs-scroll\s*\{([^}]*)\}/g)].map((m) => m[1]);
  expect(rules).toHaveLength(1);
  expect(rules[0]).toMatch(/overflow-y:\s*auto/);
  expect(rules[0]).toMatch(/position:\s*relative/);
});
