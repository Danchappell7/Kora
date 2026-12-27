import { beforeEach, describe, expect, it } from "vitest";
import type { Id } from "../../../../supabase/functions/_shared/crm/types";
import { toError } from "../../data/remoteRows";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { activityLookups, activityProblems, checkActivity, guessActivity, plainText, readDone, runActivity, type ActivityEnv, type ActivityKindOf, type ActivityOptions } from "./activity";
import { byHeader, draftOf, planFor, printOf, readPlan } from "./drafts";
import { ImportControl, lookupOf, type FileTable, type Lookup } from "./engine";

let crm: TestCrm;
const table = (headers: string[], ...rows: string[][]): FileTable => ({ name: "t.csv", headers, rows });
const NOW = new Date("2026-06-15T12:00:00Z");
const env = (more: Partial<ActivityEnv> = {}): ActivityEnv => { const b = crm.backend.bootSync(crm.workspaceId); return { objects: b.objects.filter((o) => o.enabled), attrsOf: (id) => b.attributes.filter((a) => a.objectId === id && !a.archived), members: b.members.filter((m) => m.role !== "guest"), me: b.me.id, tz: "Europe/London", mayName: true, ...more }; };
async function checked(kind: ActivityKindOf, t: FileTable, o: Partial<ActivityOptions> = {}, e = env()) {
  const columns = guessActivity(t, kind, e), options: ActivityOptions = { missing: "keep", assignee: e.me, names: true, ...o }, known = new Map<Id, Lookup>();
  for (const [id, by] of activityLookups(columns, e)) known.set(id, lookupOf(await crm.backend.records(id), [...by]));
  return { columns, options, e, result: await checkActivity(t, columns, kind, options, known, e, { now: NOW }) };
}
beforeEach(() => { crm = makeTestCrm(); });

describe("notes from another CRM", () => {
  it("knows HubSpot's and Pipedrive's columns", () => {
    const at = (kind: ActivityKindOf, ...h: string[]) => guessActivity(table(h, h.map((x) => (/email/i.test(x) ? "a@b.test" : /date|time|added/i.test(x) ? "2024-03-01 10:00" : "words"))), kind, env()).map((c) => (c.target.kind === "field" ? c.target.field : c.target.kind === "record" ? "record" : "skip"));
    expect(at("notes", "Note body", "Create date", "Activity assigned to", "Associated contact email", "Associated company")).toEqual(["text", "at", "author", "record", "record"]);
    expect(at("notes", "Content", "Add time", "User", "Person", "Organization")).toEqual(["text", "at", "author", "record", "record"]);
    expect(at("tasks", "Task title", "Due date", "Task status", "Assigned to", "Associated deal")).toEqual(["title", "due", "done", "assignee", "record"]);
    expect(at("tasks", "Subject", "Due date", "Done", "Assigned to user", "Deal")).toEqual(["title", "due", "done", "assignee", "record"]);
  });
  it("finds the record, keeps the date and who wrote it, and turns a web page into words", async () => {
    const [who] = await crm.backend.records(crm.object("people").id), mail = (who.values[crm.attr("people", "email_addresses").id] as string[])[0], mate = env().members.find((m) => m.id !== env().me)!;
    const { result } = await checked("notes", table(["Contact email", "Note body", "Created at", "Created by"], [mail.toUpperCase(), "<p>Rang &amp; spoke</p><p>Likes tea</p>", "3 Apr 2024", mate.name]));
    expect(result.rows[0]).toMatchObject({ outcome: "create", records: [who.id], text: "Rang & spoke\nLikes tea", title: "Rang & spoke", author: mate.id, problems: [] });
    expect(result.rows[0].at?.slice(0, 10)).toBe("2024-04-03");
  });
  it("leaves out what has no record or no words, and says why", async () => {
    const { result } = await checked("notes", table(["Company", "Note"], ["Nobody Ltd", "Hello"], ["", "Hello"], [(await crm.backend.records(crm.object("companies").id))[0].name, ""]));
    expect(result.counts).toMatchObject({ create: 0, problem: 3 });
    expect(result.rows.map((r) => r.problems[0].message)).toEqual(["No company here is called “Nobody Ltd”", "This row doesn't say who or what the note is about", "There's nothing written in this row"]);
  });
  it("only an admin brings notes in under someone else's name; the name is kept either way", async () => {
    const [co] = await crm.backend.records(crm.object("companies").id), mate = env().members.find((m) => m.id !== env().me)!, t = table(["Company", "Note", "Author"], [co.name, "Hello", mate.name], [co.name, "Hello", "Old Colleague"]);
    const boss = (await checked("notes", t)).result.rows, not = (await checked("notes", t, {}, env({ mayName: false }))).result;
    expect(boss.map((r) => [r.author, r.byline])).toEqual([[mate.id, ""], [null, "Old Colleague"]]);
    expect(not.rows.map((r) => [r.author, r.byline])).toEqual([[null, mate.name], [null, "Old Colleague"]]);
  });
  it("a date to come, or one that can't be read, is today's, and says so", async () => {
    const [co] = await crm.backend.records(crm.object("companies").id);
    const { result } = await checked("notes", table(["Company", "Note", "Date"], [co.name, "A", "2031-01-01"], [co.name, "B", "2020-01-01"]));
    expect(result.rows.map((r) => [r.at === null, r.problems.length, r.outcome])).toEqual([[true, 1, "create"], [false, 0, "create"]]);
  });
  it("finds records by the ID they had before", async () => {
    const o = crm.object("companies").id, [old] = await crm.backend.saveAttribute({ objectId: o, title: "HubSpot ID", type: "text", config: {}, multi: false }).then((r) => [Array.isArray(r) ? r[0] : r]);
    const [co] = await crm.backend.records(o);
    await crm.backend.saveRecords(o, [{ id: co.id, values: { [old.id]: "90071" } }]);
    crm.backend.bootSync(crm.workspaceId);
    const { columns, result } = await checked("notes", table(["Associated company ID", "Note body"], ["90071", "Hello"]));
    expect(columns[0].target).toEqual({ kind: "record", objectId: o, by: old.id });
    expect(result.rows[0].records).toEqual([co.id]);
  });
});

