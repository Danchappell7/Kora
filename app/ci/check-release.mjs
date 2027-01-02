// Looks at the builds for the stores the way the stores do on arrival, so that an upload isn't the first to hear of it. Nothing leaves this machine.
//   node app/ci/check-release.mjs ios <…/Products/Applications/App.app>
//   node app/ci/check-release.mjs android <app.apk> <app.aab> <mapping.txt> <build-tools folder>
// Says what each build is and how big, and ends with 1 if something is wrong. KANBO_BUILD: the number it was built with;
// KANBO_DEMO: its pages are the demo on purpose. Tests: upload.test.ts.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

/** app/version.xcconfig, as Xcode and Gradle read it. */
export const numbers = (text, build = process.env.KANBO_BUILD) => {
  const at = Object.fromEntries(text.split("\n").filter((l) => !l.startsWith("//")).flatMap((l) => { const m = /^(\w+)\s*=\s*(.+?)\s*$/.exec(l); return m ? [[m[1], m[2]]] : []; }));
  return { version: at.MARKETING_VERSION, build: build || at.CURRENT_PROJECT_VERSION };
};
/** The pages for the tests ask a pretend service on the test machine. A build for a store must know nothing of it. */
const PRETEND = "localhost:9977";
/** …and where Kanbo's server is. Without that it's the demo, which the tests build on purpose (KANBO_DEMO). */
const SERVER = /https:\/\/[a-z0-9]{20}\.supabase\.co/, DEMO = "its pages know no server: this is the demo, where nobody can sign in";

/* ---------------- Apple's privacy files ---------------- */

/** What Apple wants a reason for, the reasons it takes, and how our Swift would ask for it. (developer.apple.com, NSPrivacyAccessedAPIType) */
export const REASONS = {
  UserDefaults: { codes: ["CA92.1", "1C8F.1", "C56D.1", "AC6B.1"], swift: /\bUserDefaults\b|@AppStorage\b/ },
  FileTimestamp: { codes: ["DDA9.1", "C617.1", "3B52.1", "0A2A.1"], swift: /\b(creationDate|modificationDate|fileModificationDate|contentModificationDate|creationDateKey|contentModificationDateKey|getattrlist\w*|fgetattrlist|f?l?stat(at)?)\b/ },
  SystemBootTime: { codes: ["35F9.1", "8FFB.1", "3D61.1"], swift: /\b(systemUptime|mach_absolute_time)\b/ },
  DiskSpace: { codes: ["85F4.1", "E174.1", "7D9E.1", "B728.1"], swift: /\b(volumeAvailableCapacity\w*|volumeTotalCapacity\w*|systemFreeSize|systemSize|f?statv?fs)\b/ },
  ActiveKeyboards: { codes: ["3EC4.1", "54BD.1"], swift: /\bactiveInputModes\b/ },
};
/** Plug-ins that ask for one of these and say no reason of their own: they're built into the app, so its own file has to. (The others were read: none does.) */
export const PLUGINS = { FilesystemPlugin: ["FileTimestamp"] };
const KINDS = new Set(("Name EmailAddress PhoneNumber PhysicalAddress OtherUserContactInfo Health Fitness PaymentInfo CreditInfo OtherFinancialInfo PreciseLocation CoarseLocation SensitiveInfo Contacts " +
  "EmailsOrTextMessages PhotosorVideos AudioData GameplayContent CustomerSupport OtherUserContent BrowsingHistory SearchHistory UserID DeviceID PurchaseHistory ProductInteraction AdvertisingData OtherUsageData " +
  "CrashData PerformanceData OtherDiagnosticData EnvironmentScanning Hands Head OtherDataTypes").split(" "));
const PURPOSES = new Set("ThirdPartyAdvertising DeveloperAdvertising Analytics ProductPersonalization AppFunctionality Other".split(" "));
const KEYS = { NSPrivacyTracking: "boolean", NSPrivacyTrackingDomains: "list", NSPrivacyAccessedAPITypes: "list", NSPrivacyCollectedDataTypes: "list" };

const reasonsIn = (file) => (file?.NSPrivacyAccessedAPITypes ?? []).map((a) => String(a.NSPrivacyAccessedAPIType).replace("NSPrivacyAccessedAPICategory", ""));
/** What Apple would refuse in one of them (its technote TN3181). An empty list is one of those things: then it has to be left out. `theirs`: a library's,
 *  which nobody here can put right, and Capacitor's two have had empty lists since 2024: those are passed over, so that something new stands out. */
