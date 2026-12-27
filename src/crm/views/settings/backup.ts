/* ============================================================
   KANBO CRM — a full backup: one zip with a CSV for each object and list,
   the notes, tasks, calls and activity around them, who opted out of email
   and who's in a sequence, and the model itself (attributes, views, rules,
   templates, automations) as JSON. Made in the browser from what this
   person may see. Its Read me names what isn't in it: keep the two in step.
   ============================================================ */
import type { ActivityKind, CrmEntry, CrmRecord, Id, Interaction, Row } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import type { Everything } from "../../data/wave3";
import { toCsv } from "../../lib/csv";
import { zip, type ZipFile } from "../../lib/xlsx";
import { ENROLLMENT_LABEL } from "../sequences/model";
import { entryRows, exportColumns, reach, tableFile } from "./exportData";
import { HOW } from "./OptOuts";

export interface BackupProgress { step: string; done: number; total: number }
export interface BackupResult { data: Uint8Array; files: number; records: number; /** parts that couldn't be read, in words */ missed: string[] }

const safe = (t: string) => t.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Untitled";

const KIND: Record<Interaction["kind"], string> = { email: "Email", meeting: "Meeting", call: "Call", other: "Other" };
/** What was answered on an activity of the workspace's own kind: "Attendees: 5; Stage: Second visit". */
const answersOf = (i: Interaction, kind: ActivityKind | undefined): string => (kind?.attributes ?? []).flatMap((a) => {
  const v = i.kindValues?.[a.id];
  if (v === null || v === undefined || v === "") return [];
  return [`${a.title}: ${a.type === "select" ? a.options?.find((o) => o.id === v)?.title ?? "A deleted option" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)}`];
}).join("; ");

