// What was shared, written or taken on a phone is never lost, and nobody can read in a picture where it was taken. Neither phone's code can be run
// here, so its plain steps are read from Press.java, Brought.java, Taking.java, KanboPlugin.java and Taking.swift, and run as JavaScript, with a
// pretend phone around them. What needs the whole phone is tried on one (touch-android.mjs, touch-ios).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const java = (f: string) => readFileSync(`app/android/app/src/main/java/uk/co/kanbo/app/${f}.java`, "utf8"), swift = (f: string) => readFileSync(`app/ios/App/${f}.swift`, "utf8");
/** From `head` to the brace that closes it, without the notes. */
function inside(code: string, head: string): string {
  const at = code.indexOf(head), open = code.indexOf("{", at); if (at < 0) throw new Error(`where is: ${head}`);
  for (let i = open, deep = 0; i < code.length; i++) { if (code[i] === "{") deep++; if (code[i] === "}" && --deep === 0) return code.slice(open + 1, i).replace(/(^|\s)\/\/.*$/gm, "$1").trim(); }
  throw new Error(`no end: ${head}`);
}
/** A method of Android's, to be called with `names`. */
function run(code: string, head: string, names: string[], phone: Record<string, unknown> = {}): (...a: any[]) => any {
  const js = inside(code, head).replace(/for \(\w+ (\w+) : new \w+\[\] \{(.*?)\}\)/g, "for (const $1 of [$2])").replace(/for \(\w+ (\w+) : /g, "for (const $1 of ").replace(/catch \([\w |]+ (\w+)\)/g, "catch ($1)")
    .replace(/\((?:long|int|float)\) ?/g, "").replace(/(\d)_?(?=\d{3})/g, "$1").replace(/(\d)L\b/g, "$1").replace(/\b(?:String|boolean|int|long|JSONObject|JSONArray|Answer|Context|ShortcutManager|List<\w+>|File(?:\[\])?) (?=\w+ = )/g, "let ")
    .replace(/new ArrayList<>\(\)/g, "[]").replace(/(?<![\w.])in\(/g, "into(").replace(/!(\w+)\.isEmpty\(\)/g, "($1.length > 0)").replace(/(\w+)\.isEmpty\(\)/g, "($1.length === 0)").replace(/("[^"]*"|\b\w+(?:\.\w+\("\w+"\))?)\.equals\(((?:[^()]|\([^()]*\))*)\)/g, "($1 === ($2))");
  return new Function(...Object.keys(phone), ...names, js).bind(null, ...Object.values(phone));
}
/** What Java's JSONObject does, of a plain object. */
const json = (o: any): any => o && { ...o, optString: (k: string) => String(o[k] ?? ""), optBoolean: (k: string) => o[k] === true, optLong: (k: string) => o[k] ?? 0, has: (k: string) => k in o };
const or = (a: string | null, b: string) => a || b;
const press = java("Press"), FOR_GOOD = [...press.match(/NO_FOR_GOOD = Arrays\.asList\(([\d, ]+)\)/)![1].matchAll(/\d+/g)].map(Number), ada = { key: "one", user: "ada", api: "" };
const into = (words: string, name: string) => { try { return String(JSON.parse(words)[name] ?? ""); } catch { return ""; } };
const isNo = run(press, "static boolean isNo(", ["answer"], { NO_FOR_GOOD: { contains: (n: number) => FOR_GOOD.includes(n) }, into });

/** One turn of Press.Send: what the phone does next, and what has become of the task that's kept here. */
function send(status: number, o: { path?: string; words?: string; tries?: number; files?: number; me?: any; newer?: any; shut?: string; was?: any; full?: boolean } = {}) {
  const path = o.path ?? "/task", did: string[] = [], data: Record<string, string> = { path, body: '{"body":"The large one"}', tag: "t", id: "w1", title: "Call the printer", user: "ada" };
  let me = o.me === undefined ? ada : o.me; const shut = { key: o.shut ?? "" };
  const body = inside(press.slice(press.indexOf("class Send ")), "public Result doWork()");
  const later = inside(press.slice(press.indexOf("class Send ")), "private Result later(");
  const phone = {
    getApplicationContext: () => ({ getString: (a: string, b = "") => a + b }), getInputData: () => ({ getString: (k: string) => data[k] ?? null }), getRunAttemptCount: () => o.tries ?? 0, into, R: { string: { notices_no_reply: "not sent: ", notices_no: "no", notices_no_task: "kept: ", notices_reply_out: "sign in", notices_away: "nobody there" } },
    Notices: { me: () => json(me), or, clear: () => did.push("cleared"), say: (_c: any, _t: string, why: string) => did.push(`told: ${why}`) }, TodayWidget: { refresh: () => {} }, Result: { success: () => "over", retry: () => "again" },
    Brought: { read: () => json({ body: "{}", title: "Call the printer", files: o.files ?? 1, ...o.was }), count: (k: any) => k.files, hand: (_c: any, _i: string, on: boolean) => did.push(on ? "handed" : "waits for Kanbo"), refused: (_c: any, id: string, user: string, title: string, words: string, why: string) => { did.push(o.full ? "no room" : `${id} of ${user}'s kept, to ${title}: ${words}: ${why}`); return !o.full; }, answered: (_c: any, _i: string, task: string | null, why: string | null) => did.push(task === null ? `NO, as "${why}"` : `on ${task}`) },
    Places: { heard: (_c: any, user: string, title: string, answer: string) => { const words = into(answer, "instead"); if (words) did.push(`${user} is told of ${title}: ${words}`); } },
    isNo, ask: () => { did.push("asked"); if (o.newer) me = o.newer; return { status, words: o.words ?? (status >= 400 ? '{"error":"refused","message":"words"}' : '{"id":"task-1","message":"words"}') }; },
  } as Record<string, any>;
  phone.open = run(press, "static boolean open(", ["context", "user"], { Notices: phone.Notices, shut: shut.key });
  phone.shut = (c: any, was: any) => run(press.replace("shut = me.optString", "shut.key = me.optString"), "static boolean shut(", ["context", "me"], { Notices: phone.Notices, shut, Places: { only: (_c: any, user: string) => did.push(user ? `names but ${user}'s gone` : "names gone") }, Meeting: { set: (_c: any, steps: unknown) => steps === null && did.push("meetings gone") }, Ring: { set: (_c: any, steps: unknown) => steps === null && did.push("focus gone") } })(c, was);
  phone.later = run(`x {${later}}`, "x ", ["kept", "id", "reply"], phone);
  return [run(`x {${body}}`, "x ", [], phone)(), ...did].join(", ");
}

describe("what Kanbo answers a phone", () => {
  it("is a no only when it's one for good, and the same ones on both phones", () => {
    const iphone = [...swift("Shared/Device").match(/noForGood: Set<Int> = \[([\d, ]+)\]/)![1].matchAll(/\d+/g)].map(Number);
    expect(iphone).toEqual(FOR_GOOD); expect(FOR_GOOD).toEqual([400, 403, 404, 405, 410, 413, 422]);
    for (const rule of [inside(press, "static boolean isNo("), inside(swift("Shared/Device"), "static func isNo(")]) { expect(rule).toMatch(/409 && .*"blocked"|409 && "blocked"/); expect(rule.match(/\d{3}/g)).toEqual(["409"]); }
  });
  it("Android: 'Still on it', a busy server and nobody there are asked again, and never make a task a no", () => {
    for (const s of [0, 302, 402, 408, 409, 425, 429, 500, 503]) { expect([s, send(s, { words: '{"error":"busy"}' })]).toEqual([s, "again, asked"]); expect([s, send(s, { words: "{}", tries: 20 })]).toEqual([s, "over, asked, waits for Kanbo"]); }
    for (const s of FOR_GOOD) expect([s, send(s)]).toEqual([s, 'over, asked, NO, as "words", told: kept: words']);
    expect(send(422, { files: 0 })).toBe('over, asked, NO, as "words", told: kept: words'); expect(send(422, { words: '{"error":"refused"}' })).toBe('over, asked, NO, as "", told: no');
    for (const was of [{ task: "task-1" }, { no: true }]) expect(send(200, { was })).toBe("over");   // (it was answered while this one waited its turn)
    expect(send(200)).toBe("over, asked, on task-1"); expect(send(200, { words: '{"id":null}' })).toBe("again, asked"); expect(send(200, { words: '{"id":null}', files: 0 })).toBe("over, asked, on ");
    // (it waited, and meanwhile its project was archived: Kanbo says where it went)
    expect(send(200, { words: '{"id":"task-1","instead":"It is in Personal."}' })).toBe("over, asked, on task-1, ada is told of Call the printer: It is in Personal.");
  });
  it("a no that isn't Kanbo's own is none: while this part of it isn't in, or is being renewed, 404 comes from where it runs", () => {
    const gone = '{"code":"NOT_FOUND","message":"Requested function was not found"}';
    for (const words of [gone, "<html>Not found</html>", "{}", '{"error":null}', '{"error":""}']) { expect([words, send(404, { words })]).toEqual([words, "again, asked"]); expect([words, send(404, { words, path: "/task/1/reply" })]).toEqual([words, "again, asked"]); }
    expect(send(404, { words: gone, tries: 20 })).toBe("over, asked, waits for Kanbo");
    expect(inside(swift("Shared/Device"), "static func isNo(")).toMatch(/^guard let error = said\["error"\] as\? String, !error\.isEmpty else \{ return false \}/);
  });
  it("Android: a key that Kanbo doesn't know leaves a task as it is, and isn't tried twice", () => {
    expect(send(401)).toBe("over, asked, names gone, meetings gone, focus gone, waits for Kanbo"); expect(send(401, { files: 0 })).toBe("over, asked, names gone, meetings gone, focus gone, waits for Kanbo");
    expect(send(401, { newer: { ...ada, key: "two" } })).toBe("again, asked");
    expect(send(200, { shut: "one" })).toBe("over, waits for Kanbo"); expect(send(200, { me: null })).toBe("over, waits for Kanbo"); expect(send(200, { me: { ...ada, user: "leo" } })).toBe("over, waits for Kanbo");
    const asks = (shut: string, it: any, me: any = ada) => { let n = 0; run(java("Brought"), "static synchronized void adopt(", ["context", "it"], { System: { currentTimeMillis: Date.now }, Press: { open: run(press, "static boolean open(", ["context", "user"], { Notices: { me: () => json(me) }, shut }), sendTask: () => n++ } })(null, json({ user: "ada", made: 1, ...it })); return n; };
    expect(asks("", {})).toBe(1); expect(asks("two", {})).toBe(1);
    // (handed over, and a day later still nothing: Kanbo may have been closed before the phone had written that down. And a clock that was put back)
    expect([asks("", { handed: Date.now() - 86_500_000 }), asks("", { handed: Date.now() + 9e8 }), asks("", { handed: 0 })]).toEqual([1, 1, 1]);
    expect(inside(press, "static boolean send(")).toMatch(/if \("\/task"\.equals\(path\)\) WorkManager\.getInstance\(context\)\.enqueueUniqueWork\("add-" \+ id, ExistingWorkPolicy\.KEEP, send\.build\(\)\);/);
    expect([asks("one", {}), asks("", {}, null), asks("", { handed: Date.now() - 80_000_000 }), asks("", { no: true }), asks("", { task: "t" }), asks("", { made: Date.now() })]).toEqual([0, 0, 0, 0, 0, 0]);
  });
  it("Android: a reply waits for whoever wrote it, and is told back word for word when it can't be sent", () => {
    const path = "/task/1/reply";
    expect(send(401, { path })).toBe("again, asked, names gone, meetings gone, focus gone, told: sign in"); expect(send(200, { path, me: null })).toBe("again");
    // (Kanbo won't have it: too long, or there's nothing to answer any more. The phone keeps the words, a notice would show only the beginning)
    for (const s of FOR_GOOD) expect(send(s, { path })).toBe("over, asked, w1 of ada's kept, to Call the printer: The large one: words, told: kept: words"); expect(send(0, { path, words: "", tries: 20 })).toBe("over, asked, w1 of ada's kept, to Call the printer: The large one: nobody there, told: kept: nobody there");
    expect(send(413, { path, full: true })).toBe("over, asked, no room, told: not sent: The large one");
    expect(send(200, { path })).toBe("over, asked, cleared");
    expect(press).toMatch(/addTag\(path\.endsWith\("\/reply"\) \? REPLY : ALL\)/); expect(inside(press, "static void forget(")).not.toContain("REPLY");
  });
  it("Android: a reply that's longer than the phone can hand over is kept as well, with the reason; the page is told that it's a reply", () => {
    const take = inside(press, "private static void take("); expect(take).toMatch(/if \("reply"\.equals\(what\) && Brought\.refused\(context, UUID\.randomUUID\(\)\.toString\(\), said\.getString\("user"\), title, body\.optString\("body"\), context\.getString\(R\.string\.notices_long\)\)\) why = context\.getString\(R\.string\.notices_no_task, context\.getString\(R\.string\.notices_long\)\);/);
    const kept: any[] = [], jo = () => { const o: any = {}, it = { raw: o, put: (k: string, v: any) => { o[k] = v; return it; }, toString: () => JSON.stringify(o) }; return it; }; let there = true, room = true, told = 0;
    const refused = run(java("Brought").replace(/BroughtPlugin open/g, "let open").replace(/synchronized \(Brought\.class\) \{/g, "{"), "static boolean refused(", ["context", "id", "user", "title", "words", "why"], { JSONObject: function () { return jo(); }, JSONArray: function () { return []; }, System: { currentTimeMillis: () => 5000 }, begin: () => there, keep: (_c: any, it: any) => { if (room) kept.push(it.raw); return room; }, drop: () => kept.push("dropped"), page: { get: () => ({ ready: () => told++ }) } });
    expect(refused(null, "w1", "ada", "Tom commented", "The large one", "Too long.")).toBe(true); expect([...kept, told]).toEqual([{ id: "w1", user: "ada", title: "Tom commented", body: '{"body":"The large one"}', made: 5000, files: [], sent: 0, no: true, why: "Too long.", reply: true }, 1]);
    room = false; expect(refused(null, "w1", "ada", "T", "w", "y")).toBe(false); expect(kept.slice(1)).toEqual(["dropped"]); there = false; expect(refused(null, "w1", "ada", "T", "w", "y")).toBe(false); expect(told).toBe(1);
    expect(inside(java("BroughtPlugin"), "public void list(")).toMatch(/if \(it\.optBoolean\("reply"\)\) said\.put\("reply", true\)\.put\("words", Press\.in\(body, "body"\)\);/);
  });
  it("Android: the window keeps the words before it asks, and only a no takes them out again", () => {
    const add = inside(java("Capture"), "private void add(JSONObject me)");
    expect(add.indexOf("Brought.keep(")).toBeGreaterThan(0); expect(add.indexOf("Brought.keep(")).toBeLessThan(add.indexOf("Press.ask("));
    expect(add).toMatch(/if \(!in && !no && \(stays \|\|/); expect(add).not.toMatch(/answer\.status == (?!401)\d/); expect(add.indexOf("!in && !no")).toBeLessThan(add.indexOf("Brought.unkeep("));
    expect(inside(java("BroughtPlugin"), "public void list(")).toMatch(/adopt\(getContext\(\), it\);\s*boolean no = it\.optBoolean\("no"\);\s*if \(!no && !it\.has\("task"\)\) tasks\+\+;\s*if \(!no && Brought\.count\(it\) == 0\) continue;/);
    expect(add).toMatch(/\} else if \(isFinishing\(\) \|\| isDestroyed\(\)\) \{[^}]*Brought\.answered\(kanbo, id, null, why\);/);
  });
  /** What's kept on an Android phone (Brought.java), with its own methods around it. */
  const shelf = (items: Record<string, any>) => {
    const jo = (o: any): any => ({ ...json(o), put: (k: string, v: any) => { if (v === null) delete o[k]; else o[k] = v; return jo(o); }, optJSONArray: (k: string) => o[k] && ja(o[k]), raw: o });
    const ja = (all: any[]) => ({ length: () => all.length, optJSONObject: (i: number) => jo(all[i]), raw: all }), gone: string[] = [], code = java("Brought").replace(/synchronized \(Brought\.class\) \{/g, "{").replace("BroughtPlugin open", "let open");
    const phone: Record<string, any> = { JSONArray: function () { return ja([]); }, System: { currentTimeMillis: () => 5000 }, page: { get: () => null }, read: (_: any, id: string) => items[id] && jo(structuredClone(items[id])),
      keep: (_: any, it: any) => { items[it.raw.id] = JSON.parse(JSON.stringify(it.raw, (_k, v) => v?.raw ?? v)); return true; }, drop: (_: any, id: string) => { delete items[id]; }, count: (it: any) => it.raw.files.length, file: (_: any, id: string, one: string) => `${id}/${one}`, remove: (f: string) => gone.push(f) };
    return { gone, answered: run(code, "static void answered(", ["context", "id", "task", "why"], phone), letGo: run(code, "static synchronized void letGo(", ["context", "id"], phone), hand: run(code, "static synchronized void hand(", ["context", "id", "handed"], phone) };
  };
  it("Android: a task that Kanbo won't have stays, with its words and the reason; one that's in, with nothing to put on it, goes", () => {
    const items: Record<string, any> = { a: { id: "a", body: "words", files: [] }, b: { id: "b", body: "words", files: [{ id: "f" }] } }, s = shelf(items);
    s.hand(null, "a", true); expect(items.a.handed).toBe(5000); s.hand(null, "a", false); expect(items.a.handed).toBe(0);
    s.answered(null, "a", null, "Too long."); s.answered(null, "b", null, "Too long."); expect(items).toMatchObject({ a: { body: "words", no: true, why: "Too long." }, b: { no: true, files: [{ id: "f" }] } });
    items.c = { id: "c", files: [] }; items.d = { id: "d", files: [{ id: "f" }] }; s.answered(null, "c", "task-1", null); s.answered(null, "d", "task-2", null); expect([items.c, items.d.task]).toEqual([undefined, "task-2"]);
  });
  it("signing out and letting the pictures go: what they wrote stays until it's in Kanbo; only with the account does all of it go, on both", () => {
    const items: Record<string, any> = { a: { id: "a", body: "words", files: [{ id: "f" }, { id: "g" }] }, b: { id: "b", body: "words", no: true, files: [{ id: "h" }] }, c: { id: "c", task: "task-1", files: [{ id: "i" }] } }, s = shelf(items);
    for (const id of ["a", "b", "c"]) s.letGo(null, id); expect(items).toEqual({ a: { id: "a", body: "words", files: [] }, b: { id: "b", body: "words", no: true, files: [] } }); expect(s.gone).toEqual(["a/f", "a/g", "b/h"]);
    const android = inside(java("BroughtPlugin"), "public void forget("), iphone = inside(swift("App/BroughtPlugin"), "@objc func forget(");
    expect(android).toMatch(/if \(all\) Press\.forgetAll\(getContext\(\), user\);/); expect(android).toMatch(/if \(all\) Brought\.drop\([^;]+;\s*else if \(Brought\.count\(it\) > 0\) Brought\.letGo\(/); expect(inside(press, "static void forgetAll(")).toContain("cancelAllWorkByTag(OF + user)"); expect(press).toContain(".addTag(OF + user)");
    expect(iphone).toContain("if all { Brought.drop(it.wish.id) } else { it.letGo() }"); expect(iphone).toContain("if all { Left.forget(user); Waiting.forget(user) }");
    const go = inside(swift("Shared/Brought"), "func letGo()"); expect(go).toMatch(/^if task != nil \{ return Brought\.drop\(wish\.id\) \}/); expect(go.indexOf("bare.keep()")).toBeLessThan(go.indexOf("removeItem"));
  });
  it("iPhone: what waits is never let go of before it's written down in the other place, and what Kanbo won't have is kept first", () => {
    expect(inside(swift("Shared/Wish"), "static func hand(to keep: (Wish) -> Bool)")).toBe("for wish in all where keep(wish) { drop(wish.id) }");
    const notices = swift("App/Notices"); expect(inside(notices, "static func keep(_ wishes")).toMatch(/data\.write\([^)]*\]\)\) != nil else \{ return false \}/); expect(notices).not.toMatch(/^\s*Waiting\.add\(/m); expect(swift("App/Siri")).not.toMatch(/^\s*Waiting\.add\(/m);
    expect(inside(notices, "private func send(_ wish")).toMatch(/guard Me\.kept\?\.user == wish\.user, Brought\.refused\(wish, why\) else \{ return ended\(\.later\) \}/);
    expect(inside(notices, "func sendWaiting()")).toContain("(Waiting.all + Left.all).first(where:"); expect(swift("App/Siri")).toContain("case .no(let why): return Brought.refused(wish, why) ?");
  });
  it("once Add has been pressed, the window that's closed takes nothing back, on both", () => {
    const share = swift("Share/Share"), no = share.slice(share.indexOf("case .no(let no):")); expect(share).toContain("{ gone.yes = busy; leave(busy) }"); expect(no.indexOf("if gone.yes { return }")).toBeGreaterThan(0); expect(no.indexOf("if gone.yes { return }")).toBeLessThan(no.indexOf("Left.drop("));
    expect(inside(java("Capture"), "protected void onDestroy()")).toContain("if (isFinishing() && !kept) Brought.drop(this, id);");
  });
  it("iPhone: a reply that Kanbo won't have is kept as well, and the page is told that it's a reply", () => {
    expect(inside(swift("App/Notices"), "private func send(_ wish")).toMatch(/if wish\.path == "\/task" \|\| wish\.path\.hasSuffix\("\/reply"\) \{\s*let why = [^\n]*\s*guard Me\.kept/);
    const list = inside(swift("App/BroughtPlugin"), "@objc func list("); expect(list).toContain('said["reply"] = it.wish.path.hasSuffix("/reply")'); expect(list).toContain('it.wish.body["text"] ?? it.wish.body["title"] ?? it.wish.body["body"]');
  });
  it("iPhone: the same", () => {
    const notices = swift("App/Notices"), sent = inside(notices, "private func send(_ wish"), order = ["status == 0 { return ended(.nobody)", "return ended(.out)", "Brought.answered(wish.id, task)", "guard Door.isNo(status, said) else { return ended(.later) }", "Brought.refused(wish, why)"].map((s) => sent.indexOf(s));
    expect(order).toEqual([...order].sort((a, b) => a - b)); expect(order[0]).toBeGreaterThan(0); expect(sent.match(/Brought\.refused\(/g)).toHaveLength(1);
    expect(sent).toContain("self.shut = me.key"); expect(inside(notices, "func sendWaiting()")).toContain("me.key != shut else { return }"); expect(inside(notices, "func leave()")).toContain('Waiting.all.filter { $0.path == "/task" || $0.body["body"] != nil }');
    expect(inside(swift("App/KanboPlugin"), 'call.getString("key") == "kanbo-phone"')).toContain("sendWaiting()");
    const ask = inside(swift("Shared/Device"), "static func ask("), share = inside(swift("Share/Share"), "private func add() async");
    expect(ask).toMatch(/status == 401 \{[\s\S]*return \.out/); expect(ask).toMatch(/return isNo\(status, said\) \? \.no\(.*: \.nobody$/);
    expect(share.indexOf("Left.leave(wish)")).toBeGreaterThan(0); expect(share.indexOf("Left.leave(wish)")).toBeLessThan(share.indexOf("Door.ask(")); expect(share.match(/with\.unkeep\(\)/g)).toHaveLength(1);
    expect(share.slice(share.indexOf("case .out:"))).not.toMatch(/unkeep|Left\.drop/); expect(swift("App/Siri")).toMatch(/case \.out:\s*guard Waiting\.add\(wish\) else/);
  });
  it("whatever a phone asks for can be told twice: the widgets' ticks too", () => {
    expect(inside(swift("Shared/Device"), "static func ask(")).toContain('if method == "POST" { ask.setValue(id ?? UUID().uuidString, forHTTPHeaderField: "Idempotency-Key") }');
    expect(swift("Widgets/Today")).toMatch(/Door\.ask\(me, "\/task\/[^\n]+"POST"/); for (const f of ["Widgets/Today", "App/Siri", "Share/Share"]) expect(swift(f)).not.toContain("URLRequest(");
    expect(java("TodayWidget")).toMatch(/"\/reopen" : "\/done"\), body, UUID\.randomUUID\(\)/);
  });
});

describe("a picture that's shared", () => {
  const taking = java("Taking"), part = run(taking, "static int part(", ["wide", "high"], { MOST: Number(taking.match(/MOST = ([\d_]+)/)![1].replaceAll("_", "")), Math });
  const rule = inside(swift("Share/Taking"), "static func asked(").replace(/\blet /g, "var ").replace(/\b(if|while) (.+?) \{/g, "$1 ($2) {"), most = Number(swift("Share/Taking").match(/static let most = ([\d_]+)/)![1].replaceAll("_", ""));
  const asked = (wide: number, high: number, kind = "jpeg"): number => Math.trunc(new Function("wide", "high", "jpeg", "heic", "most", "longest", "max", "min", rule)(wide, high, kind === "jpeg", kind === "heic", most, 2048, Math.max, Math.min));
  /** How many dots its shorter side has in the end. */
  const iphone = (w: number, h: number, kind?: string) => { const a = asked(w, h, kind), long = Math.max(w, h); return Math.round(Math.min(w, h) * (a && a < long ? a / long : 1)); };
  const android = (w: number, h: number) => { const p = part(w, h), long = Math.max(w, h); return Math.round(Math.min(w, h) * (p ? 1 / p : Math.min(1, 2048 / long))); };
  it("iPhone: is asked for at a half or a quarter, which takes the phone a third of the memory", () => {
    expect([asked(4032, 3024), asked(3000, 4000), asked(8064, 6048)]).toEqual([2016, 2000, 2016]); expect(asked(4032, 3024, "png")).toBe(2015); expect(asked(8064, 6048, "heic")).toBe(2048); expect(asked(1600, 1200)).toBe(2048);
    for (let w = 300; w < 13_000; w += 137) for (let h = w; h <= w * 2.5; h += 211) for (const kind of ["jpeg", "png"]) {
      const a = asked(w, h, kind), less = kind === "png" ? 1 : 0; let p = 1; while (p < 8 && Math.trunc(h / (p * 2)) - less >= a) p *= 2;
      if (a > 2048 || (w * h) / (p * p) > most * 1.02 && p < 8 || (h > 2048 && a < 1020)) expect.fail(`${w} x ${h} ${kind}: asked for ${a}`);
    }
  });
  it("a long one can still be read, and comes out as wide on both", () => {
    for (const [w, h] of [[1290, 20_000], [1080, 12_000], [1206, 9000], [1170, 4000], [640, 8000], [16_000, 3800], [1440, 3900]]) { expect([w, h, iphone(w, h), iphone(w, h, "png")]).toEqual([w, h, android(w, h), expect.closeTo(android(w, h), -0.5)]); expect(android(w, h)).toBeGreaterThanOrEqual(Math.min(w, h, 900)); }
    for (let short = 200; short < 4000; short += 61) for (let long = Math.ceil(short * 2.51); long < 24_000; long += 701) for (const kind of ["jpeg", "png", "heic"]) {
      if (iphone(short, long, kind) < Math.min(short, 899)) expect.fail(`${short} x ${long} ${kind}: ${iphone(short, long, kind)}`);
      if (short * long <= 30_000_000 && android(short, long) < Math.min(short, 899)) expect.fail(`${short} x ${long}: ${android(short, long)}`);
    }
    expect([part(4032, 3024), part(2796, 1290)]).toEqual([0, 0]);
  });
  it("is known for one when the other app doesn't say so", () => {
    const type = (says: string | null, name: string, looks: string | null, said: string | null = null) => run(taking, "private static String type(", ["from", "at", "said"], {
      Notices: { or }, Locale: {}, vague: run(taking, "private static boolean vague(", ["type"]), looksLike: () => looks, MimeTypeMap: { getSingleton: () => ({ getMimeTypeFromExtension: (e: string) => ({ jpg: "image/jpeg", pdf: "application/pdf" })[e] ?? null }) },
    })({ getType: () => says }, { getLastPathSegment: () => name }, said);
    // (Java's own names for two things JavaScript calls otherwise)
    Object.assign(String.prototype, { contains(this: string, s: string) { return this.includes(s); } }); const lower = String.prototype.toLowerCase; String.prototype.toLowerCase = function () { return lower.call(this); };
    try {
      for (const says of [null, "application/octet-stream", "binary/octet-stream", "*/*"]) { expect(type(says, "1234", "image/jpeg")).toBe("image/jpeg"); expect(type(says, "1234", null, "image/heic")).toBe("image/heic"); expect(type(says, "1234", null, "application/pdf")).toBe("application/pdf"); expect(type(says, "plan.pdf", null)).toBe("application/pdf"); }
      expect(type(null, "1234", null)).toBe("application/octet-stream"); expect(type("application/octet-stream", "1", null, "*/*")).toBe("application/octet-stream"); expect(type("application/zip", "1", "image/png", "image/png")).toBe("application/zip"); expect(type("image/*", "1", null)).toBe("image/*");
    } finally { delete (String.prototype as any).contains; String.prototype.toLowerCase = lower; }
    const file = inside(swift("Share/Taking"), "func file(_ to: URL)"); expect(file.indexOf("if Picture.isOne(from) { return try Picture.smaller(")).toBeGreaterThan(0); expect(file.indexOf("Picture.isOne(")).toBeLessThan(file.indexOf("copyItem("));
  });
  it("iPhone: what's copied as it is leaves everything behind but the picture", () => {
    const bare = swift("Share/Taking"), kept = [...bare.match(/png: Set<String> = \[(.*?)\]/)![1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    expect(kept.filter((k) => !["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT"].includes(k))).toEqual([]); expect(kept).toContain("IDAT");
    const jpegs = inside(bare, "private static func jpegs("); expect(jpegs).toMatch(/case 0xE0\.\.\.0xEF, 0xFE: break\s+default:/); expect(jpegs.match(/case 0xE\w where says\("[^"]+"\)/g)).toEqual(['case 0xE0 where says("JFIF\\0")', 'case 0xE2 where says("ICC_PROFILE\\0")']); expect(bare).not.toContain("CGImageDestinationCopyImageSource(");
  });
});

describe("Android: the camera's own photos", () => {
  it("go when Kanbo starts, an hour later, and all of them with a sign-out", () => {
    const now = 1e12, file = (age: number, is = true) => { const f = { gone: false, isFile: () => is, lastModified: () => now - age, delete: () => { f.gone = true; } }; return f; }, all = [file(7_200_000), file(60_000), file(9e9, false)], left = () => all.map((f) => !f.gone);
    const photos = run(java("KanboPlugin"), "static void photos(", ["context", "before"], { Environment: {} }), phone = { getExternalFilesDir: () => ({ listFiles: () => all }) };
    photos(phone, now - 3_600_000); expect(left()).toEqual([false, true, true]); photos(phone, 2 ** 53); expect(left()).toEqual([false, false, true]); photos({ getExternalFilesDir: () => null }, now); photos({ getExternalFilesDir: () => ({ listFiles: () => null }) }, now);
    expect(inside(java("MainActivity"), "protected void onCreate(")).toContain("new Thread(() -> KanboPlugin.photos(kanbo, System.currentTimeMillis() - 3_600_000)).start();"); expect(inside(java("KanboPlugin"), "public void leave(")).toContain("photos(getContext(), Long.MAX_VALUE);");
  });
});

describe("“Scan a card” under Kanbo's icon", () => {
  /** An Android phone: what it shows on a long press, and what becomes of "Scan a card" put on the Home Screen by itself. */
  const android = (broken = false) => {
    const words = { offer_scan_gone: "why" } as Record<string, string>, phone = { list: [] as any[], pinned: "works", taken: true };
    const its = { getDynamicShortcuts: () => phone.list.map((x) => ({ getId: () => x.id })), enableShortcuts: (ids: string[]) => { if (ids.includes("scan")) phone.pinned = "works"; },
      disableShortcuts: (ids: string[], why: string) => { phone.list = phone.list.filter((x) => !ids.includes(x.id)); if (ids.includes("scan")) phone.pinned = why; }, setDynamicShortcuts: (all: any[]) => { if (phone.taken) phone.list = all.slice(); return phone.taken; } };
    const kanbo = { getSystemService: () => { if (broken) throw new Error("not here"); return its; }, getString: (w: string) => words[w] };
    const offer = run(java("MainActivity").replace(/all\.add\(/g, "all.push("), "static synchronized boolean offer(", ["kanbo", "scan"], { ShortcutManager: { class: 0 }, Collections: { singletonList: (x: string) => [x] },
      R: { string: { offer_scan_gone: "offer_scan_gone" }, mipmap: {} }, page: (_: unknown, place: number, id: string, path: string) => ({ place, id, path }) });
    return { phone, offer: (scan: boolean | null): boolean => offer(kanbo, scan), ids: () => phone.list.map((x) => x.id).join(" ") };
  };
  it("Android: not before the page has said so; then also after Kanbo was closed; and away again with a no", () => {
    const { phone, offer, ids } = android();
    expect(offer(null)).toBe(true); expect(ids()).toBe("new inbox search"); offer(null); expect(ids()).toBe("new inbox search");
    expect(offer(true)).toBe(true); expect(phone.list).toEqual([{ place: 0, id: "new", path: "/?new=1" }, { place: 1, id: "scan", path: "/crm?scan=1" }, { place: 2, id: "inbox", path: "/inbox" }, { place: 3, id: "search", path: "/search" }]); expect(phone.pinned).toBe("works");
    offer(null); expect(ids()).toBe("new scan inbox search"); offer(false); expect(ids()).toBe("new inbox search"); offer(null); expect(ids()).toBe("new inbox search");
  });
  it("Android: one that was put on the Home Screen says why it does nothing, and works again with a yes", () => {
    const { phone, offer } = android(); offer(true); offer(false); expect(phone.pinned).toBe("why"); offer(null); expect(phone.pinned).toBe("why"); offer(true); expect(phone.pinned).toBe("works");
    expect(readFileSync("app/android/app/src/main/res/values/strings.xml", "utf8")).toMatch(/name="offer_scan_gone">[^<]+</);
  });
  it("Android: a phone that won't take it, or has none of this, is a no to the page, which says it again", () => {
    const { phone, offer } = android(); phone.taken = false; expect(offer(true)).toBe(false); expect(android(true).offer(false)).toBe(false);
    const scan = run(java("KanboPlugin").replaceAll("Boolean.TRUE.", "TRUE."), "public void scan(", ["call"], { getContext: () => ({ getApplicationContext: () => "kanbo" }), TRUE: true, MainActivity: { offer: (_: string, open: boolean) => { said.push(open); return takes; } } }), said: boolean[] = []; let takes = true;
    const call = (open?: boolean) => { let how = ""; scan({ getBoolean: (name: string, or: boolean) => name === "open" ? open ?? or : or, resolve: () => { how = "done"; }, reject: () => { how = "no"; } }); return how; };
    expect([call(true), call(false), call()]).toEqual(["done", "done", "done"]); expect(said).toEqual([true, false, false]); takes = false; expect(call(true)).toBe("no");
    expect(java("KanboPlugin")).toContain("@PluginMethod\n    public void scan(");   // (without it the page's call goes nowhere)
    expect(inside(java("MainActivity"), "protected void onCreate(")).toContain("new Thread(() -> offer(kanbo, null)).start();");
  });
  it("iPhone: the other three are there from the start, in their order; this one comes and goes, and leads where it did", () => {
    const list = swift("App/KanboPlugin"), plist = readFileSync("app/ios/App/App/Info.plist", "utf8").replace(/^[\s\S]*<key>UIApplicationShortcutItems<\/key>/, "").replace(/<\/array>[\s\S]*$/, "");
    expect([...plist.matchAll(/ItemType<\/key>\s*<string>(.+?)</g)].map((m) => m[1])).toEqual(["/?new=1", "/inbox", "/search"]);
    const scan = inside(list, "@objc func scan("); expect(scan).toContain('let open = call.getBool("open") == true'); expect(scan).toContain('UIApplication.shared.shortcutItems = open ? [UIApplicationShortcutItem(type: "/crm?scan=1", localizedTitle: "Scan a card",'); expect(scan).toMatch(/: \[\]\s+call\.resolve/); expect(scan.indexOf("DispatchQueue.main.async")).toBeLessThan(scan.indexOf("shortcutItems")); expect(list).toContain("CAPPluginMethod(#selector(scan(_:)))");
    const scene = swift("App/SceneDelegate"); expect(inside(scene, "willConnectTo session")).toContain("connectionOptions.shortcutItem { open(asked) }"); expect(inside(scene, "performActionFor shortcutItem")).toContain("open(shortcutItem)");
  });
});