export function privacyTrouble(file, theirs = false) {
  const no = [];
  if (theirs) file = Object.fromEntries(Object.entries(file).filter(([k, v]) => KEYS[k] !== "list" || !Array.isArray(v) || v.length));
  for (const [k, v] of Object.entries(file)) {
    if (!KEYS[k]) no.push(`${k} isn't a key Apple knows`);
    else if (KEYS[k] === "list" ? !Array.isArray(v) || !v.length : typeof v !== KEYS[k]) no.push(`${k} is empty, or not what Apple expects there`);
  }
  if (file.NSPrivacyTracking ? !file.NSPrivacyTrackingDomains?.length : file.NSPrivacyTrackingDomains) no.push("tracking, and the domains it goes to, don't fit each other");
  for (const a of file.NSPrivacyAccessedAPITypes ?? []) {
    const known = REASONS[String(a.NSPrivacyAccessedAPIType).replace("NSPrivacyAccessedAPICategory", "")], codes = a.NSPrivacyAccessedAPITypeReasons;
    if (!known || !codes?.length || codes.some((c) => !known.codes.includes(c))) no.push(`the reason for ${a.NSPrivacyAccessedAPIType} isn't one of Apple's: ${codes}`);
  }
  for (const d of file.NSPrivacyCollectedDataTypes ?? []) {
    const kind = String(d.NSPrivacyCollectedDataType).replace("NSPrivacyCollectedDataType", ""), why = d.NSPrivacyCollectedDataTypePurposes;
    if (!KINDS.has(kind) || !why?.length || why.some((w) => !PURPOSES.has(w.replace("NSPrivacyCollectedDataTypePurpose", ""))) || typeof d.NSPrivacyCollectedDataTypeLinked !== "boolean" || typeof d.NSPrivacyCollectedDataTypeTracking !== "boolean") no.push(`what's collected as ${d.NSPrivacyCollectedDataType} isn't said in Apple's words`);
  }
  return no;
}

/* ---------------- the iPhone ---------------- */

const IPHONE = "uk.co.kanbo.app", PROGRAMS = { "": IPHONE, "PlugIns/Share.appex": `${IPHONE}.share`, "PlugIns/Widgets.appex": `${IPHONE}.widgets` };

