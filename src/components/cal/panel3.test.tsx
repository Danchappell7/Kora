import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarConnection, EventPerson, ExternalEvent } from "../../data/types";
import { CalendarError, store } from "../../data/store";
import { shownAs } from "../../lib/cal/changes";
import type { EventInput } from "../../lib/cal/types";
import { forgetCalendar } from "../../lib/cal/useCalendar";
import { clearTaskDrafts } from "../../lib/taskDrafts";
import { clearUndo, hasUndo, undoLast } from "../../lib/undoStack";
import { screenOf } from "../../test/screen";
import { ToastProvider } from "../Toast";
import { CalendarPage } from "./CalendarPage";

/* The page with its real book, over a small calendar that answers as the `calendar` function does: what was sent and never answered, and what's
   left of it once the page has been loaded again. */
type Body = Record<string, unknown>;
interface Kept { calendar: string; e: ExternalEvent }
let there: Map<string, Kept>, calls: { action: string; b: Body }[], mail: string[], n: number;
/** these get no answer at all (the page is loaded again before it); these are done, and the answer gets lost; these never arrive */
let silent: RegExp | null, lost: RegExp | null, offline: RegExp | null;
const KEPT = "kanbo-unsaved:robin:calendar";
const day = (d: number, h = 9, m = 0) => new Date(Date.UTC(2027, 0, d, h, m)).toISOString();
const ada: EventPerson = { email: "ada@people.example", name: "Ada Park", organizer: true, rsvp: "yes" }, robin = (rsvp: EventPerson["rsvp"], note?: string): EventPerson => ({ email: "robin@people.example", name: "Robin Hale", self: true, rsvp, ...(note ? { note } : {}) });
const put = (ref: string, o: Partial<ExternalEvent> = {}, calendar = "primary") => { there.set(ref, { calendar, e: { id: `${calendar}/${ref}`, ref, title: ref, start: day(4, 10, 30), end: day(4, 11, 30), allDay: false, provider: "google", connectionId: "g", calendarId: calendar, etag: String(++n), canEdit: true, canInvite: true, attendees: [], ...o } as ExternalEvent }); };
const tells = (what: string, e: ExternalEvent) => { for (const p of e.attendees ?? []) if (!p.self) mail.push(`${what} “${e.title}” ${p.email}`); };
const gone = () => new CalendarError("That event isn't in the calendar any more.", 404, "gone");
function act_(action: string, b: Body): Body {
  const calendar = String(b.calendar ?? ""), ref = String(b.ref ?? ""), at = there.get(ref), patch = (b.event ?? {}) as Partial<EventInput>, which = String(b.which ?? "this");
  const write = (r: string, p: Partial<EventInput>, into: string, tell: unknown, what: string) => { const was = there.get(r)?.e ?? ({ id: "", title: "", start: "", end: "", allDay: false, provider: "google", connectionId: "g", canEdit: true, canInvite: true } as ExternalEvent), e = { ...shownAs(was, p), id: `${into}/${r}`, ref: r, calendarId: into, etag: String(++n) }; there.set(r, { calendar: into, e }); if (tell) tells(what, e); return e; };
  if (action === "create") {
    const key = String(b.key), tried = (b.tried ?? []) as { calendar: string }[], had = there.get(key);
    // (the same id is the same one only in the calendar it's in: anywhere else it would be a second one)
    if (had && !tried.some((t) => t.calendar === had.calendar) && had.calendar !== calendar) { const e = write(`${key}-again`, patch, calendar, b.tell, "invite"); return { event: e }; }
    return { event: write(key, patch, calendar, b.tell, had ? "update" : "invite") };
  }
  if (action === "made") { const it = there.get(String(b.key)); return { event: it && (b.tried as { calendar: string }[]).some((t) => t.calendar === it.calendar) ? it.e : null }; }
  if (!at || at.calendar !== calendar) throw gone();
  if (action === "event") return { event: { ...at.e, repeat: at.e.series ? "FREQ=DAILY" : null } };
  if (action === "answer") {
    const some = which === "all" ? [...there.values()].filter((x) => x.e.series === at.e.series) : [at];
    for (const x of some) x.e = { ...x.e, mine: b.answer as "yes", attendees: x.e.attendees?.map((p) => (p.self ? { ...p, rsvp: b.answer as "yes", ...(b.note !== undefined ? { note: (b.note as string) || undefined } : {}) } : p)) };
    mail.push(`${String(b.answer)}${which === "all" ? " to all" : ""} “${at.e.title}”`); return { event: at.e };
  }
  if (action === "change" && which === "following") {
    // (cut there: from this one on they're another series, and every day of it has another id)
    const into = `n${++n}`; let made = at.e;
    for (const [r, x] of [...there]) if (x.e.series === at.e.series && x.e.start >= at.e.start) { there.delete(r); const e = { ...shownAs(x.e, { ...patch, when: undefined }), id: `${calendar}/${into}_${r}`, ref: `${into}_${r}`, series: into, etag: String(++n) }; there.set(e.ref, { calendar, e }); if (r === ref) made = e; }
    if (b.tell) tells("invite", made); return { event: made, series: true };
  }
  // (with the way back, as the function gives it)
  if (action === "change") return { event: write(ref, patch, calendar, b.tell, "update"), series: false, before: { id: ref, put: {}, left: {} } };
  throw new Error(action);
}
const conns: CalendarConnection[] = [{ id: "g", provider: "google", accountEmail: "robin@people.example", canWrite: true, selectedCalendars: [{ id: "primary", name: "Robin", color: "#4285f4", primary: true, canWrite: true }, { id: "team", name: "Team", color: "#0b8043", primary: false, canWrite: true }] }];
const people = [{ id: "robin", name: "Robin Hale", email: "robin@people.example" }, { id: "ada", name: "Ada Park", email: "ada@people.example" }, { id: "maya", name: "Maya Osei", email: "maya@people.example" }];
const made = vi.fn(), settings = vi.fn(), nothing = () => undefined;
const Page = ({ c = conns, known }: { c?: CalendarConnection[]; known?: boolean }) => <ToastProvider><CalendarPage tasks={[]} projects={[]} people={people} me="robin" connections={c} known={known} scope="mine" onScope={nothing} readOnly={false} onOpenTask={nothing} onPatchTask={nothing} onToggleTask={nothing} onCreateTask={made} onOpenSettings={settings} /></ToastProvider>;
const nap = (ms = 20) => act(async () => { await new Promise((r) => { setTimeout(r, ms); }); });
const show = async (p: Parameters<typeof Page>[0] = {}) => { const r = render(<Page {...p} />); await nap(40); return r; };
const box = () => document.querySelector<HTMLElement>(".kcal-detail, .kcp-sheet.kcp-detail"), right = () => within(box()!);
const field = (name: string) => right().getByLabelText(name, { selector: "input, textarea" }) as HTMLInputElement;
const type = (name: string, value: string) => { const el = field(name); act(() => el.focus()); fireEvent.change(el, { target: { value } }); };
const press = async (name: string | RegExp, at: { getByRole: typeof screen.getByRole } = right()) => { await act(async () => { fireEvent.click(at.getByRole("button", { name })); }); await nap(); };
const dialog = () => within([...document.querySelectorAll<HTMLElement>("[aria-modal=true]")].slice(-1)[0]);
const open = async (name: RegExp, i = 0) => { await act(async () => { fireEvent.click([...document.querySelectorAll(".kcal-body .kcb-open")].filter((b) => name.test(b.getAttribute("aria-label") ?? ""))[i]); }); await nap(); };
const key = (k: string, o: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...o });
const leave = () => act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
const fresh = async () => { leave(); key("c"); await nap(); };
/** ⌘Z: the app's own first, as long as it has something, and then the page's */
const cmdZ = async () => { leave(); await act(async () => { if (hasUndo()) undoLast(); else key("z", { metaKey: true }); }); await nap(40); };
const messages = () => [...document.querySelectorAll(".ktoast-msg")].map((x) => x.textContent ?? "");
const strip = () => document.querySelector<HTMLElement>(".kcp-strip");
const titles = () => [...there.values()].map((x) => `${x.calendar}: ${x.e.title}`);
const sent = (action: string) => calls.filter((c) => c.action === action).map((c) => c.b);
/** loaded again: nothing is there but what the tab keeps */
const reload = async (p?: Parameters<typeof Page>[0]) => { const was = sessionStorage.getItem(KEPT); cleanup(); clearTaskDrafts(); forgetCalendar(); clearUndo(); silent = null; if (was) sessionStorage.setItem(KEPT, was); return await show(p); };
const pickCalendar = async (name: string) => { await press(/^Calendar:/); await act(async () => { fireEvent.click(within([...document.querySelectorAll<HTMLElement>("[data-kpop]")].slice(-1)[0]).getByText(name)); }); };

