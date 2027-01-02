/* A long press on Kanbo's icon (app/): both phones offer the same things, and each is a page Kanbo has. "Scan a card" comes and goes (scanOffer.ts): only a team's open CRM has it. */
import { describe, expect, it } from "vitest";
import { isCrmPath } from "../entryChunks";
import { routeOf } from "./nav";
import { SITE } from "./native";

const files = import.meta.glob(["../../app/ios/App/App/*.{plist,swift}", "../../app/android/app/src/main/{java,res}/**/*.{java,xml}"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const file = (path: string) => files[`../../app/${path}`] ?? "";
const iphone = [...file("ios/App/App/Info.plist").matchAll(/<key>UIApplicationShortcutItemTitle<\/key>\s*<string>([^<]+)<\/string>\s*<key>UIApplicationShortcutItemType<\/key>\s*<string>([^<]+)<\/string>/g)].map((m) => [m[1], m[2]]);
// (the one that comes and goes, on the iPhone: put among the others by the page's word)
const comes = [...file("ios/App/App/KanboPlugin.swift").matchAll(/UIApplicationShortcutItem\(type: "([^"]+)", localizedTitle: "([^"]+)"/g)].map((m) => [m[2], m[1]]);
const words = Object.fromEntries([...file("android/app/src/main/res/values/strings.xml").matchAll(/<string name="(\w+)">([^<]+)<\/string>/g)].map((m) => [m[1], m[2]]));
const java = file("android/app/src/main/java/uk/co/kanbo/app/MainActivity.java");
const android = [...java.matchAll(/page\(kanbo, (\d), "(\w+)", "([^"]+)", R\.string\.(\w+), R\.string\.(\w+), R\.mipmap\.(\w+)\)/g)].map((m) => ({ place: +m[1], path: m[3], label: words[m[4]], longer: words[m[5]], icon: m[6] }));

describe("a long press on the icon", () => {
  it("offers the same on both phones, in the same order; the iPhone puts the one that comes and goes after the three that stay", () => {
    expect(iphone).toEqual([["New task", "/?new=1"], ["Inbox", "/inbox"], ["Search", "/search"]]); expect(comes).toEqual([["Scan a card", "/crm?scan=1"]]);
    expect(android.map((a) => [a.label, a.path])).toEqual([iphone[0], comes[0], iphone[1], iphone[2]]);
    expect(android.map((a) => a.place)).toEqual([0, 1, 2, 3]);
  });
  it("goes to the website's address, never the app's own: that one belongs to signing in", () => {
    expect(file("ios/App/App/SceneDelegate.swift")).toContain(`"${SITE}" + asked.type`);
    expect(java).toContain(`Uri.parse("${SITE}" + path)`);
    expect(isCrmPath(comes[0][1].split("?")[0])).toBe(true); expect(iphone.map(([, to]) => routeOf(new URL(to, SITE).pathname)?.view)).toEqual(["plan", "inbox", "search"]);
  });
  it("Android's words fit (about 10 letters, 25 where there's room), and each has a sign", () => {
    expect(android).toHaveLength(4);
    for (const a of android) {
      expect(a.label.length).toBeLessThanOrEqual(11); expect(a.longer.length).toBeLessThanOrEqual(25);
      expect(file(`android/app/src/main/res/mipmap-anydpi-v26/${a.icon}.xml`)).toContain(`@drawable/${a.icon}`);
      expect(file(`android/app/src/main/res/drawable/${a.icon}.xml`)).toContain("@color/colorPrimary");
    }
  });
});