/** `app`: [{ at, info, privacy, files }] for the app ("") and what's in PlugIns; `code`: [{ at, arch, platform }] for every program and library in it; `pretend`: pages that know the test machine; `plugins`: the classes Capacitor starts; `server`: its pages know where Kanbo is. */
export function iosTrouble({ app, code, icons = true, others = [], pretend = [], pages = true, plugins = [], server = true }, want) {
  const no = [], names = app.map((a) => a.at).sort();
  if (names.join() !== Object.keys(PROGRAMS).sort().join()) no.push(`the programs in it are ${names.map((n) => n || "the app").join(", ")}`);
  for (const { at, info, privacy, files } of app) {
    const say = (what) => no.push(`${at || "the app"}: ${what}`);
    if (PROGRAMS[at] && info.CFBundleIdentifier !== PROGRAMS[at]) say(`it's called ${info.CFBundleIdentifier}`);
    if (info.CFBundleShortVersionString !== want.version || String(info.CFBundleVersion) !== String(want.build)) say(`version ${info.CFBundleShortVersionString} (${info.CFBundleVersion}), not ${want.version} (${want.build})`);
    if (info.DTPlatformName !== "iphoneos" || String(info.CFBundleSupportedPlatforms) !== "iPhoneOS") say(`made for ${info.DTPlatformName}, ${info.CFBundleSupportedPlatforms}`);
    if (!(parseInt(info.DTXcode, 10) >= 2600)) say(`made with Xcode ${info.DTXcode}: Apple takes 26 and later`);
    if (info.MinimumOSVersion !== app[0].info.MinimumOSVersion) say(`asks for iOS ${info.MinimumOSVersion}, the app for ${app[0].info.MinimumOSVersion}`);
    if (/\$[({]/.test(JSON.stringify(info))) say("a value in Info.plist was never filled in");
    if (info.NSAppTransportSecurity) say("it may talk without https (that's for the tests)");
    if (!privacy) say("PrivacyInfo.xcprivacy isn't in it"); else privacyTrouble(privacy).forEach(say);
    if (at && files.includes("Frameworks")) say("it has libraries of its own: they belong in the app");
    if ([info.UIDeviceFamily ?? []].flat().map(Number).sort().join() !== "1,2") say(`it's for ${info.UIDeviceFamily ?? "nothing"}, not for the iPhone and the iPad (1,2)`);
  }
  const info = app.find((a) => !a.at)?.info ?? {};
  if (info.ITSAppUsesNonExemptEncryption !== false) no.push("ITSAppUsesNonExemptEncryption isn't there: every upload would wait for an answer about encryption");
  if (!info.CFBundleIcons?.CFBundlePrimaryIcon?.CFBundleIconName || !icons) no.push("its icon isn't there");
  if (!info.UILaunchStoryboardName) no.push("it has no start picture");
  for (const k of ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "NSPhotoLibraryAddUsageDescription"]) if (!(info[k]?.length > 20)) no.push(`${k} says nothing`);
  // (an iPad has to be able to turn all four ways, and an app that wants the whole screen for itself is no longer listened to: Apple's technote TN3192)
  const ways = (k) => (info[k] ?? []).map((w) => w.replace("UIInterfaceOrientation", "")).sort().join();
  if (ways("UISupportedInterfaceOrientations~ipad") !== "LandscapeLeft,LandscapeRight,Portrait,PortraitUpsideDown") no.push("it doesn't turn all four ways on an iPad");
  if (ways("UISupportedInterfaceOrientations") !== "Portrait") no.push("it doesn't stay upright on an iPhone");
  if (Object.keys(info).some((k) => k.startsWith("UIRequiresFullScreen"))) no.push("it wants an iPad's whole screen for itself");
  if (!info["CFBundleIcons~ipad"]?.CFBundlePrimaryIcon?.CFBundleIconName) no.push("its iPad icon isn't there");
  for (const c of code) if (c.arch.trim() !== "arm64" || !/^IOS$/i.test(c.platform)) no.push(`${c.at} is for ${c.arch.trim()}, ${c.platform || "nobody knows what"}: a simulator's part, or an old one`);
  for (const o of others) privacyTrouble(o.privacy, true).forEach((t) => no.push(`${o.at}: ${t}`));
  const said = reasonsIn(app.find((a) => !a.at)?.privacy);
  for (const p of plugins) for (const kind of PLUGINS[p] ?? []) if (!said.includes(kind)) no.push(`the app: ${p} asks for ${kind}, and PrivacyInfo.xcprivacy gives no reason for it`);
  if (!pages) no.push("Kanbo's pages aren't in it");
  if (pages && !server) no.push(DEMO);
  if (pretend.length) no.push(`its pages know the test machine: ${pretend.join(", ")}`);
  return no;
}

const run = (...a) => execFileSync(a[0], a.slice(1), { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });
const plist = (at) => JSON.parse(run("plutil", "-convert", "json", "-o", "-", at).toString());
const under = (dir) => readdirSync(dir).flatMap((f) => { const at = join(dir, f), s = lstatSync(at); return s.isDirectory() ? under(at) : s.isFile() ? [at] : []; });
/** Programs and libraries begin with one of these four bytes (one for a single kind of processor, one for several, either way round). */
const isCode = (at) => statSync(at).size > 4 && ["cffaedfe", "feedfacf", "cafebabe", "cefaedfe"].includes(readFileSync(at).subarray(0, 4).toString("hex"));
function readIos(root) {
  const all = under(root), cut = (p) => p.slice(root.length + 1), plug = join(root, "PlugIns");
  const look = (at) => ({ at, info: plist(join(root, at, "Info.plist")), files: readdirSync(join(root, at)), privacy: existsSync(join(root, at, "PrivacyInfo.xcprivacy")) ? plist(join(root, at, "PrivacyInfo.xcprivacy")) : null });
  const app = [look(""), ...(existsSync(plug) ? readdirSync(plug).map((p) => look(`PlugIns/${p}`)) : [])], own = new Set(app.map((a) => join(a.at, "PrivacyInfo.xcprivacy")));
  const code = all.filter(isCode).map((at) => ({ at: cut(at), arch: run("lipo", "-archs", at).toString(), platform: /platform (\S+)/.exec(run("vtool", "-show-build", at).toString())?.[1] ?? "" }));
  const others = all.filter((f) => basename(f) === "PrivacyInfo.xcprivacy" && !own.has(cut(f))).map((f) => ({ at: cut(f), privacy: plist(f) }));
  const pages = all.filter((f) => cut(f).startsWith("public/"));
  const config = join(root, "capacitor.config.json"), words = pages.filter((f) => /\.(html|js)$/.test(f)).map((f) => [cut(f), readFileSync(f, "utf8")]);
  const car = join(root, "Assets.car"), icons = existsSync(car) && /"Name" : "AppIcon"/.test(run("assetutil", "--info", car).toString());
  return { app, code, others, icons, pages: existsSync(join(root, "public/index.html")), pretend: words.filter(([, text]) => text.includes(PRETEND)).map(([at]) => at), server: words.some(([, text]) => SERVER.test(text)),
    plugins: existsSync(config) ? JSON.parse(readFileSync(config, "utf8")).packageClassList ?? [] : [],
    bytes: all.reduce((n, f) => n + statSync(f).size, 0), web: pages.reduce((n, f) => n + statSync(f).size, 0) };
}

/* ---------------- Android ---------------- */

/** How the pieces of a library lie in memory: Google takes 16 KB (16384) or more. Its table of pieces says so, 64-bit libraries only. */
export function pagesOf(elf) {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 2) return 0;
  const start = Number(elf.readBigUInt64LE(32)), each = elf.readUInt16LE(54), n = elf.readUInt16LE(56), sizes = [];
  for (let i = 0; i < n; i++) if (elf.readUInt32LE(start + i * each) === 1) sizes.push(Number(elf.readBigUInt64LE(start + i * each + 48)));
  return sizes.length ? Math.min(...sizes) : 0;
}
/** Classes that are called by name, and got another one. (R8 writes "old -> new:" for each it touched.) */
export const renamed = (mapping, names) => names.filter((n) => { const m = mapping.match(new RegExp(`^${n.replace(/[.$]/g, "\\$&")} -> (.+):$`, "m")); return m && m[1] !== n; });
/** Nothing of ours asks for these, and each would have to be explained to Google. (SCHEDULE_EXACT_ALARM does nothing until somebody allows it,
 *  for meetings on the minute: app/README.md. USE_EXACT_ALARM, which comes with the app, is for clocks and calendars only.) */
