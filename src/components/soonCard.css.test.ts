/* Where the card before a meeting goes is decided by what else is on the page (soonCard.css), by its class: each of those has to be somebody's still. */
import { expect, it } from "vitest";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const read = (f: string) => readFileSync(`${cwd()}/src/components/${f}`, "utf8"), css = read("soonCard.css").replace(/\/\*[\s\S]*?\*\//g, "");
const THEIRS: Record<string, string> = { "ktv-bar": "tasks/taskViews.css", kcal: "cal/cal.css", "kcal-detail": "cal/cal.css", kmnav: "MobileNav.tsx", ktoast: "../styles/kanbo.css", "kmail-fab": "mail/mail.css", "kdesk-bar": "cal/booking/booking.css", "ksheet-layer": "../styles/kanbo.css", "kset-layer": "SettingsModal.tsx" };

it("everything it gives way to is there, under that name", () => {
  const names = [...new Set([...css.matchAll(/\.(k[\w-]+)/g)].map((m) => m[1]))].filter((n) => !n.startsWith("ksoon") && n !== "kbtn").sort();
  expect(names).toEqual(Object.keys(THEIRS).sort());
  for (const n of names) expect(read(THEIRS[n]), n).toMatch(new RegExp(`\\.${n}[\\s{.:\\[]`));
});
it("above a window in the middle, whose × is just where it would be; under a menu", () => {
  expect(css).toMatch(/body:has\(\.ksheet-layer\[data-side="center"\]\) \.ksoon \{ top: calc\(16px/); expect(css.indexOf("body:has(.kset-layer)")).toBeGreaterThan(css.indexOf("body:has(.kcal)"));
  const menus = Number(/zIndex = (\d+)/.exec(read("primitives/Popover.tsx"))?.[1]), under = Number(/body:has\(\[data-kpop\]\) \.ksoon \{ z-index: (\d+)/.exec(css)?.[1]); expect(under).toBeGreaterThan(1000); expect(under).toBeLessThan(menus);
});
it("under the Calendar's bar and a task list's; over the bar at the bottom of a phone", () => {
  const top = (on: string) => Number(new RegExp(`body:has\\(\\.${on}\\) \\.ksoon \\{ top: calc\\((\\d+)px`).exec(css)?.[1]);
  expect(top("kcal")).toBeGreaterThanOrEqual(144); expect(top("ktv-bar")).toBeGreaterThanOrEqual(104);
  expect(css).toMatch(/max-width: 799px\) \{\s*body:has\(\.kmnav\) \.ksoon \{ top: auto; bottom: calc\(72px/);
});
