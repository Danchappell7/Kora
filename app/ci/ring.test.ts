// The end of a focus block, as the two phones' own code has it (RingPlugin.swift; Ring.java and RingPlugin.java). It can't be run here: this reads that
// both have what the page asks for (src/lib/ring.ts), and the rules that would break without anybody seeing it. The test phones do the rest (touch-*).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(`app/${p}`, "utf8"), IOS = "ios/App/", AND = "android/app/src/main/", JAVA = `${AND}java/uk/co/kanbo/app/`;
/** without what's only said about it */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm, "");
const swift = code(`${IOS}App/RingPlugin.swift`), java = code(`${JAVA}Ring.java`), plugin = code(`${JAVA}RingPlugin.java`);

describe("the focus timer's own notice, in the phones' code", () => {
  it("both answer to the page's name for it, and both are switched on", () => {
    expect(swift).toContain('jsName = "Ring"'); expect(plugin).toContain('@CapacitorPlugin(name = "Ring")');
    for (const m of ["set", "clear"]) { expect(swift).toContain(`CAPPluginMethod(#selector(${m}(_:)))`); expect(plugin).toMatch(new RegExp(`@PluginMethod\\s+public void ${m}\\(PluginCall call\\)`)); }
    expect(code(`${IOS}App/CapacitorView.swift`)).toContain("registerPluginInstance(RingPlugin())"); expect(code(`${JAVA}MainActivity.java`)).toMatch(/registerPlugin\(RingPlugin\.class\);[\s\S]*super\.onCreate/);
    expect(read(`${IOS}App.xcodeproj/project.pbxproj`).match(/RingPlugin\.swift in Sources \*\//g)).toHaveLength(2);
  });
  it("neither asks whether it may", () => {
    expect(swift).not.toMatch(/requestAuthorization|\.ask\b/); expect(java + plugin).not.toMatch(/requestPermission/);
  });
  it("Android: no way that needs the permission for exact alarms. (Kanbo has one that people can give, for a meeting: meeting.test.ts. This has its countdown to go by)", () => {
    expect(java).not.toMatch(/setExact|setAlarmClock/);
    expect(code(`${AND}AndroidManifest.xml`)).toMatch(/<receiver android:name="\.Ring" android:exported="false" \/>/);
  });
  it("Android: the countdown makes no sound, goes at its time, and isn't swept away with what was about the Inbox", () => {
    expect(java).toMatch(/Builder\(RUNNING, NotificationManagerCompat\.IMPORTANCE_LOW\)/);
    for (const how of ["setUsesChronometer(true)", "setChronometerCountDown(true)", "setTimeoutAfter(", "setOnlyAlertOnce(true)"]) expect(java).toContain(how);
    expect(code(`${JAVA}Notices.java`)).toContain("!kind.startsWith(Ring.KIND)"); for (const [, kind] of java.matchAll(/(?:OVER|RUNNING) = "([^"]+)"/g)) expect(kind.startsWith("focus")).toBe(true);
  });
  it("a press on it opens the focus page, and names stay off a locked phone", () => {
    expect(swift).toContain('"url": "/?focus=1"'); expect(java).toContain("https://www.kanbo.co.uk/?focus=1");
    expect(java.match(/setVisibility\(NotificationCompat\.VISIBILITY_PRIVATE\)/g)).toHaveLength(2); expect(java.match(/setPublicVersion\(/g)).toHaveLength(2);
    expect(code(`${IOS}App/Notices.swift`)).toMatch(/kind\(Ring\.group, \[\], hidden: "[^"]+"\)/);
  });
  it("in front the page says it, except in the CRM, which has no timer", () => {
    expect(code(`${IOS}App/Notices.swift`)).toContain("if let how = Ring.shown(notice, over: page?()) { return show(how) }"); expect(java).toContain("if (!RingPlugin.inFront())");
    for (const s of [swift, plugin]) expect(s).toMatch(/"\/crm"[\s\S]*"\/crm\/"/);
  });
});
