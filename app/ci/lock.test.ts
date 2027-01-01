// A focus block on the Lock Screen: the iPhone's Live Activity (FocusBlock.swift, FocusCard.swift, FocusView.swift) and Android's Live Update (Ring.java).
// Neither can be run here: this reads the rules that would break without anybody seeing it, and runs the plain steps of one of them as JavaScript. The
// test phones do the rest (touch-*). What the page tells them is tried in src/hooks/useFocusRing.test.tsx.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(`app/${p}`, "utf8"), IOS = "ios/App/", AND = "android/app/src/main/";
/** without what's only said about it */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm, "");
const block = code(`${IOS}Shared/FocusBlock.swift`), card = code(`${IOS}App/FocusCard.swift`), view = code(`${IOS}Widgets/FocusView.swift`), ring = code(`${IOS}App/RingPlugin.swift`), notices = code(`${IOS}App/Notices.swift`), java = code(`${AND}java/uk/co/kanbo/app/Ring.java`);
/** From `head` to the brace that closes it. */
function inside(from: string, head: string): string {
  const at = from.indexOf(head), open = from.indexOf("{", at); if (at < 0) throw new Error(`where is: ${head}`);
  for (let i = open, deep = 0; i < from.length; i++) { if (from[i] === "{") deep++; if (from[i] === "}" && --deep === 0) return from.slice(open + 1, i); }
  throw new Error(`no end: ${head}`);
}

