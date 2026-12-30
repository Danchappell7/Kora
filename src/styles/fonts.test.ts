import { expect, it } from "vitest";
import mainSrc from "../main.tsx?raw";

const nodeFs = "node:fs";
const { readdirSync, readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readdirSync: (p: string, o: { recursive: true }) => string[]; readFileSync: (p: string, enc: string) => string };
const root = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();

it("no page waits, blank, for the typeface: no stylesheet brings in another, and it's asked for beside it", async () => {
  const sheets = readdirSync(`${root}/src`, { recursive: true }).filter((f) => f.endsWith(".css"));
  expect(sheets).toContain("styles/kanbo.css"); expect(sheets.filter((f) => /@import/.test(readFileSync(`${root}/src/${f}`, "utf8")))).toEqual([]);
  expect(readFileSync(`${root}/index.html`, "utf8")).not.toMatch(/rel="stylesheet"/);
  expect(mainSrc).toContain('import "./styles/fonts";'); await import("./fonts");
  const { origin, search } = new URL(document.head.querySelector<HTMLLinkElement>('link[rel="stylesheet"]')!.href); expect(new URLSearchParams(search).getAll("family")).toEqual(["Inter:opsz,wght@14..32,400..700"]);
  // (the site's own rules let it in)
  expect(/style-src ([^;]*);/.exec(readFileSync(`${root}/vercel.json`, "utf8"))![1].split(" ")).toContain(origin);
});
