// Before a meeting, as the two phones' own code has it (MeetingPlugin.swift and Notices.swift; Meeting.java and MeetingPlugin.java). It can't be run here: this reads
// that both have what the page asks for (src/lib/beforeMeeting.ts), and the rules that would break without anybody seeing it. The test phones do the rest (touch-*).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(`app/${p}`, "utf8"), IOS = "ios/App/", AND = "android/app/src/main/", JAVA = `${AND}java/uk/co/kanbo/app/`;
/** without what's only said about it (an address's own "//" stays) */
const code = (p: string) => read(p).replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm, "");
const swift = code(`${IOS}App/MeetingPlugin.swift`), notices = code(`${IOS}App/Notices.swift`), java = code(`${JAVA}Meeting.java`), plugin = code(`${JAVA}MeetingPlugin.java`), manifest = code(`${AND}AndroidManifest.xml`), strings = code(`${AND}res/values/strings.xml`);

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
    expect(swift).toContain('step.title.isEmpty ? "A meeting" : step.title'); expect(strings).toContain('<string name="meeting_one">A meeting</string>');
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
  it("Android: no way that needs the permission for exact alarms, and what's said is worked out when it's said", () => {
    expect(java).not.toMatch(/setExact|setAlarmClock/); expect(java).toContain("setContentText(words(context, one.optLong(\"starts\"), now))"); expect(java).toContain("DateFormat.getTimeFormat(context)");
  });
});