export async function fullBackup(crm: Crm, opts: { day: string; /** comments, and the names of attached files */ around: boolean; onProgress(p: BackupProgress): void; signal?: AbortSignal }): Promise<BackupResult> {
  const { backend } = crm;
  const files: ZipFile[] = [], missed: string[] = [];
  const known = new Map<Id, CrmRecord>();
  const objects = crm.objects.filter((o) => crm.level({ objectId: o.id }) >= 1);
  const lists = crm.lists.filter((l) => crm.level({ listId: l.id }) >= 1);
  const total = objects.length + lists.length + 7 + (opts.around ? 2 : 0);
  let done = 0;
  const step = (s: string) => { if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError"); opts.onProgress({ step: s, done, total }); };
  const next = () => { done++; };
  const attempt = async (what: string, work: () => Promise<void>) => { step(what); try { await work(); } catch (e) { if ((e as Error).name === "AbortError") throw e; missed.push(what); } next(); };
  const who = (id: Id | null | undefined) => (id ? crm.member(id)?.name ?? "" : "");
  const nameOf = (id: Id | null | undefined) => (id ? known.get(id)?.name ?? "" : "");
  const namesOf = (ids: readonly Id[]) => ids.map(nameOf).filter(Boolean).join("; ");
  /** Says how far it has got as pages arrive, and stops there when told to. */
  const counting = (what: string) => { let n = 0; return (more: number) => { n += more; step(`${what}: ${n.toLocaleString("en-GB")} so far`); }; };
  /** Everything of one kind as one file: every one there is, a page at a time, not a question for each record. */
  const all = <K extends keyof Everything>(kind: K, what: string, head: string[], order: (a: Everything[K], b: Everything[K]) => number, row: (x: Everything[K]) => unknown[], before?: () => Promise<unknown>) => attempt(what, async () => {
    await before?.();
    const rows = await backend.everything(kind, counting(what));
    files.push({ name: `${what}.csv`, data: toCsv([head, ...rows.sort(order).map(row)]) });
  });

  /** two lists can have one name; two files in a folder can't */
  const free = (folder: string, name: string) => { for (let n = 1; ; n++) { const x = `${folder}/${safe(name)}${n > 1 ? ` (${n})` : ""}.csv`; if (!files.some((f) => f.name.toLowerCase() === x.toLowerCase())) return x; } };

  // every record first, so links between objects have names
  const byObject = new Map<Id, CrmRecord[]>();
  for (const o of objects) {
    try { step(`Reading ${o.plural}`); const told = counting(`Reading ${o.plural}`), rows = await backend.records(o.id, (page) => { told(page.length); }); byObject.set(o.id, rows); for (const r of rows) known.set(r.id, r); }
    catch (e) { if ((e as Error).name === "AbortError") throw e; missed.push(o.plural); byObject.set(o.id, []); }
  }
  // (the ones that are switched off, only when there's something in them)
  for (const o of objects) if (!o.enabled && !byObject.get(o.id)?.length) next(); else await attempt(o.plural, async () => {
    const rows: Row[] = (byObject.get(o.id) ?? []).map((record) => ({ record, entry: null }));
    const cols = exportColumns(crm, { objectId: o.id });
    const ctx = await reach(crm, backend, rows, cols, known);
    const f = await tableFile({ title: o.plural, rows, cols, ctx, format: "csv", day: opts.day, signal: opts.signal });
    files.push({ name: free("Records", o.plural), data: f.data });
  });
  for (const l of lists) await attempt(l.name, async () => {
    const told = counting(l.name), entries: CrmEntry[] = await backend.entries(l.id, (page) => { told(page.length); });
    const lost = [...new Set(entries.map((e) => e.recordId).filter((id) => !known.has(id)))];
    for (let i = 0; i < lost.length; i += 500) for (const r of await backend.recordsById(lost.slice(i, i + 500))) known.set(r.id, r);
    const rows = entryRows(entries, (id) => known.get(id));
    const own = new Set(crm.attrsOf({ listId: l.id }).map((a) => a.id));
    const cols = exportColumns(crm, { listId: l.id }).filter((c) => own.has(c.col.attr as string) || ["$record_id", "$entry_created_at"].includes(c.col.attr) || c.info.attr?.slug === "name" || c.col.attr === "$name");
    const ctx = await reach(crm, backend, rows, cols, known);
    const f = await tableFile({ title: l.name, rows, cols, ctx, format: "csv", day: opts.day, signal: opts.signal });
    files.push({ name: free("Lists", l.name), data: f.data });
  });

  const newest = (a: string | null | undefined, b: string | null | undefined) => (b ?? "").localeCompare(a ?? "");
  /** what's on one record together, in the order it was written */
  const byRecord = (a: { recordId: Id; createdAt: string }, b: { recordId: Id; createdAt: string }) => nameOf(a.recordId).localeCompare(nameOf(b.recordId)) || a.recordId.localeCompare(b.recordId) || a.createdAt.localeCompare(b.createdAt);
  await all("notes", "Notes", ["Title", "Text", "Record", "Also about", "Written by", "Created", "Changed", "Record ID", "Also about IDs"], (a, b) => newest(a.updatedAt, b.updatedAt),
    (n) => [n.title, n.text, nameOf(n.recordId), namesOf(n.linkedIds), who(n.createdBy), n.createdAt, n.updatedAt, n.recordId, n.linkedIds.join("; ")]);
  await all("tasks", "Tasks", ["Task", "Done", "Due", "Assigned to", "Records", "Created", "Completed", "Record IDs", "Repeats"], (a, b) => Number(a.done) - Number(b.done) || (a.done ? newest(a.completedAt, b.completedAt) : (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9")) || newest(a.createdAt, b.createdAt),
    (t) => [t.title, t.done ? "Yes" : "No", t.dueDate, who(t.assigneeId), namesOf(t.recordIds), t.createdAt, t.completedAt, t.recordIds.join("; "), t.recurrence && t.recurrence !== "none" ? t.recurrence : ""]);
  await all("calls", "Calls", ["Title", "When", "Minutes", "Records", "Summary", "Next steps", "Transcript", "Logged by", "Record IDs"], (a, b) => newest(a.at, b.at),
    (c) => [c.title, c.at, c.durationMin, namesOf(c.recordIds), c.summary, c.actions.join("\n"), c.transcript, who(c.createdBy), c.recordIds.join("; ")]);
  const kinds = new Map<Id, ActivityKind>();
  await all("interactions", "Email and meetings", ["Kind", "Direction", "When", "Title", "Notes", "Outcome", "People", "Records", "Teammate", "Ended", "Place", "Details", "Record IDs"], (a, b) => newest(a.at, b.at),
    (i) => [kinds.get(i.kindId ?? "")?.name ?? KIND[i.kind], i.direction === "in" ? "Received" : i.direction === "out" ? "Sent" : "", i.at, i.title ?? "Private", i.body, i.outcome, i.participants.map((p) => (p.name ? `${p.name} <${p.email}>` : p.email)).join("; "), namesOf(i.recordIds), who(i.userId), i.endsAt, i.place, answersOf(i, kinds.get(i.kindId ?? "")), i.recordIds.join("; ")],
    async () => { for (const k of await backend.activityKinds()) kinds.set(k.id, k); });
  if (opts.around) {
    await all("comments", "Comments", ["Record", "Comment", "By", "When", "Reply", "Resolved", "Record ID"], byRecord, (c) => [nameOf(c.recordId), c.body, who(c.createdBy), c.createdAt, c.threadId ? "Yes" : "", c.resolvedAt, c.recordId]);
    await all("files", "Files", ["Record", "File", "Type", "Bytes", "Added by", "When", "Record ID", "Link"], byRecord, (f) => [nameOf(f.recordId), f.name, f.url ? "Link" : f.mime, f.url ? "" : f.size, who(f.createdBy), f.createdAt, f.recordId, f.url]);
  }
  await all("optOuts", "People who opted out", ["Email", "When", "Why", "Added by"], (a, b) => newest(a.at, b.at), (o) => [o.email, o.at, HOW[o.reason] ?? HOW.link, who(o.by)]);
  const sequences = new Map(crm.sequences.map((s) => [s.id, s.name]));
  await all("enrollments", "People in sequences", ["Sequence", "Record", "Email", "Status", "Emails sent", "Started", "Ended", "Sent by", "Record ID"], (a, b) => (sequences.get(a.sequenceId) ?? "").localeCompare(sequences.get(b.sequenceId) ?? "") || newest(a.createdAt, b.createdAt),
    (e) => [sequences.get(e.sequenceId), nameOf(e.recordId), e.email, ENROLLMENT_LABEL[e.status].label, e.step, e.createdAt, e.endedAt, who(e.userId), e.recordId]);
  await attempt("Settings", async () => {
    const [emailTemplates, noteTemplates, callTemplates, activityKinds, prompts, reports] = await Promise.all([backend.emailTemplates(), backend.noteTemplates(), backend.callTemplates(), backend.activityKinds(), backend.prompts(), Promise.all(crm.dashboards.map((d) => backend.reports(d.id))).then((r) => r.flat())]);
    const model = { madeAt: new Date().toISOString(), workspaceId: crm.workspaceId, settings: crm.settings, objects: crm.objects, attributes: crm.attributes, lists: crm.lists, views: crm.views.filter((v) => !v.personal || v.createdBy === crm.me.id), rules: crm.rules, dashboards: crm.dashboards, reports, sequences: crm.sequences, workflows: crm.workflows, activityKinds, emailTemplates, noteTemplates, callTemplates, prompts, members: crm.members.map(({ id, name, email, role }) => ({ id, name, email, role })) };
    files.push({ name: "Settings.json", data: JSON.stringify(model, null, 2) });
  });
  files.unshift({ name: "Read me.txt", data: readMe(crm, opts, missed) });
  step("Making the zip");
  return { data: await zip(files), files: files.length, records: [...byObject.values()].reduce((n, r) => n + r.length, 0), missed };
}

function readMe(crm: Crm, opts: { day: string; around: boolean }, missed: string[]): string {
  const dashed = (xs: string[]) => xs.map((x) => `- ${x}`);
  return [
    `Kanbo CRM backup, ${opts.day}`, `Made by ${crm.me.name}. It holds what they can see.`, "",
    "WHAT'S IN IT", "",
    "Records/   one CSV for each kind of record", "Lists/     one CSV for each list: the records in it and the list's own attributes",
    "Notes, Tasks, Calls   every one, finished tasks too",
    "Email and meetings   who, when and the subject of each email (Private, where its owner keeps that to themselves), and every meeting, call and other activity",
    ...(opts.around ? ["Comments, Files   every comment, and the names of attached files"] : []),
    "People who opted out   everyone who mustn't get group emails and sequences", "People in sequences   who is in each sequence, and how far they've got",
    "Settings.json   objects, attributes, views, rules, templates, kinds of activity, saved prompts, sequences, workflows, reports and the team", "",
    "WHAT ISN'T", "",
    ...dashed([
      ...(opts.around ? [] : ["Comments and the names of attached files: tick the box to include them"]),
      "What emails say (that stays in the mailbox), and emails waiting to go", "Attached files themselves", "Bold, lists and other formatting in notes: only their words are here",
      "The history of changes: who changed what, and when", "Past runs of workflows, their earlier versions, and any passwords or keys they use",
      "Notifications, favourites, chats with Ask and its summaries", "Connected mailboxes and calendars", "The list of past imports, and pairs marked as not duplicates",
    ]), "",
    "TO BRING IT BACK", "",
    "Records: CRM > Import, choose a CSV from Records, and match on Record ID.", "Notes and tasks: CRM > Settings > Data > Import notes, or Import tasks.",
    "People who opted out: CRM > Settings > Email and calendar > People who opted out > Add people, and paste the Email column. Do this before you send anything.", "",
    "Dates are year-month-day.",
    ...(missed.length ? ["", `Couldn't be read this time: ${missed.join(", ")}`] : []), "",
  ].join("\r\n");
}
export type { CrmBackend };