describe("a focus block on an iPhone's Lock Screen", () => {
  it("is allowed for, and in the programs that need it", () => {
    const info = read(`${IOS}App/Info.plist`), project = read(`${IOS}App.xcodeproj/project.pbxproj`);
    expect(info).toMatch(/<key>NSSupportsLiveActivities<\/key>\s*<true\/>/); expect(info).toMatch(/<key>UIBackgroundModes<\/key>\s*<array>\s*<string>fetch<\/string>\s*<\/array>/);
    expect(/<key>BGTaskSchedulerPermittedIdentifiers<\/key>\s*<array>\s*<string>(.*?)<\/string>\s*<\/array>/.exec(info)![1]).toBe(/static let wake = "(.*?)"/.exec(card)![1]);
    const sources = (target: string) => { const id = new RegExp(`/\\* ${target} \\*/ = \\{\\s*isa = PBXNativeTarget;[\\s\\S]*?(\\w+) /\\* Sources \\*/`).exec(project)![1]; return new RegExp(`${id} /\\* Sources \\*/ = \\{[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`).exec(project)![1]; };
    for (const [target, files] of Object.entries({ App: ["FocusBlock", "FocusCard"], Widgets: ["FocusBlock", "FocusView"] })) for (const f of files) expect([target, f, sources(target).split(`/* ${f}.swift in Sources */`).length]).toEqual([target, f, 2]);
    expect(sources("Share")).not.toMatch(/Focus/); expect(inside(code(`${IOS}Widgets/Widgets.swift`), "struct KanboWidgets")).toContain("FocusLive()");
  });
  it("comes only with the page's word and the phone's yes, and not where somebody has switched Live Activities off or swiped it away", () => {
    expect(ring).toContain('FocusCard.show(now == "on" ? FocusCard.read(call.getObject("card")) : nil)'); expect(inside(ring, "func clear(")).toContain('FocusCard.show(FocusCard.read(call.getObject("card")))');
    expect(card.match(/Activity\.request\(/g)).toHaveLength(1); expect(card).toMatch(/guard now\.left == nil, kept\.double\(forKey: upKey\) != gone, ActivityAuthorizationInfo\(\)\.areActivitiesEnabled,\s*\(try\? Activity\.request\(/);
    expect(card).not.toMatch(/pushType|alertConfiguration|AlertConfiguration/);
  });
  it("goes: at once when it's taken away, when they sign out, and whenever Kanbo runs after its end", () => {
    const ends = card.match(/\.end\(.*?\)/g)!; expect(ends).toEqual([".end(nil, dismissalPolicy: .immediate)"]);
    expect(inside(notices, "func leave(")).toContain("FocusCard.show(nil)"); expect(inside(notices, "if status == 401")).toContain("signedOut()"); expect(inside(notices, "func signedOut(")).toContain("FocusCard.show(nil)");
    for (const [what, where] of [["it starts", inside(card, "static func start(")], ["the phone wakes it", inside(card, "BGTaskScheduler.shared.register")], ["it's in front", inside(code(`${IOS}App/SceneDelegate.swift`), "func sceneDidBecomeActive")], ["a notice is pressed or cleared", inside(notices, "didReceive press")], ["the end comes while it's open", inside(ring, "static func shown(")]]) expect([what, /\btidy\(\)/.test(where)]).toEqual([what, true]);
    expect(code(`${IOS}App/AppDelegate.swift`)).toContain("FocusCard.start()"); expect(notices).toContain("options: name == Ring.group ? .customDismissAction : []"); expect(notices).toMatch(/UNNotificationDismissActionIdentifier \{\s*Task \{ @MainActor in await tidied\.value; ended\(\) \}/);
  });
  it("when Kanbo can't run, the phone itself puts away what was there at its end: the time, and the name", () => {
    expect(card).toContain("ActivityContent(state: now, staleDate: now.gone)"); expect(card.match(/ActivityContent\(/g)).toHaveLength(1);
    expect(view.match(/card\.state/g)).toHaveLength(4); expect(view.match(/card\.isStale \? card\.state\.at\(\.distantFuture\) : card\.state/g)).toHaveLength(2);
    // (what stands there then is true at any hour, and isn't what the notice says)
    const over = /static let over = "(.*?)"/.exec(view)![1]; expect(over).toBe("No focus block is running"); expect(ring + read(`../src/lib/ring.ts`)).not.toContain(over);
  });
  it("by the clock: the focus time, then the break, then nothing. A paused one stays paused, and after half an hour without its name", () => {
    const js = inside(block, "func at(_ now: Date)").replace(/if now < until \{ return self \}/, "if (now < until) return self;").replace(/if left != nil \{ return FocusNow\((.*)\) \}/, "if (left != null) return { $1 };").replace(/guard let then, now < then else \{ return nil \}/, "if (!then || !(now < then)) return null;")
      .replace(/return FocusNow\((.*)\)/, "return { $1 };").replace("then.timeIntervalSince(until)", "then - until");
    const at = (it: any, now: number) => new Function("self", "title", "until", "then", "now", "left", "length", "onBreak", js)(it, it.title, it.until, it.then, now, it.left, it.length, it.onBreak), work = { title: "Call the printer", onBreak: false, length: 25, until: 100, then: 105 };
    expect(at(work, 99)).toBe(work); const rest = at(work, 100); expect(rest).toEqual({ title: "Call the printer", onBreak: true, length: 5, until: 105 }); expect(at(rest, 104)).toBe(rest); expect(at(work, 105)).toBeNull(); expect(at(rest, 105)).toBeNull(); expect(at({ ...work, then: undefined }, 100)).toBeNull();
    const held = { ...work, then: undefined, left: 12 }; expect(at(held, 99)).toBe(held); for (const late of [100, 1e9]) expect(at(held, late)).toEqual({ title: "", onBreak: false, length: 25, until: 100, left: 12 });
    // (the phone isn't asked to wake Kanbo for what has been: it would be again and again, for as long as the pause lasts)
    expect(inside(card, "static func ask(at:")).toMatch(/^\s*guard at > Date\(\) else \{ return \}/); expect(card.match(/BGTaskScheduler\.shared\.submit/g)).toHaveLength(1);
    expect(block).toContain("var gone: Date { then ?? until }"); expect(card).toContain("pause: TimeInterval = 30 * 60"); expect(card).toContain('left == nil ? time("until") : now.addingTimeInterval(pause)');
  });
  it("a press opens the focus page, and there's no button that the page wouldn't know of", () => {
    expect(view).toContain('Look.page("/?focus=1")'); expect(view.match(/\.widgetURL\(FocusLook\.page\)/g)).toHaveLength(2); expect(view).not.toMatch(/Button\(|Toggle\(|Intent\b/);
  });
  it("a long name is cut at its end, hides nothing, and is never too much for the phone", () => {
    expect(view).toMatch(/Text\(now\.title\).*\.lineLimit\(2\)\.truncationMode\(\.tail\)\.privacySensitive\(\)/); expect(view.match(/now\.title\b/g)).toHaveLength(2);
    expect(card).toContain("title: short(said["); expect(inside(card, "static func short(")).toMatch(/prefix\(160\)[\s\S]*utf8\.count > 1000/);
  });
  it("is told the names the page uses", () => {
    const page = /export interface Card \{(.*?)\}/.exec(read("../src/lib/ring.ts"))![1], names = [...page.matchAll(/(\w+)\??:/g)].map((m) => m[1]).sort();
    expect([...new Set([...inside(card, "static func read(").matchAll(/(?:said\[|time\()"(\w+)"/g)].map((m) => m[1]))].sort()).toEqual(names);
  });
});

describe("Android's countdown as a Live Update", () => {
  it("is asked for from Android 16, and keeps to what Google wants of one", () => {
    expect(read(`${AND}AndroidManifest.xml`)).toContain('<uses-permission android:name="android.permission.POST_PROMOTED_NOTIFICATIONS" />');
    const made = inside(java, "NotificationCompat.Builder countdown("); expect(made).toContain("if (Build.VERSION.SDK_INT >= 36) notice.setRequestPromotedOngoing(true);");
    // (the call is in this library since 1.17, and our own code only sees the version that's named in the app's own list)
    expect(read("android/app/build.gradle")).toContain('implementation "androidx.core:core:$androidxCoreVersion"');
    const [, big, small] = /androidxCoreVersion = '(\d+)\.(\d+)/.exec(read("android/variables.gradle"))!; expect(+big > 1 || +small >= 17).toBe(true);
    for (const must of [".setOngoing(true)", ".setContentTitle(", ".setUsesChronometer(true)", ".setShowWhen(true)", ".setWhen(at)"]) expect(made).toContain(must);
    expect(java).not.toMatch(/setColorized|RemoteViews|setCustom\w*ContentView|setGroupSummary|IMPORTANCE_MIN/);
    // (a bar stands still while Kanbo sleeps; and the end is a notice like any other)
    expect(java).not.toContain("ProgressStyle()"); expect(java.match(/setRequestPromotedOngoing/g)).toHaveLength(1);
  });
  it("one that was swiped away isn't put back", () => expect(java).toMatch(/getLong\("away", 0\) == at\) return;\s*String words/));
});
