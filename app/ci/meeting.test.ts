// Before a meeting, as the two phones' own code has it (MeetingPlugin.swift and Notices.swift; Meeting.java and MeetingPlugin.java). It can't be run here: this reads
// that both have what the page asks for (src/lib/beforeMeeting.ts), and the rules that would break without anybody seeing it. The test phones do the rest (touch-*).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(`app/${p}`, "utf8"), IOS = "ios/App/", AND = "android/app/src/main/", JAVA = `${AND}java/uk/co/kanbo/app/`;
/** without what's only said about it (an address's own "//" stays) */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm, "");
const swift = code(`${IOS}App/MeetingPlugin.swift`), notices = code(`${IOS}App/Notices.swift`), java = code(`${JAVA}Meeting.java`), plugin = code(`${JAVA}MeetingPlugin.java`), manifest = code(`${AND}AndroidManifest.xml`), strings = code(`${AND}res/values/strings.xml`);

/** From `head` to the brace that closes it. */
function inside(from: string, head: string): string {
  const at = from.indexOf(head), open = from.indexOf("{", at); if (at < 0) throw new Error(`where is: ${head}`);
  for (let i = open, deep = 0; i < from.length; i++) { if (from[i] === "{") deep++; if (from[i] === "}" && --deep === 0) return from.slice(open + 1, i); }
  throw new Error(`no end: ${head}`);
}