describe("tasks from another CRM", () => {
  it("come in done or open, for the right person, on every record they name", async () => {
    const [co] = await crm.backend.records(crm.object("companies").id), [who] = await crm.backend.records(crm.object("people").id), mate = env().members.find((m) => m.id !== env().me)!;
    const { result } = await checked("tasks", table(["Task", "Due date", "Status", "Assigned to", "Company", "Contact"], ["Ring", "01/02/2026", "Completed", mate.email, co.name, who.name], ["Post", "", "Not started", "", "Nobody Ltd", ""]));
    expect(result.rows[0]).toMatchObject({ title: "Ring", due: "2026-02-01", done: true, assignee: mate.id });
    expect(new Set(result.rows[0].records)).toEqual(new Set([co.id, who.id]));
    expect(result.rows[1]).toMatchObject({ outcome: "create", done: false, assignee: env().me, records: [] });
    expect(result.counts.loose).toBe(1);
    expect((await checked("tasks", table(["Task", "Company"], ["Post", "Nobody Ltd"]), { missing: "leave" })).result.counts).toMatchObject({ create: 0, problem: 1 });
  });
  it("reads the many ways of saying done", () => {
    expect(["Completed", "DONE", "yes", "2024-01-02", "Closed"].map(readDone)).toEqual([true, true, true, true, true]);
    expect(["Not started", "In progress", "to do", "No", "Waiting", "incomplete"].map(readDone)).toEqual([false, false, false, false, false, false]);
    expect(readDone("hmm")).toBeNull();
  });
  it("needs to know what the task is; a note needs its record too", () => {
    expect(activityProblems([], "tasks")).toHaveLength(1);
    expect(activityProblems([], "notes")).toHaveLength(2);
  });
});

describe("a backup's tasks", () => {
  it("find every record they were on again, by ID", async () => {
    const [a, b] = await crm.backend.records(crm.object("companies").id), t = table(["Task", "Done", "Records", "Record IDs"], ["Ring them", "No", `${a.name}; ${b.name}`, `${a.id}; ${b.id}`], ["No record", "Yes", "", ""]);
    const { columns, result } = await checked("tasks", t);
    expect(columns[3].target).toMatchObject({ kind: "record", by: "$record_id" });
    expect(result.rows.map((r) => r.records)).toEqual([[a.id, b.id], []]);
  });
});