const NEVER = /(AD_ID|LOCATION|CONTACTS|CALL_LOG|CALL_PHONE|PHONE_STATE|SMS|RECORD_AUDIO|CAMERA|READ_MEDIA_\w+|EXTERNAL_STORAGE|QUERY_ALL_PACKAGES|(?<!SCHEDULE_)EXACT_ALARM|SYSTEM_ALERT_WINDOW|REQUEST_INSTALL_PACKAGES|BLUETOOTH\w*)$/;

/** `badging` and `tree`: what aapt2 says of the app; `files` and `bundle`: what's in the two; `mapping`: R8's list; `plugins`: Capacitor's list of plug-ins; `libs`: [{ at, page }]; `server`: as above. */
export function androidTrouble({ badging, tree, files, bundle, mapping, plugins, libs = [], pretend = [], server = true }, want) {
  const no = [], one = (re) => re.exec(badging)?.[1];
  if (one(/package: name='([^']+)'/) !== IPHONE) no.push(`it's called ${one(/package: name='([^']+)'/)}`);
  if (one(/versionName='([^']*)'/) !== want.version || one(/versionCode='(\d+)'/) !== String(want.build)) no.push(`version ${one(/versionName='([^']*)'/)} (${one(/versionCode='(\d+)'/)}), not ${want.version} (${want.build})`);
  if (!(+one(/targetSdkVersion:'(\d+)'/) >= 36)) no.push(`made for Android's level ${one(/targetSdkVersion:'(\d+)'/)}: Google takes 36 and later`);
  if (/application-debuggable/.test(badging)) no.push("anybody with a computer can look into it (debuggable)");
  if (/testOnly='?-?[1t]/.test(badging)) no.push("it's marked as for testing only");
  for (const [, p] of badging.matchAll(/uses-permission(?:-sdk-23)?: name='([^']+)'/g)) if (NEVER.test(p)) no.push(`it asks for ${p}, which nobody decided on`);
  if (/TryNotice/.test(tree)) no.push("the test phones' own door for notices is in it");
  if (/usesCleartextTraffic\([^)]*\)=(true|\(type 0x12\)0xffffffff)/.test(tree)) no.push("it may talk without https (that's for the tests)");
  const needs = ["assets/public/index.html", "assets/capacitor.config.json", "assets/capacitor.plugins.json", "classes.dex"];
  for (const f of needs) if (!files.includes(f)) no.push(`${f} isn't in it`);
  for (const f of ["BundleConfig.pb", "base/manifest/AndroidManifest.xml", "base/dex/classes.dex", "base/assets/public/index.html"]) if (!bundle.includes(f)) no.push(`${f} isn't in the bundle`);
  if (!/^[\w.$]+ -> [\w$]{1,3}(\.[\w$]{1,3})*:$/m.test(mapping)) no.push("nothing in it was made shorter: R8 didn't run");
  for (const n of renamed(mapping, [...plugins, ...["KanboPlugin", "MainActivity", "Capture", "AddTile", "TodayWidget", "Messages", "Press", "Press$Send", "Press$Again"].map((c) => `${IPHONE}.${c}`)])) no.push(`${n} is called by name and has lost it`);
  for (const l of libs) if (l.page < 16384) no.push(`${l.at} isn't ready for phones with pages of 16 KB (it has ${l.page})`);
  if (pretend.length) no.push(`its pages know the test machine: ${pretend.join(", ")}`);
  if (files.includes(needs[0]) && !server) no.push(DEMO);
  return no;
}
function readAndroid(apk, aab, map, tools) {
  const list = (z) => run("unzip", "-Z1", z).toString().trim().split("\n"), out = (f) => run("unzip", "-p", apk, f.replace(/[[\]*?]/g, "\\$&")), files = list(apk);
  const words = files.filter((f) => /^assets\/public\/.*\.(js|html)$/.test(f)).map((f) => [f, out(f).toString()]);
  return { badging: run(join(tools, "aapt2"), "dump", "badging", apk).toString(), tree: run(join(tools, "aapt2"), "dump", "xmltree", "--file", "AndroidManifest.xml", apk).toString(),
    files, bundle: list(aab), mapping: readFileSync(map, "utf8"), plugins: JSON.parse(out("assets/capacitor.plugins.json").toString()).map((p) => p.classpath),
    libs: files.filter((f) => /^lib\/(arm64-v8a|x86_64)\/.*\.so$/.test(f)).map((at) => ({ at, page: pagesOf(out(at)) })),
    pretend: words.filter(([, text]) => text.includes(PRETEND)).map(([at]) => at), server: words.some(([, text]) => SERVER.test(text)) };
}