describe("the phone's word before a meeting, in the phones' code", () => {
  it("both answer to the page's name for it, and both are switched on", () => {
    expect(swift).toContain('jsName = "Meeting"'); expect(plugin).toContain('@CapacitorPlugin(name = "Meeting")');
    for (const m of ["set", "clear"]) { expect(swift).toContain(`CAPPluginMethod(#selector(${m}(_:)))`); expect(plugin).toMatch(new RegExp(`@PluginMethod\\s+public void ${m}\\(PluginCall call\\)`)); }
    expect(code(`${IOS}App/CapacitorView.swift`)).toContain("registerPluginInstance(MeetingPlugin())"); expect(code(`${JAVA}MainActivity.java`)).toMatch(/registerPlugin\(MeetingPlugin\.class\);[\s\S]*super\.onCreate/);
    expect(read(`${IOS}App.xcodeproj/project.pbxproj`).match(/MeetingPlugin\.swift in Sources \*\//g)).toHaveLength(2);
  });
  it("neither asks whether it may", () => { expect(swift).not.toMatch(/requestAuthorization|\.ask\b/); expect(java + plugin).not.toMatch(/requestPermission/); });
  it("never more than forty at a time, on either", () => { expect(swift).toMatch(/most = 40\b/); expect(swift).toContain(".prefix(most)"); expect(java).toMatch(/MOST = 40;/); expect(java).toContain("coming.length() < MOST"); });
  it("only a safe address is opened, and the button is there only with one", () => {
    expect(swift).toMatch(/== "https"[\s\S]*url\.user == nil/); expect(swift).toContain("link == nil ? plain : joined"); expect(swift).toMatch(/static func open\(_ link: String\?\) \{\s+guard let url = address\(link\)/);
    expect(java).toMatch(/"https"\.equalsIgnoreCase\(to\.getScheme\(\)\)[\s\S]*to\.getUserInfo\(\) == null/); expect(java).toMatch(/Uri link = address\([^\n]+\s+if \(link != null\) notice\.addAction/);
    expect(notices).toContain("kind(Meeting.joined, [join]"); expect(notices).toContain("kind(Meeting.plain, []");
  });
  it("iPhone: Join brings Kanbo to the front first, as only an app that's there may open another; Android: straight to the app the link belongs to", () => {
    expect(notices).toMatch(/UNNotificationAction\(identifier: Meeting\.join, title: "Join", options: \.foreground\)/); expect(swift).toMatch(/applicationState == \.active[\s\S]*didBecomeActiveNotification/);
    expect(notices.indexOf("press.actionIdentifier == Meeting.join")).toBeGreaterThan(0); expect(notices.indexOf("press.actionIdentifier == Meeting.join")).toBeLessThan(notices.indexOf("guard let me = Me.kept, me.user == said"));
    expect(java).toContain("PendingIntent.getActivity("); expect(java).not.toContain("startActivity("); expect(java).toMatch(/FLAG_IMMUTABLE/); expect(java).not.toContain("FLAG_MUTABLE");
  });
  it("a press on it opens Today, and names stay off a locked phone", () => {
    expect(swift).toContain('["url": "/today"]'); expect(java).toContain("https://www.kanbo.co.uk/today");
    expect(java).toContain("setVisibility(NotificationCompat.VISIBILITY_PRIVATE)"); expect(java).toMatch(/hidden = [^;]*R\.string\.meeting_hidden/); expect(java).toContain("setPublicVersion(hidden.build())"); expect(notices.match(/hidden: "A meeting is coming up"/g)).toHaveLength(2);
  });
  it("without a name both say the same, and the same words with one", () => {
    expect(swift).toContain("step.title.isEmpty ? unnamed : step.title"); expect(swift).toContain('unnamed = "A meeting"'); expect(strings).toContain('<string name="meeting_one">A meeting</string>');
    expect(swift).toContain('"In \\(left) minute\\(left == 1 ? "" : "s"), at \\(time)"'); expect(strings).toContain(">In %1$d minutes, at %2$s<"); expect(strings).toContain(">In 1 minute, at %1$s<");
  });
  it("signing out takes them off the phone, in the phone's own code too", () => {
    const leave = notices.slice(notices.indexOf("func leave()"));
    expect(leave.slice(0, leave.indexOf("unregisterForRemoteNotifications"))).toContain("Meeting.set([])"); expect(code(`${JAVA}KanboPlugin.java`)).toMatch(/public void leave\(PluginCall call\) \{[^}]*Meeting\.set\(getContext\(\), null\);/);
  });
  it("Android: asked for again after a restart and after a new version, and not swept away with what was about the Inbox", () => {
    expect(manifest).toMatch(/<receiver android:name="\.Meeting" android:exported="false">\s*<intent-filter>\s*<action android:name="android\.intent\.action\.BOOT_COMPLETED" \/>\s*<action android:name="android\.intent\.action\.MY_PACKAGE_REPLACED" \/>/);
    expect(manifest).toContain('uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"'); expect(code(`${JAVA}Notices.java`)).toContain("!Meeting.KIND.equals(kind)");
  });
  it("signed out elsewhere, and the phone hears it first: wherever it asks Kanbo with its key, a key that has ended takes them away, with what there is of a focus block", () => {
    const out = inside(notices, "func signedOut()"); for (const gone of ["Places.forget()", "Meeting.set([])", "Ring.set([])", "FocusCard.show(nil)"]) expect(out).toContain(gone);
    expect(inside(notices, "if status == 401")).toContain("signedOut()");
    // (Siri, the places for a new task, the widget and the window for sharing all ask by the same door. The last two are programs of their own)
    const device = code(`${IOS}Shared/Device.swift`), door = inside(device, "if status == 401"); expect(door).toMatch(/#if !WIDGETS && !SHARE\s+Notices\.shared\.signedOut\(\)\s+#else\s+Ahead\.forget\(\)/);
    // (and nothing goes of somebody who has signed in here since)
    for (const s of [inside(notices, "if status == 401"), door]) expect(s).toMatch(/if let now = Me\.kept, now\.key != me\.key \{\s*return now\.user == me\.user \? [^\n]* : (ended\()?\.out/);
    const ahead = inside(device, "enum Ahead"); for (const how of ["removePendingNotificationRequests", "removeDeliveredNotifications"]) expect(ahead).toContain(how);
    for (const [file, name] of [["MeetingPlugin", /front = "(\w+-)"/], ["RingPlugin", /names = \["(\w+-)1", "focus-2"\]/]] as const) expect(ahead).toContain(`"${name.exec(code(`${IOS}App/${file}.swift`))![1]}"`);
    const android = (f: string) => code(`${JAVA}${f}.java`), shut = inside(android("Press"), "static boolean shut("); expect(shut).toMatch(/return false;[\s\S]*Meeting\.set\(context, null\);\s*Ring\.set\(context, null\);[\s\S]*return true;/);
    // (everywhere one of Kanbo's answers is read, this one is)
    for (const f of ["Press", "Capture", "Places", "TodayWidget"]) expect([f, android(f).match(/(?<![.\w])(?:Press\.)?ask\(\w*me, /g)!.length, android(f).match(/(?<!boolean )(?:Press\.)?shut\((?:context|kanbo), me\)/g)!.length]).toEqual([f, f === "TodayWidget" ? 2 : 1, f === "TodayWidget" ? 2 : 1]);
    // (a tick is the one answer that comes back to a list that was changed a moment ago)
    expect(inside(android("TodayWidget"), "private static void tick(")).toMatch(/answer\.status == 401 && Press\.shut\(context, me\)\) fresh\(context, me, Long\.MAX_VALUE, new JSONObject\(\)\.put\("out", true\)\)/);
  });
  it("names switched off: one that's on the screen already stays, without its name, and makes no sound about it", () => {
    expect(swift).toMatch(/bare = Set\(wanted\.filter \{ \$0\.title\.isEmpty \}/); const quiet = inside(swift, "static func nameless("); for (const how of ["= unnamed", ".sound = nil", ".interruptionLevel = .passive", "trigger: nil"]) expect(quiet).toContain(how);
    expect(notices).toMatch(/interruptionLevel == \.passive \{ return show\(\.list\) \}/);
    const set = inside(java, "static synchronized void set("); expect(set).toMatch(/bare\.containsKey\(tag\)[\s\S]*getCharSequence\(Notification\.EXTRA_TITLE\)[\s\S]*say\(context, bare\.get\(tag\), now, true\)/); expect(java).toContain(".setOnlyAlertOnce(again)");
  });
  it("Android: on time only where the person has allowed that, never by asking them out of the blue, and as it was for everybody else", () => {
    // (SCHEDULE_EXACT_ALARM is the one that people give. USE_EXACT_ALARM comes with the app, and Google Play keeps it for clocks and calendars)
    expect(manifest).toContain('<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" />'); expect(manifest).not.toContain("USE_EXACT_ALARM");
    const arm = inside(java, "private static void arm("); for (const always of ["clock.setWindow(", "clock.setAndAllowWhileIdle("]) expect(arm.indexOf(always)).toBeLessThan(arm.indexOf("if (exact(context))"));
    expect(arm).toMatch(/if \(exact\(context\)\) \{\s*try \{\s*clock\.setExactAndAllowWhileIdle\([^;]*wake\(context, EXACT\)\);\s*\} catch \(SecurityException \w+\)/); expect(arm.match(/clock\.cancel\(/g)).toHaveLength(3);
    expect(java.match(/setExact\w*|setAlarmClock/g)).toEqual(["setExactAndAllowWhileIdle"]); expect(inside(java, "static boolean exact(")).toMatch(/SDK_INT < 31 \|\| [\s\S]*canScheduleExactAlarms\(\)/);
    // planned again when they allow it; the page that's for it opens only when they press for it
    expect(/<receiver android:name="\.Meeting"[\s\S]*?<\/receiver>/.exec(manifest)![0]).toContain('<action android:name="android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED" />');
    expect(java).not.toContain("ACTION_REQUEST_SCHEDULE_EXACT_ALARM"); expect(inside(plugin, "public void exact(")).toMatch(/ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri\.fromParts\("package", getContext\(\)\.getPackageName\(\), null\)[\s\S]*ActivityNotFoundException/);
    expect(inside(plugin, "public void may(")).toMatch(/put\("on", Meeting\.allowed\(getContext\(\)\)\)\.put\("exact", Meeting\.exact\(getContext\(\)\)\)/);
  });
  it("what's said is worked out when it's said", () => {
    expect(java).toContain("setContentText(words(context, one.optLong(\"starts\"), now))"); expect(java).toContain("DateFormat.getTimeFormat(context)");
  });
});