let wide: ReturnType<typeof screenOf>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T09:53:00Z") }); localStorage.clear(); sessionStorage.clear(); wide = screenOf(1600); forgetCalendar(); clearUndo();
  there = new Map(); calls = []; mail = []; n = 0; silent = lost = offline = null; made.mockReset(); settings.mockReset();
  vi.spyOn(store, "calendarEvents").mockImplementation(async (from, to) => ({ events: [...there.values()].filter((x) => x.e.start < to && x.e.end > from).map((x) => structuredClone(x.e)), warnings: [] }));
  vi.spyOn(store, "calendarSender").mockImplementation(async () => async (action, b) => {
    const body = structuredClone(b); calls.push({ action, b: body }); if (offline?.test(action)) throw new TypeError("Failed to fetch");
    const out = structuredClone(act_(action, body)); if (silent?.test(action)) return await new Promise<Body>(() => undefined); if (lost?.test(action)) throw new CalendarError("No answer from Google, so Kanbo can't tell whether it was saved.", 502, "unavailable"); return out;
  });
});
afterEach(() => { cleanup(); clearTaskDrafts(); forgetCalendar(); clearUndo(); wide.back(); vi.useRealTimers(); });

describe("something new that was on its way when the page was loaded again", () => {
  const onItsWay = async () => { await show(); await fresh(); type("Title", "Plan the launch"); type("Ask somebody", "ada@people.example"); silent = /create/; await press(/^Add event/); expect(titles()).toEqual(["primary: Plan the launch"]); };
  it("is there in the same words: it was added, nothing of it is kept, and nothing is said before that's known", async () => {
    await onItsWay(); const was = sessionStorage.getItem(KEPT); expect(was).toContain("Plan the launch"); silent = /made/; cleanup(); clearTaskDrafts(); forgetCalendar(); sessionStorage.setItem(KEPT, was!); await show(); expect(sent("made")).toHaveLength(1); expect(messages()).toEqual([]);
    await reload(); expect(messages()).toEqual(["“Plan the launch” was added after all."]); await fresh(); expect(right().queryByRole("button", { name: "Go on with it" })).toBeNull(); expect(mail).toHaveLength(1);
  });
  it("gone on with in other words, it's the one that's there that changes", async () => {
    await onItsWay(); type("Title", "Plan the launch, part two"); type("Place", "Studio 2"); await reload(); expect(messages()).toEqual(["“Plan the launch, part two” was added as you first had it. Kanbo keeps what you changed since."]);
    await press("Go on", screen); expect(field("Place").value).toBe("Studio 2"); await press(/^Add event/); expect([...there.values()].map((x) => [x.e.title, x.e.location])).toEqual([["Plan the launch, part two", "Studio 2"]]); expect(mail.filter((m) => m.startsWith("invite"))).toHaveLength(1);
  });
  it("gone on with into another calendar, there's still one; and the same after a second reload", async () => {
    await onItsWay(); type("Place", "Studio 2"); await reload(); await press("Go on", screen); await pickCalendar("Team"); silent = /create/; await press(/^Add event/); expect(titles()).toEqual(["team: Plan the launch"]); expect(sent("create")[1].tried).toEqual([{ connection: "g", calendar: "primary" }]);
    type("Notes", "Bring the plan"); await reload(); expect(messages()[0]).toMatch(/^“Plan the launch” was added/); await press("Go on", screen); await pickCalendar("Robin"); await press(/^Add event/); expect(titles()).toEqual(["primary: Plan the launch"]); expect(sent("create")[2].tried).toHaveLength(2);
    expect(mail.filter((m) => m.startsWith("invite"))).toHaveLength(1);
  });
  it("isn't there: it isn't added yet; added now, it has the id it had", async () => {
    await onItsWay(); there.clear(); await reload(); expect(messages()).toEqual(["“Plan the launch” isn't added yet. Kanbo keeps it."]); await press("Go on", screen); await press(/^Add event/); expect(titles()).toEqual(["primary: Plan the launch"]); expect(sent("create")[1].key).toBe(sent("create")[0].key);
  });
  it("nobody can tell: that's what it says, and it's asked again at the next reload, wherever it was put", async () => {
    await onItsWay(); offline = /made/; await reload(); expect(messages()).toEqual(["Kanbo couldn't find out whether “Plan the launch” was added. It keeps what you wrote."]); offline = null; await reload(); expect(messages()).toEqual(["“Plan the launch” was added after all."]);
  });
  it("closed while it was on its way: it's looked for all the same", async () => {
    await onItsWay(); await press("Cancel"); there.clear(); await fresh(); type("Title", "Another"); await reload(); await fresh(); const line = () => right().queryByText(/Plan the launch|Another/)?.textContent ?? "", seen = [line()]; await press("Go on with it"); await press("Cancel"); await nap();
    expect(sent("made")[0].key).toBe(sent("create")[0].key); expect(`${seen} ${messages()} ${sessionStorage.getItem(KEPT)}`).toMatch(/Plan the launch/); expect(sessionStorage.getItem(KEPT)).toContain("Another");
  });
  it("typed in on its way, closed, and then refused: the newest words are kept", async () => {
    await show(); await fresh(); type("Title", "Lunch"); let no!: () => void; vi.mocked(store.calendarSender).mockImplementationOnce(async () => async () => await new Promise((_, x) => { no = () => x(new CalendarError("Google said no.", 400, "wrong")); }));
    await press(/^Add event/); type("Title", "Lunch with Kit"); await press("Cancel"); await act(async () => { no(); }); await nap(); expect(messages()).toContain("“Lunch with Kit” isn't added yet. Kanbo keeps it."); await press("Go on", screen); expect(field("Title").value).toBe("Lunch with Kit");
  });
  it("that nobody can tell is only said for as long as it's so: closed then, and it's there, the one message takes the other's place", async () => {
    await show(); await fresh(); type("Title", "Lunch"); lost = /create/; await press(/^Add event/); expect(messages()).toHaveLength(1); expect(messages()[0]).toMatch(/can't tell|No answer/); await press("Cancel"); await waitFor(() => expect(messages()).toEqual(["“Lunch” was added after all."]));
  });
  it("…and adding it again, with an answer this time, takes it away too", async () => { await show(); await fresh(); type("Title", "Lunch"); lost = /create/; await press(/^Add event/); await press(/^Add event/); expect(messages()).toHaveLength(1); lost = null; await press(/^Add event/); expect(messages().join()).not.toMatch(/can't tell|No answer/); expect(titles()).toEqual(["primary: Lunch"]); });
  it("refused outright, it was never sent as far as anybody has to ask", async () => {
    await show(); await fresh(); type("Title", "Lunch"); const real = vi.mocked(store.calendarSender).getMockImplementation()!; vi.mocked(store.calendarSender).mockImplementation(async () => async () => { throw new CalendarError("Google said no.", 400, "wrong"); }); await press(/^Add event/); vi.mocked(store.calendarSender).mockImplementation(real);
    await reload(); expect(sent("made")).toEqual([]); expect(messages()).toEqual(["“Lunch” isn't added yet. Kanbo keeps it."]);
  });
});

describe("something that was kept, while nobody knows the calendars yet", () => {
  const halfWritten = async () => { await show(); await fresh(); type("Title", "Plan the launch"); type("Ask somebody", "ada@people.example,"); type("Place", "Room 4"); };
  it("is only offered when they're known, and is an event then", async () => {
    await halfWritten(); const r = await reload({ c: [], known: false }); expect(messages()).toEqual([]); await fresh(); expect(right().queryByRole("button", { name: "Go on with it" })).toBeNull(); await press("Cancel"); r.rerender(<Page />); await nap(); expect(messages()).toEqual(["“Plan the launch” isn't added yet. Kanbo keeps it."]);
    await press("Go on", screen); await press(/^Add event/); expect(titles()).toEqual(["primary: Plan the launch"]); expect(mail).toHaveLength(1); expect(made).not.toHaveBeenCalled();
  });
  it("…also one that was closed: no form offers it before that", async () => {
    await halfWritten(); await press("Cancel"); await reload({ c: [], known: false }); await fresh(); expect(right().queryByRole("button", { name: "Go on with it" })).toBeNull(); await press("Cancel"); await reload(); await fresh(); await press("Go on with it"); expect(field("Place").value).toBe("Room 4");
  });
  it("outlives a second reload before that", async () => { await halfWritten(); await reload({ c: [], known: false }); await reload({ c: [], known: false }); await reload(); expect(messages()).toEqual(["“Plan the launch” isn't added yet. Kanbo keeps it."]); });
  it("there's none to write in: it says so, keeps it, and makes no task of it by itself", async () => {
    await halfWritten(); await reload({ c: [], known: true }); expect(messages()[0]).toMatch(/^“Plan the launch” isn't added yet, and there's no calendar here to add it to\. Kanbo keeps it\.$/); await press("Go on", screen);
    expect(box()!.getAttribute("aria-label")).toBe("New event"); expect(right().getByText(/There's no calendar Kanbo can add this to/)).toBeTruthy(); type("Title", "Plan the launch!"); await act(async () => { key("Enter"); key("Enter", { metaKey: true }); }); await nap(); expect(made).not.toHaveBeenCalled(); expect(sent("create")).toEqual([]);
    await press("Connect a calendar"); expect(settings).toHaveBeenCalled(); expect(sessionStorage.getItem(KEPT)).toContain("Room 4"); await press("Task"); await press(/^Add task/); expect(made).toHaveBeenCalledTimes(1);
  });
});
it("Go on with one that was kept, while another is being written: that one is kept too", async () => {
  await show(); await fresh(); type("Title", "First"); await press("Cancel"); await fresh(); type("Title", "Second"); type("Ask somebody", "May"); await press("Go on", screen); expect(field("Title").value).toBe("First"); expect(field("Ask somebody").value).toBe("");
  await press("Go on", screen); expect(field("Title").value).toBe("Second");
});

describe("an answer, and ⌘Z", () => {
  const host = { organizer: true as const }, mine: EventPerson = { ...robin("yes"), ...host }, kit: EventPerson = { email: "kit@people.example", name: "Kit Lane", rsvp: "yes" };
  const review = () => put("Review", { attendees: [mine, kit] }), pitch = (o: Partial<ExternalEvent> = {}) => put("Pitch", { start: day(4, 14), end: day(4, 15), canEdit: false, attendees: [ada, robin("asked")], mine: "asked", ...o });
  const moved = async () => { await open(/^Review/); type("Place", "Room 4"); await press(/^Save/); await press("Save", dialog()); mail = []; };
  it("where there was none before, it's said that it can't be taken back, and nothing from before it is either", async () => {
    review(); pitch(); await show(); await moved(); await open(/^Pitch/); await press("No"); expect(messages()).toContain("You said no to “Pitch”. Ada Park has been told."); expect(screen.getByRole("button", { name: "Show it" })).toBeTruthy(); mail = [];
    for (let i = 0; i < 2; i++) { await cmdZ(); expect(messages()).toContain("You said no to “Pitch”. That can't be taken back from here."); } await act(async () => { expect(undoLast()).toBe(false); }); await nap();
    expect(mail).toEqual([]); expect(there.get("Review")!.e.location).toBe("Room 4"); expect(there.get("Pitch")!.e.mine).toBe("no");
  });
  it("where there was one, ⌘Z sends that again, and only then the change before it goes", async () => {
    review(); pitch({ attendees: [ada, robin("yes")], mine: "yes" }); await show(); await moved(); await open(/^Pitch/); await press("No"); await cmdZ(); expect(there.get("Pitch")!.e.mine).toBe("yes"); expect(there.get("Review")!.e.location).toBe("Room 4"); await cmdZ(); expect(there.get("Review")!.e.location ?? "").toBe("");
  });
  it("the same answer again with a note is one too: the note goes, and the answer stays", async () => {
    review(); pitch({ attendees: [ada, robin("yes")], mine: "yes" }); await show(); await moved(); await open(/^Pitch/); await press("Add a note"); type("A note with your answer", "Ten minutes late"); await press("Yes"); expect(there.get("Pitch")!.e.attendees![1].note).toBe("Ten minutes late");
    await cmdZ(); expect(there.get("Pitch")!.e).toMatchObject({ mine: "yes", attendees: [ada, { rsvp: "yes" }] }); expect(there.get("Pitch")!.e.attendees![1].note).toBeUndefined(); expect(there.get("Review")!.e.location).toBe("Room 4");
  });
  it("a note that was there and is emptied goes", async () => {
    pitch({ attendees: [ada, robin("yes", "Ten minutes late")], mine: "yes" }); await show(); await open(/^Pitch/); await press("Add a note"); type("A note with your answer", ""); await press("Yes"); expect(sent("answer")[0].note).toBe(""); expect(there.get("Pitch")!.e.attendees![1].note).toBeUndefined();
  });
  it("for all of a series there's no way back: nobody knows what each day had", async () => {
    for (const [i, a] of (["yes", "yes", "maybe", "yes"] as const).entries()) put(`s_${4 + i}`, { title: "Standup", start: day(4 + i), end: day(4 + i, 9, 30), series: "s", canEdit: false, attendees: [ada, robin(a)], mine: a });
    await show(); await open(/^Standup.*Wednesday/); await press("No"); fireEvent.click(dialog().getByLabelText("All of them")); await press("Answer", dialog()); expect(messages()).toContain("You said no to all of “Standup”. Ada Park has been told."); expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await cmdZ(); expect(messages()).toContain("You said no to all of “Standup”. That can't be taken back from here."); expect(mail).toEqual(["no to all “Standup”"]);
  });
});

describe("Discard", () => {
  it("starts every field afresh: a name half typed, a time nobody can read, a note", async () => {
    put("Review", { canEdit: true, attendees: [ada, robin("yes")], mine: "yes", description: "The <b>plan</b>" }); await show(); await open(/^Review/); type("Place", "Room 4"); await press("Change the notes"); type("Starts", "13.45pm"); act(() => field("Starts").blur()); type("Ask somebody", "Maya"); await press("Add a note"); type("A note with your answer", "Late"); expect(right().getByRole("alert")).toBeTruthy();
    await press("Discard"); expect([field("Ask somebody").value, field("Starts").value, right().queryByRole("alert"), right().queryByLabelText("A note with your answer"), right().queryByLabelText("Notes", { selector: "textarea" })]).toEqual(["", "10:30", null, null, null]); expect(box()!.contains(document.activeElement)).toBe(true);
    type("Title", "Review, Q1"); await press(/^Save/); await press("Save", dialog()); expect(sent("change").map((b) => b.event)).toEqual([{ title: "Review, Q1" }]);
  });
});

describe("a change that was on its way when the page was loaded again", () => {
  const saving = async (name: RegExp, which?: RegExp) => { silent = /change/; await press(/^Save/); if (which) { fireEvent.click(dialog().getByLabelText(which)); await press("Save", dialog()); } void name; };
  const series = () => { for (let d = 4; d < 9; d++) put(`s_${d}`, { title: "Standup", start: day(d), end: day(d, 9, 30), series: "s", repeat: undefined }); };
  const cut = async () => { series(); await show(); await open(/^Standup.*Wednesday/); type("Title", "Standup, shorter"); await saving(/Standup/, /those after/); expect(there.has("s_6")).toBe(false); };
  it("has been made: nothing is said of it, and nothing is kept; only what was typed since is", async () => {
    put("Review"); await show(); await open(/^Review/); type("Title", "Review two"); await saving(/Review/); await reload(); expect(strip()).toBeNull(); expect(sessionStorage.getItem(KEPT)).toBeNull();
    await open(/^Review/); type("Title", "Review three"); await saving(/Review/); type("Place", "Room 4"); silent = /event/; const was = sessionStorage.getItem(KEPT)!; cleanup(); clearTaskDrafts(); forgetCalendar(); sessionStorage.setItem(KEPT, was); await show(); expect(strip()).toBeNull(); await reload();
    expect(strip()!.textContent).toMatch(/^Your changes to “Review three” aren't saved/); await press("Go on", screen); expect(right().getByText("You've changed the place.")).toBeTruthy();
  });
  it("hasn't: it isn't saved, and can be again. Nor was it when only the question was up", async () => {
    put("Review"); await show(); await open(/^Review/); type("Title", "Review two"); await saving(/Review/); there.get("Review")!.e.title = "Review"; await reload(); expect(strip()!.textContent).toMatch(/^Your changes to “Review” aren't saved/); await press("Go on", screen); await press(/^Save/); expect(there.get("Review")!.e.title).toBe("Review two");
    put("Asked", { start: day(4, 14), end: day(4, 15), attendees: [{ ...robin("yes"), organizer: true }, { email: "kit@people.example", name: "Kit" }] }); await reload(); await open(/^Asked/); type("Title", "Asked two"); await press(/^Save/); calls = []; await reload(); expect(strip()!.textContent).toMatch(/^Your changes to “Asked” aren't saved/); expect(sent("event")).toEqual([]);
  });
  it("stands there under another id: that one is opened, and nothing makes a second one", async () => {
    await cut(); await reload(); await waitFor(() => expect(field("Title").value).toBe("Standup, shorter")); expect(strip()).toBeNull(); expect(right().queryByRole("button", { name: /^Save/ })).toBeNull(); expect(there.size).toBe(5); expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
  it("…with what was typed since", async () => { await cut(); type("Place", "Room 4"); await reload(); await waitFor(() => expect(field("Title").value).toBe("Standup, shorter")); expect(field("Place").value).toBe("Room 4"); expect(right().getByText("You've changed the place.")).toBeTruthy(); });
  it("nobody can tell: that's said, and it never becomes something new", async () => {
    await cut(); for (const [r, x] of [...there]) if (x.e.title === "Standup, shorter") there.get(r)!.e.title = "Short standup"; await reload(); const words = "Kanbo can't tell whether your change to “Standup” was saved. Look at it in the calendar."; expect(strip()!.textContent).toContain(words);
    await press("Go on", screen); expect(screen.queryByRole("button", { name: /^Add event/ })).toBeNull(); expect(strip()!.textContent).toContain(words); expect(messages().join()).toMatch(/can't find “Standup” there/); expect(screen.getByRole("button", { name: "Copy it" })).toBeTruthy(); await reload(); expect(strip()!.textContent).toContain(words);
  });
  it("no connection: the same, and with one again Go on goes on", async () => {
    put("Review"); await show(); await open(/^Review/); type("Title", "Review two"); await saving(/Review/); type("Place", "Room 4"); offline = /event/; await reload(); expect(strip()!.textContent).toMatch(/can't tell whether your change to “Review” was saved/); await press("Go on", screen); expect(strip()!.textContent).toMatch(/can't tell/); offline = null; await press("Go on", screen); expect(field("Title").value).toBe("Review two"); expect(right().getByText("You've changed the place.")).toBeTruthy();
  });
  it("somebody else has changed it since: it opens with what was typed, and says what it would be put in place of", async () => {
    put("Review", { location: "Room 1" }); await show(); await open(/^Review/); type("Title", "Review two"); type("Place", "Room 4"); await saving(/Review/); there.get("Review")!.e.location = "Room 9"; await reload(); expect(strip()!.textContent).toMatch(/can't tell whether your change to “Review” was saved/);
    await press("Go on", screen); expect([field("Title").value, field("Place").value]).toEqual(["Review two", "Room 4"]); expect(box()!.textContent).toMatch(/The place changed in the calendar meanwhile/);
  });
  it("without a reload too: the answer got lost, and the days have other ids by now", async () => {
    series(); await show(); await open(/^Standup.*Wednesday/); type("Title", "Standup, shorter"); lost = /change/; await press(/^Save/); fireEvent.click(dialog().getByLabelText(/those after/)); await press("Save", dialog()); lost = null; if (box()) { leave(); await act(async () => { key("Escape"); }); } await nap(40); expect(strip()!.textContent).toMatch(/can't tell/);
    await press("Go on", screen); expect(screen.queryByRole("button", { name: /^Add event/ })).toBeNull(); expect(field("Title").value).toBe("Standup, shorter"); expect(there.size).toBe(5);
  });
});

describe("what was written while the days went by another zone's clock", () => {
  /** Z, its town, Enter */
  const look = async (town: string) => { leave(); key("z"); await nap(); const el = screen.getByRole("combobox", { name: "Find a time zone" }); fireEvent.change(el, { target: { value: town } }); await act(async () => { fireEvent.keyDown(el, { key: "Enter" }); }); await nap(); };
  const starts = () => (right().getByLabelText("Starts") as HTMLInputElement).value, line = () => document.querySelector(".kcp-zoneline")?.textContent ?? "";
  const inTokyo = async () => { await show(); await look("Tokyo"); expect(line()).toContain("Tokyo"); await fresh(); type("Title", "Dentist friday 3pm"); expect(starts()).toBe("15:00"); };
  const moment = () => [...there.values()].map((x) => new Date(x.e.start).toISOString());
  it("closed and gone on with there: the same form, with its time", async () => {
    await inTokyo(); await press("Cancel"); expect(messages()).toEqual(["“Dentist friday 3pm” isn't added yet. Kanbo keeps it."]); await press("Go on", screen); expect(field("Title").value).toMatch(/^Dentist/); expect(starts()).toBe("15:00");
    await press(/^Add event/); expect(moment()).toEqual([day(8, 6)]);
  });
  it("gone on with after a reload, by one's own clock again: it's the same moment", async () => {
    await inTokyo(); await reload(); expect(line()).toBe(""); await press("Go on", screen);
    // (its form goes by the clock it was begun on, and says so)
    expect(starts()).toBe("15:00"); expect(right().getByRole("button", { name: /^Time zone: Tokyo/ })).toBeTruthy(); await press(/^Add event/); expect(moment()).toEqual([day(8, 6)]);
  });
  it("put aside there, and gone on with in a new one by one's own clock: it's still the moment it was written for", async () => {
    await inTokyo(); await press("Cancel"); await press("Back to London", screen); await fresh(); await press("Go on with it"); await press(/^Add event/); expect(titles()).toEqual(["primary: Dentist"]); expect(moment()).toEqual([day(8, 6)]);
  });
  it("sent there, and never answered: it's known for what was sent", async () => {
    await inTokyo(); silent = /create/; await press(/^Add event/); expect(moment()).toEqual([day(8, 6)]); await reload(); expect(messages()).toEqual(["“Dentist friday 3pm” was added after all."]);
  });
  it("turned while it's open, it's still being written: nothing is put aside", async () => {
    await show(); await fresh(); type("Title", "Dentist friday 3pm"); await look("Tokyo"); expect(messages()).toEqual([]); expect(right().getByRole("button", { name: /^Time zone: London/ })).toBeTruthy(); await press(/^Add event/); expect(moment()).toEqual([day(8, 15)]); await fresh(); expect(right().queryByRole("button", { name: "Go on with it" })).toBeNull();
  });
});
