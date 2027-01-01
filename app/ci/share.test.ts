// The phones' own window for a new task, as far as it can be seen without a phone: what Safari hands over (Page.js), that it's in the program that
// needs it, and that both phones and the page mean the same by "Next week" and by the names they call each other.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { presetDate } from "../../src/data/data";

const IOS = "app/ios/App/", JAVA = "app/android/app/src/main/java/uk/co/kanbo/app/", read = (p: string) => readFileSync(p, "utf8");
const source = read(`${IOS}Share/Page.js`);
/** As Safari does it: the file is run in the page, and the object it leaves behind is asked. */
const handed = (): Record<string, string> => { let got = {}; (new Function(`${source}; return ExtensionPreprocessingJS;`)() as { run(a: { completionFunction(o: object): void }): void }).run({ completionFunction: (o) => { got = o; } }); return got; };

describe("what Safari hands over with a page", () => {
  afterEach(() => { getSelection()?.removeAllRanges(); document.body.innerHTML = ""; document.title = ""; });
  it("its name, its address, and the words that are selected; the page is left as it was", () => {
    document.title = "Shop lamps"; document.body.innerHTML = `<p>Steel</p><p id="one">The brass one, 42 cm</p>`; const before = document.documentElement.outerHTML;
    expect(handed()).toEqual({ title: "Shop lamps", address: location.href, words: "" });
    getSelection()!.selectAllChildren(document.getElementById("one")!);
    expect(handed()).toEqual({ title: "Shop lamps", address: location.href, words: "The brass one, 42 cm" }); expect(document.documentElement.outerHTML).toBe(before);
  });
  it("a page that won't say: an answer all the same, or the window would wait for it; and a whole book isn't carried", () => {
    const real = window.getSelection; window.getSelection = () => { throw new Error("no"); };
    try { expect(handed()).toMatchObject({ words: "" }); } finally { window.getSelection = real; }
    document.body.innerHTML = `<p id="one">${"word ".repeat(5000)}</p>`; getSelection()!.selectAllChildren(document.getElementById("one")!); expect(handed().words).toHaveLength(8000);
  });
  it("it's in the window's own program, under the name that program is told", () => {
    const name = /<key>NSExtensionJavaScriptPreprocessingFile<\/key>\s*<string>(.+?)<\/string>/.exec(read(`${IOS}Share/Info.plist`))?.[1]; expect(name).toBe("Page");
    const project = read(`${IOS}App.xcodeproj/project.pbxproj`), list = /\/\* Share \*\/ = \{\s*isa = PBXNativeTarget;[\s\S]*?buildPhases = \(([\s\S]*?)\);/.exec(project)![1], id = /(\w+) \/\* Resources \*\//.exec(list)![1];
    expect(new RegExp(`${id} /\\* Resources \\*/ = \\{[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`).exec(project)![1]).toContain(`/* ${name}.js in Resources */`);
  });
});

describe("the day and the project", () => {
  it("\"Next week\" is the day Kanbo's own quick dates mean by it, on both phones", () => {
    const away = (k: "today" | "tomorrow" | "nextweek") => Math.round((Date.parse(presetDate(k)) - Date.parse(presetDate("today"))) / 86_400_000), days = [away("today"), away("tomorrow"), away("nextweek")];
    expect(/\[When\.today: (\d+), \.tomorrow: (\d+), \.week: (\d+)\]/.exec(read(`${IOS}Shared/Places.swift`))?.slice(1).map(Number)).toEqual(days);
    expect(/DAYS = \{ NEVER, (\d+), (\d+), (\d+) \}/.exec(read(`${JAVA}Places.java`))?.slice(1).map(Number)).toEqual(days);
    // …and the two name them the same
    const words = Object.fromEntries([...read("app/android/app/src/main/res/values/strings.xml").matchAll(/name="(when_\w+)">(.+?)</g)].map((m) => [m[1], m[2]]));
    for (const w of ["No date", "Today", "Tomorrow", "Next week"]) { expect(Object.values(words)).toContain(w); expect(read(`${IOS}Shared/Places.swift`)).toContain(`"${w}"`); }
  });
  it("the plug-in the page speaks to is there on both, with what it's asked; and a sign-out takes what it keeps", () => {
    const page = read("src/lib/places.ts"), asked = [...page.matchAll(/phone\("Places", "(\w+)"/g)].map((m) => m[1]); expect(asked.sort()).toEqual(["renew", "said"]);
    const swift = read(`${IOS}App/PlacesPlugin.swift`), java = read(`${JAVA}PlacesPlugin.java`);
    expect(swift).toContain(`jsName = "Places"`); expect(java).toContain(`@CapacitorPlugin(name = "Places")`);
    for (const m of asked) { expect(swift).toContain(`#selector(${m}(_:))`); expect(java).toMatch(new RegExp(`@PluginMethod\\s+public void ${m}\\(PluginCall`)); }
    expect(read(`${IOS}App/CapacitorView.swift`)).toContain("registerPluginInstance(PlacesPlugin())"); expect(read(`${JAVA}MainActivity.java`)).toContain("registerPlugin(PlacesPlugin.class)");
    expect(/func leave\(\) \{[\s\S]*?\n    \}/.exec(read(`${IOS}App/Notices.swift`))![0]).toMatch(/Places\.forget\(\)\s+Told\.forget\(\)/); expect(/static void forget\(Context context\) \{[\s\S]*?\n    \}/.exec(read(`${JAVA}Press.java`))![0]).toContain("Places.forget(context)");
  });
});