describe("IDs from the last CRM", () => {
  it("find the records that kept them, and say so when two did", async () => {
    const [p] = await crm.backend.records(crm.object("people").id), [c] = await crm.backend.records(crm.object("companies").id);
    for (const [r, slug] of [[p, "people"], [c, "companies"]] as const) { const [a] = await crm.backend.saveAttribute({ objectId: crm.object(slug).id, title: "Old record ID", type: "text" }); await crm.backend.saveRecords(r.objectId, [{ id: r.id, values: { [a.id]: "77" } }]); if (slug === "people") {
      const { columns, result } = await checked("notes", table(["Record ID", "Note body"], ["77", "Rang them"], ["78", "Who?"]));
      expect(columns[0].target).toEqual({ kind: "record", objectId: null, by: "$record_id" });
      expect(result.rows.map((x) => x.records)).toEqual([[p.id], []]);
    } }
    const { result } = await checked("notes", table(["Record ID", "Note body"], ["77", "Rang them"]));
    expect(result.rows[0].problems[0].message).toContain("2 records had the ID “77”");
  });
});

describe("several in one cell", () => {
  it("are told apart by commas too: IDs, addresses and names, but never one name with a comma in it", async () => {
    const [x, y] = await crm.backend.records(crm.object("people").id), mail = (r: typeof x) => (r.values[crm.attr("people", "email_addresses").id] as string[])[0];
    expect((await checked("tasks", table(["Task", "Linked record IDs"], ["Ring", `${x.id},${y.id}`], ["Post", `${x.id}, ${y.id}`]))).result.rows.map((r) => r.records)).toEqual([[x.id, y.id], [x.id, y.id]]);
    expect((await checked("tasks", table(["Task", "Contact email"], ["Ring", `${mail(x)}, ${mail(y)}`]))).result.rows[0].records).toEqual([x.id, y.id]);
    expect((await checked("tasks", table(["Task", "Contact"], ["Ring", `${x.name}, ${y.name}`], ["Post", x.name.split(" ").reverse().join(", ")]))).result.rows.map((r) => r.records)).toEqual([[x.id, y.id], [x.id]]);
    const [co] = await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [crm.attr("companies", "name").id]: "Quill, Reed & Co" } }]).then((r) => r.saved);
    const { result } = await checked("tasks", table(["Task", "Company"], ["Ring", "Quill, Reed & Co"], ["Post", "Nobody, Ltd"]));
    expect(result.rows.map((r) => [r.records, r.problems.map((p) => p.message)])).toEqual([[[co.id], []], [[], ["No company here is called “Nobody, Ltd”"]]]);
  });
});

describe("Markdown", () => {
  it("comes in as words, without its marks", () => {
    expect(plainText("**Bold** and [a link](https://acme.test)")).toBe("Bold and a link (https://acme.test)");
    expect(plainText("## Next steps\n\n* Ring *Una*\n- Send `v2`\n1. __Then__ wait_\n[https://a.test](https://a.test) \\- ~~old~~ ***both***")).toBe("Next steps\n\n- Ring Una\n- Send v2\n1. Then wait_\nhttps://a.test - old both");
  });
  it("...and leaves what isn't Markdown as it is", () => {
    for (const t of ["2 * 3 * 4 = 24", "snake_case_name and __init__.py", "#tag at 5*", "Price [TBC]", "a_b @ c*d", "#1 choice", "~20 people, ~5 days"]) expect(plainText(t)).toBe(t);
  });
});

