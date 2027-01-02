// What an upload to the App Store and Google Play needs: one version, Apple's privacy files, and the checker that looks at the finished builds
// (check-release.mjs, run by .github/workflows/app-check.yml). Reads the phone projects as they are; builds nothing.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { androidTrouble, iosTrouble, numbers, pagesOf, PLUGINS, privacyTrouble, REASONS, renamed } from "./check-release.mjs";

const read = (p: string) => readFileSync(`app/${p}`, "utf8"), IOS = "ios/App/", project = read(`${IOS}App.xcodeproj/project.pbxproj`);
/** A plist as plutil would give it. */
function plist(text: string): any {
  const of = (e: Element): any => {
    const inside = [...e.children];
    if (e.tagName === "dict") return Object.fromEntries(inside.filter((c) => c.tagName === "key").map((k) => [k.textContent!, of(k.nextElementSibling!)]));
    return e.tagName === "array" ? inside.map(of) : e.tagName === "string" ? e.textContent : e.tagName === "integer" ? Number(e.textContent) : e.tagName === "true" ? true : e.tagName === "false" ? false : expect.fail(e.tagName);
  };
  return of(new DOMParser().parseFromString(text, "text/xml").documentElement.firstElementChild!);
}
/** What one of the three programs is made from, by Xcode's own list. */
function partsOf(target: string, phase: "Sources" | "Resources"): string[] {
  const list = new RegExp(`/\\* ${target} \\*/ = \\{\\s*isa = PBXNativeTarget;[\\s\\S]*?buildPhases = \\(([\\s\\S]*?)\\);`).exec(project)![1], id = new RegExp(`(\\w+) /\\* ${phase} \\*/`).exec(list)?.[1];
  return id ? [...new RegExp(`${id} /\\* ${phase} \\*/ = \\{[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`).exec(project)![1].matchAll(/(\w+) \/\* (.+?) in /g)].map((m) => `${m[1]} ${m[2]}`) : [];
}
const PROGRAMS = ["App", "Widgets", "Share"], privacy = (p: string) => plist(read(`${IOS}${p}/PrivacyInfo.xcprivacy`));