/* ---------------- */

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
/** The demo, and it's meant to be: said, and no more. */
const meant = (it) => { if (!it.server && process.env.KANBO_DEMO) { it.server = true; console.log("its pages are the demo, as this test wants it: not one to upload"); } return it; };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kind, ...at] = process.argv.slice(2), want = numbers(readFileSync(new URL("../version.xcconfig", import.meta.url), "utf8"));
  let no;
  if (kind === "ios") {
    const it = meant(readIos(at[0].replace(/\/$/, ""))); no = iosTrouble(it, want);
    for (const a of it.app) console.log(`${a.at || "App"}: ${a.info.CFBundleIdentifier} ${a.info.CFBundleShortVersionString} (${a.info.CFBundleVersion}), iOS ${a.info.MinimumOSVersion} and later, for ${a.info.UIDeviceFamily}, made with Xcode ${a.info.DTXcode} and ${a.info.DTSDKName}`);
    console.log(`programs and libraries: ${it.code.map((c) => `${c.at} (${c.arch.trim()}, ${c.platform})`).join(", ")}`);
    console.log(`privacy files that others bring: ${it.others.map((o) => o.at).join(", ") || "none"}`);
    console.log(`size: ${mb(it.bytes)} as it lies on the phone, ${mb(it.web)} of it Kanbo's pages`);
  } else {
    const it = meant(readAndroid(...at)); no = androidTrouble(it, want);
    console.log(it.badging.split("\n").filter((l) => /^(package|(minS|s)dkVersion|targetSdk|uses-permission|native-code)/.test(l)).join("\n"));
    console.log(`libraries: ${it.libs.map((l) => `${l.at} (${l.page})`).join(", ") || "none"}`);
    console.log(`size: the app ${mb(statSync(at[0]).size)}, the bundle for Google ${mb(statSync(at[1]).size)}`);
  }
  console.log(no.length ? `\nA STORE WOULD STOP AT THIS:\n${no.map((n) => `- ${n}`).join("\n")}` : "\nnothing a store would stop at");
  process.exitCode = no.length ? 1 : 0;
}