describe("running", () => {
  it("sends fewer at a time when that's too much for one go, and none twice", async () => {
    const [co] = await crm.backend.records(crm.object("companies").id), t = table(["Company", "Note"], ...Array.from({ length: 450 }, (_, i) => [co.name, `Note ${i}`]));
    const { columns, options, e, result } = await checked("notes", t), i = await crm.backend.saveImport({ kind: "notes", name: "t", status: "running" }), sent: string[] = [], said: (string | null)[] = [];
    const backend = { importTasks: crm.backend.importTasks, importNotes: async (id: Id, rows: Parameters<typeof crm.backend.importNotes>[1]) => { if (rows.length > 60) throw toError({ code: "57014", message: "canceling statement due to statement timeout" }); sent.push(...rows.map((x) => x.text)); return crm.backend.importNotes(id, rows); } };
    const r = await runActivity({ backend, job: { kind: "notes", env: e, table: t, columns, options, checked: result, firstRow: 2 }, importId: i.id, control: new ImportControl(), onProgress: (p) => said.push(p.trouble) });
    expect([r.created, r.left, r.failures.length, new Set(sent).size, sent.length]).toEqual([450, 0, 0, 450, 450]);
    expect(said.every((x) => x === null)).toBe(true);
  });
  it("goes in 200 at a time, waits when the connection drops, and is taken back out whole", async () => {
    const [co] = await crm.backend.records(crm.object("companies").id), t = table(["Company", "Note"], ...Array.from({ length: 450 }, (_, i) => [co.name, `Note ${i}`]));
    const { columns, options, e, result } = await checked("notes", t), before = (await crm.backend.notes({ recordId: co.id })).length, i = await crm.backend.saveImport({ kind: "notes", name: "t", status: "running" });
    const send = crm.backend.importNotes.bind(crm.backend), sizes: number[] = [], control = new ImportControl();
    let drop = true;
    const backend = { importTasks: crm.backend.importTasks, importNotes: async (id: Id, rows: Parameters<typeof send>[1]) => { if (sizes.length === 1 && drop) { drop = false; setTimeout(() => control.resume()); throw new Error("Offline"); } sizes.push(rows.length); return send(id, rows); } };
    const said: (string | null)[] = [];
    const r = await runActivity({ backend, job: { kind: "notes", env: e, table: t, columns, options, checked: result, firstRow: 2 }, importId: i.id, control, onProgress: (p) => said.push(p.trouble) });
    expect([r.created, sizes, r.left]).toEqual([450, [200, 200, 50], 0]);
    expect(said.some((x) => /may already be in/.test(x ?? ""))).toBe(true);
    await crm.backend.saveImport({ id: i.id, status: "done" });
    expect(await crm.backend.undoImport(i.id)).toEqual({ removed: 450, kept: 0 });
    expect(await crm.backend.notes({ recordId: co.id })).toHaveLength(before);
  });
  it("leaves words that only look like a web page alone", () => {
    expect(plainText("Budget < 5k & > 2k")).toBe("Budget < 5k & > 2k");
    expect(plainText("One<br>Two<ul><li>Three</li></ul>&#163;5")).toBe("One\nTwo\n- Three\n£5");
  });
});

describe("drafts", () => {
  it("know their file again, never hold its rows, and stay under the limit", () => {
    const t = table(["Name", "Tier"], ["Zed SECRET", "Gold"]), plan = planFor(t, { step: 2, columns: [{ target: 1 }, { target: 2 }], options: {} });
    expect(JSON.stringify(plan)).not.toContain("SECRET");
    expect([printOf(table(["Name", "Tier"], ["Zed SECRET", "Gold"])) === plan.print, printOf(table(["Name", "Tier"], ["Zed SECRET", "Silver"])) === plan.print]).toEqual([true, false]);
    const big = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`value number ${i}`, { value: null }]));
    expect(JSON.stringify(planFor(t, { step: 1, columns: [{ target: 1, replacements: big }, { target: 2 }], options: {} })).length).toBeLessThan(256 * 1024);
    expect(readPlan({ plan: {} })).toBeNull();
    expect(readPlan({ plan: { v: 1, headers: ["A"], columns: [{}] } })).toMatchObject({ through: -1, step: 1 });
  });
  it("go by a column's name when columns have moved", () => {
    expect(byHeader({ headers: ["A", "B"], columns: [{ x: "a" }, { x: "b" }] }, ["b", "C", "a"], [{ x: "1" }, { x: "2" }, { x: "3" }])).toEqual({ columns: [{ x: "b" }, { x: "2" }, { x: "a" }], all: false });
  });
  it("save one after the other, keep one row, and hold what couldn't be saved for the next try", async () => {
    const seen: object[] = [];
    let fail = false;
    const d = draftOf({ saveImport: async (p) => { if (fail) throw new Error("No"); seen.push(p); return { ...p, id: "i1" } as never; } });
    expect(d.safe()).toBe(false);
    d.put({ name: "a" }); d.put({ status: "draft" });
    expect(await d.flush()).toBe("i1");
    fail = true; d.put({ name: "b" });
    expect([await d.flush(), d.safe(), d.why()]).toEqual([null, false, "No"]);
    fail = false;
    expect(await d.flush()).toBe("i1");
    expect(seen).toEqual([{ name: "a", status: "draft" }, { name: "b", id: "i1" }]);
  });
});