describe("the version", () => {
  it("stands in one place, for all three iPhone programs and for Android", () => {
    const all = numbers(read("version.xcconfig"), undefined);
    expect(all.version).toMatch(/^\d+\.\d+(\.\d+)?$/); expect(all.build).toMatch(/^[1-9]\d*$/);
    expect(numbers(read("version.xcconfig"), "31").build).toBe("31");
    expect(project).not.toMatch(/(MARKETING_VERSION|CURRENT_PROJECT_VERSION) =/);
    const ref = /(\w+) \/\* version\.xcconfig \*\/ = \{isa = PBXFileReference;[^}]*path = \.\.\/\.\.\/version\.xcconfig; sourceTree = SOURCE_ROOT;/.exec(project)![1];
    const both = /buildConfigurationList = (\w+) \/\* Build configuration list for PBXProject/.exec(project)![1], configs = [...new RegExp(`${both} .*? = \\{[\\s\\S]*?buildConfigurations = \\(([\\s\\S]*?)\\);`).exec(project)![1].matchAll(/(\w+) \/\*/g)].map((m) => m[1]);
    expect(configs).toHaveLength(2);
    for (const c of configs) expect(project).toMatch(new RegExp(`${c} /\\* \\w+ \\*/ = \\{\\s*isa = XCBuildConfiguration;\\s*baseConfigurationReference = ${ref} `));
    const gradle = read("android/app/build.gradle");
    for (const n of ["CURRENT_PROJECT_VERSION", "MARKETING_VERSION"]) expect(gradle).toContain(`numbers.getProperty('${n}')`);
    expect(gradle).not.toMatch(/version(Code|Name)\s*=?\s*["'\d]/);
  });
});

describe("Apple's privacy files", () => {
  it("each program has one, copied into it, in words Apple takes", () => {
    const ids = PROGRAMS.map((p) => {
      expect([p, privacyTrouble(privacy(p))]).toEqual([p, []]);
      const mine = partsOf(p, "Resources").filter((f) => f.endsWith(" PrivacyInfo.xcprivacy")); expect([p, mine.length]).toEqual([p, 1]);
      return new RegExp(`${mine[0].split(" ")[0]} /\\*.*?fileRef = (\\w+)`).exec(project)![1];
    });
    expect(new Set(ids).size).toBe(3);
    ids.forEach((id, i) => expect(new RegExp(`/\\* ${PROGRAMS[i]} \\*/ = \\{\\s*isa = PBXGroup;\\s*children = \\(([\\s\\S]*?)\\);`).exec(project)![1]).toContain(id));
  });
  // (fails when new Swift asks the phone for one of these, and says which: then the reason belongs in that program's PrivacyInfo.xcprivacy)
  it("say a reason for everything the code asks the phone for that needs one, its plug-ins' too, and for nothing else", () => {
    // (they're Swift source, built into the app: what they ask for, the app does)
    const theirs = Object.entries(PLUGINS).filter(([c]) => `@capacitor/${c.replace("Plugin", "").toLowerCase()}` in JSON.parse(read("package.json")).dependencies).flatMap(([, kinds]) => kinds);
    for (const p of PROGRAMS) {
      const code = partsOf(p, "Sources").map((f) => { const n = f.split(" ")[1]; for (const d of [p, "Shared"]) try { return read(`${IOS}${d}/${n}`); } catch { /* the other folder */ } throw new Error(`where is ${n}?`); }).join("\n").replace(/\/\/.*$/gm, "");
      const asked = Object.entries(REASONS).filter(([k, r]) => r.swift.test(code) || (p === "App" && theirs.includes(k))).map(([k]) => k), said = (privacy(p).NSPrivacyAccessedAPITypes ?? []).map((a: any) => a.NSPrivacyAccessedAPIType.replace("NSPrivacyAccessedAPICategory", ""));
      expect([p, said.sort()]).toEqual([p, asked.sort()]);
    }
  });
  it("say what Kanbo collects, as the store's form does: nothing to follow people with", () => {
    const all = privacy("App").NSPrivacyCollectedDataTypes;
    expect(all.map((d: any) => d.NSPrivacyCollectedDataType.replace("NSPrivacyCollectedDataType", ""))).toEqual(["Name", "EmailAddress", "OtherDataTypes", "Contacts", "EmailsOrTextMessages", "PhotosorVideos", "OtherUserContent", "UserID", "DeviceID", "ProductInteraction", "CrashData", "PerformanceData"]);
    // the sharing window takes pictures (its Info.plist says so): then it says that as well
    const takes = plist(read(`${IOS}Share/Info.plist`)).NSExtension.NSExtensionAttributes.NSExtensionActivationRule.NSExtensionActivationSupportsImageWithMaxCount > 0;
    expect(privacy("Share").NSPrivacyCollectedDataTypes.some((d: any) => /PhotosorVideos$/.test(d.NSPrivacyCollectedDataType))).toBe(takes);
    for (const p of PROGRAMS) { expect(privacy(p).NSPrivacyTracking).toBe(false); for (const d of privacy(p).NSPrivacyCollectedDataTypes) expect([d.NSPrivacyCollectedDataTypeTracking, d.NSPrivacyCollectedDataTypeLinked]).toEqual([false, true]); }
  });
  it("Capacitor's own two have empty lists, and that's nothing to stop at; a wrong reason in a library's is", () => {
    const capacitors = { NSPrivacyAccessedAPITypes: [], NSPrivacyCollectedDataTypes: [], NSPrivacyTrackingDomains: [], NSPrivacyTracking: false };
    expect(privacyTrouble(capacitors, true)).toEqual([]); expect(privacyTrouble(capacitors).length).toBeGreaterThan(0);
    for (const bad of [{ ...capacitors, NSPrivacyTracking: true }, { ...capacitors, NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults", NSPrivacyAccessedAPITypeReasons: [] }] }]) expect(privacyTrouble(bad, true)).toHaveLength(1);
  });
  it("what Apple refuses is found", () => {
    const api = (kind: string, ...codes: string[]) => ({ NSPrivacyAccessedAPITypes: [{ NSPrivacyAccessedAPIType: `NSPrivacyAccessedAPICategory${kind}`, NSPrivacyAccessedAPITypeReasons: codes }] });
    expect(privacyTrouble({ NSPrivacyTracking: false, ...api("FileTimestamp", "C617.1") })).toEqual([]);
    for (const bad of [{ NSPrivacyAccessedAPITypes: [] }, { NSPrivacyTracking: "no" }, { NSPrivacyTracking: true }, { NSPrivacyTracking: false, NSPrivacyTrackingDomains: ["ads.example"] }, { Something: true },
      api("UserDefaults"), api("UserDefaults", "C617.1"), api("Clipboard", "CA92.1"), { NSPrivacyCollectedDataTypes: [{ NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypePhotos" }] }]) expect([bad, privacyTrouble(bad).length > 0]).toEqual([bad, true]);
  });
});

describe("the finished iPhone app", () => {
  const want = { version: "1.0", build: "31" };
  const info = (id: string) => ({ CFBundleIdentifier: id, CFBundleShortVersionString: "1.0", CFBundleVersion: "31", DTPlatformName: "iphoneos", CFBundleSupportedPlatforms: ["iPhoneOS"], DTXcode: "2720", MinimumOSVersion: "18.0", UIDeviceFamily: [1, 2] });
  const icon = { CFBundlePrimaryIcon: { CFBundleIconName: "AppIcon" } };
  const good = (): any => ({
    app: [{ at: "", files: [], privacy: privacy("App"), info: { ...plist(read(`${IOS}App/Info.plist`)), ...info("uk.co.kanbo.app"), CFBundleExecutable: "App", CFBundleIcons: icon, "CFBundleIcons~ipad": icon } },
      { at: "PlugIns/Share.appex", files: [], privacy: privacy("Share"), info: info("uk.co.kanbo.app.share") }, { at: "PlugIns/Widgets.appex", files: [], privacy: privacy("Widgets"), info: info("uk.co.kanbo.app.widgets") }],
    code: [{ at: "App", arch: "arm64\n", platform: "IOS" }], others: [], pretend: [], plugins: ["FilesystemPlugin", "SharePlugin"], server: true,
  });
  it("as it should be, nothing is wrong", () => expect(iosTrouble(good(), want)).toEqual([]));
  it.each<[string, (a: any) => void, RegExp]>([
    ["a simulator's part", (a) => { a.code[0].platform = "IOSSIMULATOR"; }, /simulator/], ["two kinds of processor", (a) => { a.code[0].arch = "x86_64 arm64"; }, /x86_64/],
    ["another version in the widgets", (a) => { a.app[2].info.CFBundleVersion = "30"; }, /Widgets.*\(30\), not 1\.0 \(31\)/], ["no privacy file", (a) => { a.app[1].privacy = null; }, /Share.*PrivacyInfo/],
    ["no answer about encryption", (a) => { delete a.app[0].info.ITSAppUsesNonExemptEncryption; }, /encryption/], ["no icon", (a) => { a.icons = false; }, /icon/], ["a program missing", (a) => { a.app.pop(); }, /programs/],
    ["a value never filled in", (a) => { a.app[0].info.CFBundleName = "$(NAME)"; }, /never filled in/], ["pages made for the tests", (a) => { a.pretend = ["public/a.js"]; }, /test machine/], ["talking without https", (a) => { a.app[0].info.NSAppTransportSecurity = {}; }, /https/],
    ["no reason for what a plug-in asks", (a) => { a.app[0].privacy.NSPrivacyAccessedAPITypes.pop(); }, /FilesystemPlugin asks for FileTimestamp/], ["the demo", (a) => { a.server = false; }, /nobody can sign in/],
    ["an iPad that only stands upright", (a) => { a.app[0].info["UISupportedInterfaceOrientations~ipad"] = ["UIInterfaceOrientationPortrait"]; }, /four ways/], ["an iPhone that turns", (a) => { a.app[0].info.UISupportedInterfaceOrientations.push("UIInterfaceOrientationLandscapeLeft"); }, /upright/],
    ["an app for the iPhone only", (a) => { a.app[0].info.UIDeviceFamily = [1]; }, /the app: .*iPad/], ["widgets an iPad hasn't got", (a) => { a.app[2].info.UIDeviceFamily = [1]; }, /Widgets.*iPad/], ["one that wants the whole screen", (a) => { a.app[0].info.UIRequiresFullScreen = false; }, /whole screen/], ["no icon for the iPad", (a) => { delete a.app[0].info["CFBundleIcons~ipad"]; }, /iPad icon/], ["an old Xcode", (a) => { a.app[0].info.DTXcode = "1640"; }, /Xcode/], ["a library's broken privacy file", (a) => { a.others = [{ at: "x", privacy: { NSPrivacyTracking: true } }]; }, /^x: tracking/],
  ])("finds %s", (_, harm, said) => { const a = good(); harm(a); const no = iosTrouble(a, want); expect(no).toHaveLength(1); expect(no[0]).toMatch(said); });
});

describe("the iPad", () => {
  it("has all three programs, and the widget for its wide size", () => {
    expect(project.match(/TARGETED_DEVICE_FAMILY = .*/g)).toEqual(Array(6).fill('TARGETED_DEVICE_FAMILY = "1,2";'));
    expect(read(`${IOS}Widgets/Widgets.swift`)).toMatch(/supportedFamilies\(.*\.systemExtraLarge/);
  });
  // (Capacitor asks for the iPhone's list on both, so the code has to say it too)
  it("turns, where an iPhone stays upright", () => expect(read(`${IOS}App/CapacitorView.swift`)).toMatch(/supportedInterfaceOrientations: UIInterfaceOrientationMask \{ pad \? \.all : super\.supportedInterfaceOrientations \}/));
  it("gets the page for a touch screen, not a computer's", () => expect(JSON.parse(read("capacitor.config.json")).ios.preferredContentMode).toBe("mobile"));
  it("keeps the panels at its side clear of the clock", () => {
    const rule = /\n(html\[data-native\] :is\(\.ktd.*) \{ (.*) \}/.exec(readFileSync("src/styles/native.css", "utf8"))!;
    for (const panel of [".ktd", ".kgx", ".kcg-ask-panel[data-loose]"]) expect(rule[1]).toContain(panel);
    expect(rule[2]).toMatch(/padding-top: env\(safe-area-inset-top/);
  });
  // (its pictures come from a test by name, and a week of work from a switch: a name changed in one place only would leave them out)
  it("has its tests and the store's pictures run by name", () => {
    const run = read("ci/pictures-ipad.sh"), touch = read("ci/touch-ios/Touch/Touch.swift");
    const names = [...run.matchAll(/^use (\w+)/gm)].map((m) => m[1]); expect(names).toEqual(["testIPad", "testIPadStore"]);
    for (const n of names) expect(touch).toContain(`func ${n}()`);
    expect(run).toMatch(/^use testIPadStore .* STORE=1$/m); expect(read("ci/pretend.mjs")).toContain("process.env.STORE");
  });
  it("lets a swipe go back from the same point as the page's arrow says", () => {
    const at = (text: string) => /\b(0\.4), (\d+)\)/.exec(text)!.slice(1);
    expect(at(read(`${IOS}App/CapacitorView.swift`))).toEqual(at(readFileSync("src/lib/edgeSwipe.ts", "utf8")));
  });
});

it("every branch the phones' tests write to is one the website isn't built from", () => {
  const flow = readFileSync(".github/workflows/app-check.yml", "utf8"), off = JSON.parse(readFileSync("vercel.json", "utf8")).git.deploymentEnabled;
  const phones = [...new Set([...flow.matchAll(/^ {6}PHONE: ([\w-]+)$/gm)].map((m) => m[1]).concat(/^ {8}phone: \[(.*)\]$/m.exec(flow)![1].split(", ")))];
  expect(phones.sort()).toEqual(["android", "android-new", "android-release", "ios", "ios-release", "ipad"]);
  for (const p of phones) expect([p, off[`app-results-${p}`], off[`next-results-${p}`]]).toEqual([p, false, false]);
  const from = /^ {4}branches: \[(.*?)\]/m.exec(flow)![1].split(", "); expect(from).toEqual(["app-shell", "app-next"]);
  for (const b of from) expect([b, off[b]]).toEqual([b, false]);   // (nor from the ones the phones' tests are started by)
});

describe("the finished Android app", () => {
  const want = { version: "1.0", build: "31" }, ours = "uk.co.kanbo.app.KanboPlugin", theirs = "com.capacitorjs.plugins.share.SharePlugin";
  const good = (): any => ({
    badging: `package: name='uk.co.kanbo.app' versionCode='31' versionName='1.0' compileSdkVersion='37'\nminSdkVersion:'26'\ntargetSdkVersion:'37'\nuses-permission: name='android.permission.INTERNET'\nuses-permission: name='android.permission.POST_NOTIFICATIONS'`,
    tree: `E: receiver (line=9)\n  A: http://schemas.android.com/apk/res/android:name(0x01010003)="uk.co.kanbo.app.Press"`,
    files: ["assets/public/index.html", "assets/capacitor.config.json", "assets/capacitor.plugins.json", "classes.dex"], bundle: ["BundleConfig.pb", "base/manifest/AndroidManifest.xml", "base/dex/classes.dex", "base/assets/public/index.html"],
    mapping: `# compiler: R8\nandroidx.work.Something -> b2.c:\n${ours} -> ${ours}:\n    1:1:void load():40:40 -> load\n`, plugins: [theirs], libs: [{ at: "lib/arm64-v8a/a.so", page: 16384 }], pretend: [],
  });
  it("as it should be, nothing is wrong", () => expect(androidTrouble(good(), want)).toEqual([]));
  it("may ask for alarms that come on the minute once somebody allows it, and never for the kind that comes with the app", () => {
    const alarm = (name: string) => { const a = good(); a.badging += `\nuses-permission: name='android.permission.${name}'`; return androidTrouble(a, want); };
    expect(alarm("SCHEDULE_EXACT_ALARM")).toEqual([]); expect(alarm("USE_EXACT_ALARM")).toEqual([expect.stringContaining("USE_EXACT_ALARM")]);
  });
  it.each<[string, (a: any) => void, RegExp]>([
    ["another version", (a) => { a.badging = a.badging.replace("'31'", "'1'"); }, /\(1\), not 1\.0 \(31\)/], ["an app anybody can look into", (a) => { a.badging += "\napplication-debuggable"; }, /debuggable/],
    ["the test phones' door", (a) => { a.tree += '="uk.co.kanbo.app.TryNotice"'; }, /door/], ["talking without https", (a) => { a.tree += "\nA: http://schemas.android.com/apk/res/android:usesCleartextTraffic(0x010104ec)=true"; }, /https/],
    ["a permission nobody decided on", (a) => { a.badging += "\nuses-permission: name='com.google.android.gms.permission.AD_ID'"; }, /AD_ID/], ["an old target", (a) => { a.badging = a.badging.replace("targetSdkVersion:'37'", "targetSdkVersion:'35'"); }, /35/],
    ["R8 that didn't run", (a) => { a.mapping = ""; }, /R8/], ["a plug-in that lost its name", (a) => { a.mapping += `${theirs} -> c0.d:\n`; }, /SharePlugin is called by name/],
    ["a library for small pages only", (a) => { a.libs[0].page = 4096; }, /16 KB/], ["no pages", (a) => { a.files.shift(); }, /index\.html/], ["pages made for the tests", (a) => { a.pretend = ["assets/public/a.js"]; }, /test machine/], ["the demo", (a) => { a.server = false; }, /nobody can sign in/],
  ])("finds %s", (_, harm, said) => { const a = good(); harm(a); const no = androidTrouble(a, want); expect(no).toHaveLength(1); expect(no[0]).toMatch(said); });
  it("reads how a library's pieces lie in memory", () => {
    const elf = Buffer.alloc(64 + 3 * 56); elf.write("\x7fELF", "latin1"); elf[4] = 2; elf.writeBigUInt64LE(64n, 32); elf.writeUInt16LE(56, 54); elf.writeUInt16LE(3, 56);
    [[1, 16384n], [1, 4096n], [2, 8n]].forEach(([kind, align], i) => { elf.writeUInt32LE(Number(kind), 64 + i * 56); elf.writeBigUInt64LE(BigInt(align), 64 + i * 56 + 48); });
    expect(pagesOf(elf)).toBe(4096); expect(pagesOf(Buffer.from("nothing of the kind"))).toBe(0);
  });
  it("a class R8 didn't mention still has its name", () => expect(renamed("a.B -> c.d:\n", ["a.B", "a.Bb", "x.Y"])).toEqual(["a.B"]));
  it("what's called by name is ours to keep: no rule, and the page's calls go nowhere", () => { const rules = read("android/app/proguard-rules.pro"); expect(rules).toMatch(/^-keep class uk\.co\.kanbo\.app\.\*\* \{ \*; \}$/m); expect(read("android/app/build.gradle")).toMatch(/release \{\s*minifyEnabled true\s*proguardFiles .*'proguard-rules\.pro'/); });
});
