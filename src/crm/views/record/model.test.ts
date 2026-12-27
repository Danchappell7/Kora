import { beforeEach, describe, expect, it } from "vitest";
import type { Attribute, Change, CrmComment, CrmObject, CrmRecord, CrmTask, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { dayAndTime, dayHeading, dayInSentence, fileSize, minutes, snippet } from "./dates";
import { closeName, duplicateQueries, likelyDuplicates } from "./duplicates";
import { dropDraft, keepDraft, readDraft, sweepDrafts } from "./noteDrafts";
import { defaultPage, pageFor, placeAttr, dropSection, tabId, visibleTabs } from "./pageConfig";
import { mentionAt, readQuickTask } from "./quickAdd";
import { rememberSiblings, siblingsOf } from "./siblings";
import { groupTasks } from "./tasks";
import { buildTimeline, byDay, type TimelineSources } from "./timelineModel";
import { parseTranscript, transcriptLines } from "./transcript";

const attr = (id: string, type: Attribute["type"], more: Partial<Attribute> = {}): Attribute => ({ id, workspaceId: "w", objectId: "o", listId: null, slug: id, title: id, description: "", type, config: {}, multi: false, required: false, unique: false, system: false, archived: false, defaultValue: null, position: 0, ...more });
const object = (more: Partial<CrmObject> = {}): CrmObject => ({ id: "o", workspaceId: "w", slug: "companies", singular: "Company", plural: "Companies", icon: "layers", color: "blue", kind: "standard", enabled: true, position: 0, access: { workspace: 2, members: {} }, page: null, ...more } as CrmObject);
const none: TimelineSources = { changes: [], changesDone: true, interactions: [], interactionsDone: true, notes: [], calls: [], tasks: [], comments: [], files: [] };
const now = new Date(2026, 11, 23, 15, 0);
const at = (h: number, m = 0, day = 23) => new Date(2026, 11, day, h, m).toISOString();
let n = 0;
const change = (attributeId: string, old: unknown, next: unknown, when: string, actor = "me", more: Partial<Change> = {}): Change => ({ id: ++n, workspaceId: "w", objectId: "o", recordId: "r", listId: null, entryId: null, attributeId, kind: "value", old, new: next, actor, source: "person", at: when, ...more } as Change);

describe("the timeline", () => {
  it("folds a run of changes by one person into one line, with where each value began and ended", () => {
    const items = buildTimeline({ ...none, changes: [change("a", "1", "2", at(10, 0)), change("a", "2", "3", at(10, 5)), change("b", null, "x", at(10, 6)), change("c", "k", "l", at(10, 7), "sana")] });
    expect(items.map((i) => i.kind === "change" && [i.who, i.values.length])).toEqual([["sana", 1], ["me", 2]]);
    const mine = items[1];
    expect(mine.kind === "change" && mine.values.find((v) => v.attributeId === "a")).toMatchObject({ old: "1", new: "3", times: 2 });
  });
  it("says nothing about a value put back to what it was", () => {
    expect(buildTimeline({ ...none, changes: [change("a", "1", "2", at(10, 0)), change("a", "2", "1", at(10, 1))] })).toEqual([]);
  });
  it("breaks a run over half an hour, over midnight, or around something else that happened", () => {
    const k: CrmComment = { id: "k", workspaceId: "w", recordId: "r", threadId: null, body: "Hi", mentions: [], reactions: {}, resolvedAt: null, resolvedBy: null, createdBy: "me", createdAt: at(10, 3), editedAt: null } as unknown as CrmComment;
    const items = buildTimeline({ ...none, comments: [k], changes: [change("a", "1", "2", at(10, 0)), change("b", "1", "2", at(10, 6)), change("c", "1", "2", at(12, 0)), change("d", "1", "2", at(23, 50, 22)), change("e", "1", "2", at(0, 5))] });
    expect(items.map((i) => i.kind)).toEqual(["change", "change", "comment", "change", "change", "change"]);
  });
  it("shows nothing older than a half-loaded source has reached, unless that source is filtered out", () => {
    const task = (id: string, when: string) => ({ id, workspaceId: "w", title: id, done: false, dueDate: null, assigneeId: null, createdBy: "me", createdAt: when, completedAt: null, projectId: null, recordIds: ["r"] }) as unknown as CrmTask;
    const s = { ...none, changes: [change("a", "1", "2", at(9, 0))], changesDone: false, tasks: [task("new", at(11)), task("old", at(8))] };
    expect(buildTimeline(s).map((i) => i.id)).not.toContain("t:old");
    expect(buildTimeline(s, new Set(["task"])).map((i) => i.id)).toEqual(["t:new", "t:old"]);
  });
  it("makes one line of a conversation, and puts what's coming up first", () => {
    const mail = (id: string, when: string) => ({ id, kind: "email", at: when, threadId: "t", title: "Hello", userId: "me", participants: [], recordIds: ["r"], share: "full" }) as unknown as Interaction;
    const meet = { id: "m", kind: "meeting", at: at(9, 0, 28), threadId: null, title: "Review", userId: "me", participants: [], recordIds: ["r"], share: "full" } as unknown as Interaction;
    const days = byDay(buildTimeline({ ...none, interactions: [mail("1", at(9)), mail("2", at(10)), meet] }), now);
    expect(days.map((d) => d.day)[0]).toBe("upcoming");
    const last = days[1].items[0];
    expect(last.kind === "email" && last.interactions.map((i) => i.id)).toEqual(["2", "1"]);
  });
});

describe("the page's layout", () => {
  const attrs = [attr("name", "text", { system: true }), attr("domains", "domain", { unique: true, multi: true }), attr("team", "record", { multi: true, title: "Team" }), attr("size", "select"), attr("gone", "text", { archived: true })];
  it("has a sensible one until someone changes it", () => {
    const page = pageFor(object(), attrs);
    expect(page).toEqual(pageFor(object({ page: defaultPage(object(), attrs) }), attrs));
    expect(page.highlights.length).toBeLessThanOrEqual(6);
    expect(visibleTabs(page, attrs)[0].id).toBe("overview");
    expect(visibleTabs(page, attrs).map((t) => t.label)).toContain("Team");
    expect(tabId({ relation: "team" }, attrs)).not.toBe("");
  });
  it("puts attributes made since into the page, and drops ones that have gone", () => {
    const saved = { ...defaultPage(object(), attrs.slice(0, 2)), highlights: [{ attr: "deleted" }] };
    const page = pageFor(object({ page: saved }), attrs);
    expect(page.highlights).toEqual([]);
    expect(page.sections.flatMap((s) => s.attrs)).toEqual(expect.arrayContaining(["size", "team"]));
    expect(page.sections.flatMap((s) => s.attrs)).not.toContain("gone");
  });
  it("moves an attribute to one place at a time, and keeps a deleted section's attributes", () => {
    let page = pageFor(object(), attrs);
    page = placeAttr(page, "size", "hidden");
    expect(page.sections.flatMap((s) => s.attrs)).not.toContain("size");
    expect(page.hiddenAttrs).toEqual(["size"]);
    page = placeAttr({ ...page, sections: [...page.sections, { id: "more", title: "More", attrs: [] }] }, "size", { section: "more" });
    expect(page.hiddenAttrs).toEqual([]);
    page = dropSection(page, "more");
    expect(page.sections.flatMap((s) => s.attrs).filter((a) => a === "size")).toHaveLength(1);
  });
});

describe("a task in one line", () => {
  const members = [{ id: "s", name: "Sana Malik" }, { id: "t", name: "Theo Vance" }];
  it("reads the date, the person and what it's about", () => {
    expect(readQuickTask("Send the pricing @acme tomorrow", { today: now, members })).toMatchObject({ title: "Send the pricing", dueDate: "2026-12-24", assigneeId: null, mentions: ["acme"] });
    expect(readQuickTask("Call back @sana", { today: now, members })).toMatchObject({ title: "Call back", dueDate: null, assigneeId: "s", mentions: [] });
    expect(readQuickTask("Email bob@acme.example", { today: now, members }).mentions).toEqual([]);
  });
  it("takes the first day of a repeat, and keeps the words, since it can't repeat yet", () => {
    expect(readQuickTask("Chase the invoice every monday", { today: now, members })).toMatchObject({ title: "Chase the invoice every monday", dueDate: "2026-12-28" });
  });
  it("knows which @ is being typed", () => {
    expect(mentionAt("Call @ac", 8)).toEqual({ from: 5, query: "ac" });
    expect(mentionAt("Call @ac", 4)).toBeNull();
    expect(mentionAt("me@home", 7)).toBeNull();
  });
  it("groups by when it's due, with what's late first and flagged", () => {
    const t = (id: string, dueDate: string | null, done = false) => ({ id, title: id, done, dueDate, assigneeId: null, createdAt: at(9), completedAt: done ? at(9) : null, recordIds: [], projectId: null, createdBy: null, workspaceId: "w" }) as unknown as CrmTask;
    const groups = groupTasks([t("later", "2027-03-01"), t("late", "2026-12-20"), t("today", "2026-12-23"), t("none", null), t("done", "2026-12-01", true)], "due", now, (id) => id);
    expect(groups[0]).toMatchObject({ tone: "signal" });
    expect(groups.map((g) => g.tasks.map((x) => x.id))[0]).toEqual(["late"]);
    expect(groups.flatMap((g) => g.tasks.map((x) => x.id)).sort()).toEqual(["done", "late", "later", "none", "today"]);
    expect(groups.find((g) => g.tasks.some((x) => x.id === "done"))!.tone).toBeUndefined();
  });
});

describe("is it here already?", () => {
  const attrs = [attr("name", "text"), attr("domains", "domain", { multi: true, unique: true })];
  const rec = (id: string, name: string, domains: string[] = []) => ({ id, objectId: "o", name, values: { name, domains }, logoUrl: null, createdAt: at(9), updatedAt: at(9), createdBy: null }) as unknown as CrmRecord;
  it("knows the same name in other clothes, and not every short name that's near", () => {
    expect(closeName("The Acme Company Ltd", "ACME")).toBe("same");
    expect(closeName("Northgate Legal", "Northgate Legel")).toBe("close");
    expect(closeName("Mori", "Nori")).toBeNull();
    expect(closeName("Peak & Pine", "Oakline Property")).toBeNull();
  });
  it("puts a shared website above a similar name, and leaves out the record itself", () => {
    const hits = likelyDuplicates({ name: "Northgate Legel", domains: ["northgate.example"] }, attrs, [rec("1", "Northgate Legal"), rec("2", "NG Law", ["northgate.example"]), rec("3", "Else")], []);
    expect(hits.map((h) => [h.record.id, h.sure])).toEqual([["2", true], ["1", false]]);
    expect(likelyDuplicates({ name: "Northgate Legal" }, attrs, [rec("1", "Northgate Legal")], ["1"])).toEqual([]);
  });
  it("asks for the address first, then the name", () => {
    expect(duplicateQueries({ name: "Northgate Legal", domains: ["northgate.example"] }, attrs).slice(0, 2)).toEqual(["northgate.example", "Northgate Legal"]);
    expect(duplicateQueries({ name: "Al" }, attrs)).toEqual([]);
  });
});

describe("transcripts", () => {
  it("turns subtitles into turns, with who spoke and how long it was", () => {
    const vtt = "WEBVTT\n\n1\n00:00:01.000 --> 00:00:04.000\n<v Sana Malik>Hello there.\n\n2\n00:00:04.000 --> 00:00:06.000\n<v Sana Malik>How are you?\n\n3\n00:12:10.000 --> 00:12:31.000\n<v Bob>Good &amp; you?\n";
    const p = parseTranscript("call.vtt", vtt);
    expect(p.durationMin).toBe(13);
    expect(transcriptLines(p.text)).toEqual([{ at: "00:01", who: "Sana Malik", text: "Hello there. How are you?" }, { at: "12:10", who: "Bob", text: "Good & you?" }]);
  });
  it("leaves plain words alone", () => {
    expect(parseTranscript("notes.txt", "\uFEFFWe spoke.\r\nIt went well.")).toEqual({ text: "We spoke.\nIt went well.", durationMin: null });
  });
});

describe("dates and sizes in words", () => {
  it("speaks plainly", () => {
    expect(dayHeading(at(9), now)).toBe("Today");
    expect(dayHeading("2026-12-22", now)).toBe("Yesterday");
    expect(dayInSentence("2026-12-24", now)).toBe("tomorrow");
    expect(dayHeading("2026-12-14", now)).toBe("Monday 14 December");
    expect(dayHeading("2025-10-02", now)).toBe("2 October 2025");
    expect(dayAndTime(at(9, 5), now)).toBe("Today, 09:05");
    expect(minutes(90)).toBe("1 h 30 min");
    expect(fileSize(3.4 * 1024 * 1024)).toBe("3.4 MB");
  });
});

describe("a note's unsaved words", () => {
  beforeEach(() => localStorage.clear());
  it("are kept per person and per note, and go once saved", () => {
    keepDraft("me", "n1", { title: "Hello", body: [], base: "", from: { title: "", body: [] } });
    expect(readDraft("me", "n1")?.title).toBe("Hello");
    expect(readDraft("sana", "n1")).toBeNull();
    dropDraft("me", "n1");
    expect(readDraft("me", "n1")).toBeNull();
  });
  it("are swept after a fortnight", () => {
    keepDraft("me", "n1", { title: "Old", body: [], base: "", from: { title: "", body: [] } });
    const key = Object.keys(localStorage).find((k) => k.includes("n1"))!;
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), at: Date.now() - 15 * 86400000 }));
    sweepDrafts();
    expect(readDraft("me", "n1")).toBeNull();
  });
});

describe("previous and next", () => {
  it("follow the list you came from, and only that one", () => {
    rememberSiblings(["a", "b", "c"]);
    expect(siblingsOf("b")).toEqual({ ids: ["a", "b", "c"], index: 1 });
    expect(siblingsOf("z")).toBeNull();
    rememberSiblings(["z"]);
    expect(siblingsOf("b")?.index).toBe(1);
  });
});

describe("the start of some longer writing", () => {
  it("keeps lines apart and cuts between words", () => {
    expect(snippet("Background\nThree sites open.\n\nWhat matters")).toBe("Background · Three sites open. What matters");
    expect(snippet("one two three four", 12)).toBe("one two…");
    expect(snippet("a".repeat(30), 10)).toBe(`${"a".repeat(10)}…`);
  });
});
