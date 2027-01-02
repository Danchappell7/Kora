import { useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventPerson, ExternalEvent, Project, Task } from "../../data/types";
import { PROJECTS } from "../../data/data";
import type { CalAccount, CalendarData } from "../../lib/cal/types";
import { addDays, dayAt, localZone } from "../../lib/cal/days";
import { screenOf } from "../../test/screen";
import { CalendarError } from "../../data/store";
import { ToastProvider, useToast } from "../Toast";
import { CalendarPage } from "./CalendarPage";
import { accounts, event, usePretend, type Asked } from "./panel/pretendCal";
import { useEdits } from "./panel/useEdits";
import { useAskHow } from "./useAskHow";
import { BlockMenu } from "./BlockMenu";
import { cleanPrefs, DEFAULTS } from "../../lib/cal/prefs";
import { eventBlock, taskBlock } from "../../lib/cal/blocks";
import type { MenuProps } from "./parts";
import { carry, edit, forget, keepNote, putAside, renew, sending, useUnsaved } from "./panel/unsaved";
import { formOf } from "../../lib/cal/fields";

// (the page whole, with calendars that aren't there: what somebody does in a panel, and what's asked of the calendar for it)
let events: ExternalEvent[], opts: { accounts?: CalAccount[]; writes?: boolean; asked: Asked[]; refuse: { now?: string; reason?: string } }, warn: Partial<CalendarData>;
vi.mock("../../lib/cal/useCalendar", () => ({ useCalendar: () => { const d = usePretend(events, opts); return { ...d, ...warn }; } }));

const AT = new Date("2027-01-04T09:53:00Z"), zone = localZone(), today = dayAt(AT.getTime(), zone), me = "robin";
const people = [{ id: "robin", name: "Robin Hale", email: "robin@people.example" }, { id: "ada", name: "Ada Park", email: "ada@people.example" }, { id: "ben", name: "Ben Osei", email: "ben@people.example" }];
const organised: EventPerson[] = [{ email: "robin@people.example", name: "Robin Hale", self: true, organizer: true }, { email: "ada@people.example", name: "Ada Park", rsvp: "yes" }];
const today10 = { start: `${today}T10:30:00Z`, end: `${today}T11:30:00Z` };
const task = (o: Partial<Task>): Task => ({ id: "t1", title: "Write the brief", status: "todo", assigneeId: me, projectId: PROJECTS[0]?.id ?? "p", ...o }) as Task;

let screenIs: ReturnType<typeof screenOf>;
const created = vi.fn(), patched = vi.fn(), settings = vi.fn(), extract = vi.fn();
function Page({ tasks: first = [], readOnly = false }: { tasks?: Task[]; readOnly?: boolean }) {
  const [tasks, setTasks] = useState(first), [scope, setScope] = useState<"mine" | "team">("mine");
  return <ToastProvider><CalendarPage tasks={tasks} projects={PROJECTS as Project[]} people={people} me={me} connections={[]} scope={scope} onScope={setScope} readOnly={readOnly} onOpenTask={() => undefined}
    onPatchTask={(id, p) => { patched(id, p); setTasks((all) => all.map((t) => (t.id === id ? { ...t, ...p } : t))); }} onToggleTask={() => undefined} onCreateTask={created} onOpenSettings={settings} onExtract={extract} /></ToastProvider>;
}
const show = (p: Parameters<typeof Page>[0] = {}) => render(<Page {...p} />);
const asked = (what: string) => opts.asked.filter((a) => a.what === what);
const right = () => within(document.querySelector<HTMLElement>(".kcal-detail, .kcp-sheet.kcp-detail")!);
/** chosen from the panel's own list of today, whatever the days beside it look like */
const open = async (title = "Budget review") => { fireEvent.click(right().getByRole("button", { name: new RegExp(title) })); await waitFor(() => expect(right().getByRole("button", { name: "Close" })).toBeTruthy()); };
const save = async () => { await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Save/ })); }); };
const pick = async (field: RegExp, item: string | RegExp) => { fireEvent.click(right().getByRole("button", { name: field })); await act(async () => { fireEvent.click(within([...document.querySelectorAll<HTMLElement>("[data-kpop]")].slice(-1)[0]).getByText(item)); }); };
const field = (name: string) => right().getByLabelText(name, { selector: "input, textarea" }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const onWithIt = () => fireEvent.click(right().getByRole("button", { name: "Go on with it" }));
const key = (k: string, o: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...o });
const dialog = () => within(screen.getAllByRole("dialog").slice(-1)[0]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AT }); localStorage.clear(); sessionStorage.clear(); screenIs = screenOf(1600); warn = {};
  events = [event({ ...today10 })]; opts = { asked: [], refuse: {} };
  [created, patched, settings, extract].forEach((f) => f.mockClear());
});
afterEach(() => { cleanup(); act(() => { forget("g1:e1"); forget("g1:e2"); forget("g1:e1-moved"); keepNote("g1:e1", null); putAside(null); }); screenIs.back(); vi.useRealTimers(); });

describe("changing an event", () => {
  it("gathers what's changed and sends it once, and only that", async () => {
    show(); await open();
    type("Title", "Budget review, again"); type("Place", "Room 3");
    expect(asked("change")).toHaveLength(0);
    await pick(/^Shown as/, "Free"); await pick(/^Who can see it/, "Private"); await pick(/^Reminders/, "10 min before"); await pick(/^Repeat/, "Every day");
    expect(right().getByRole("status").textContent).toBe("You've changed 6 things."); expect(right().getByRole("button", { name: "Discard" })).toBeTruthy(); await save();
    await waitFor(() => expect(asked("change")).toHaveLength(1));
    expect(asked("change")[0].patch).toEqual({ title: "Budget review, again", location: "Room 3", free: true, privacy: "private", reminders: [10], repeat: "FREQ=DAILY" });
    await waitFor(() => expect(screen.queryByText(/You've changed/)).toBeNull());
  });
  it("takes a space at the end, for the word that comes after it, and a space alone is nothing to save", async () => {
    show(); await open(); type("Title", "Budget review "); expect(field("Title").value).toBe("Budget review "); expect(screen.queryByText(/You've changed/)).toBeNull();
    fireEvent.click(right().getByRole("button", { name: "Close" })); expect(screen.queryByText(/aren't saved/)).toBeNull();
  });
  it("moves the end with the start, and says both", async () => {
    show(); await open();
    fireEvent.focus(field("Starts")); type("Starts", "2pm"); fireEvent.blur(field("Starts"));
    expect(field("Ends").value).toBe("15:00");
    await save(); await waitFor(() => expect(asked("change")[0]?.patch?.when).toMatchObject({ start: `${today}T14:00:00.000Z`, end: `${today}T15:00:00.000Z` }));
  });
  it("makes it a whole day, with the same last day", async () => {
    show(); await open(); fireEvent.click(field("Whole day")); await save();
    await waitFor(() => expect(asked("change")[0]?.patch).toEqual({ when: { day: today, endDay: today } }));
  });
  it("asks people in by name or address, and says they're emailed", async () => {
    show(); await open(); fireEvent.focus(field("Ask somebody")); type("Ask somebody", "ad"); fireEvent.keyDown(field("Ask somebody"), { key: "Enter" });
    type("Ask somebody", "sam@gantry.example,"); await save();
    fireEvent.click(dialog().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(asked("change")).toHaveLength(1));
    expect(asked("change")[0].patch).toEqual({ people: [{ email: "ada@people.example", name: "Ada Park" }, { email: "sam@gantry.example" }] });
    expect(asked("change")[0].how).toMatchObject({ tell: true });
  });
  it("keeps what was typed when it's refused, says why, and lets it be tried again", async () => {
    opts.refuse.now = "Somebody changed this event a moment ago."; show(); await open(); type("Title", "Kept"); await save();
    expect(await screen.findByText("Somebody changed this event a moment ago.")).toBeTruthy(); expect(field("Title").value).toBe("Kept");
    await save(); await waitFor(() => expect(asked("change")).toHaveLength(2)); await waitFor(() => expect(screen.queryByText(/You've changed/)).toBeNull());
  });
  it("loses nothing typed when something else is chosen, and has the way back", async () => {
    events.push(event({ id: "g1:e2", title: "Lunch", start: `${today}T12:00:00Z`, end: `${today}T13:00:00Z` })); show(); await open(); type("Title", "Half typed");
    act(() => { key("Escape"); }); await open("Lunch"); expect(field("Title").value).toBe("Lunch");
    const strip = screen.getByText(/Your changes to “Budget review” aren't saved/).closest("div")!;
    fireEvent.click(within(strip).getByRole("button", { name: "Go on" })); await waitFor(() => expect(field("Title").value).toBe("Half typed"));
    fireEvent.click(right().getByRole("button", { name: "Discard" })); expect(field("Title").value).toBe("Budget review"); expect(asked("change")).toHaveLength(0);
  });
  it("undoes what was saved, with its message or ⌘Z, and only once", async () => {
    show(); await open(); type("Title", "New name"); await save(); await waitFor(() => expect(asked("change")).toHaveLength(1));
    // (its message is up: ⌘Z is the app's, which does what the message would)
    act(() => { (document.activeElement as HTMLElement)?.blur(); }); await act(async () => { key("z", { metaKey: true }); }); expect(asked("change")).toHaveLength(1);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Undo" })); });
    await waitFor(() => expect(asked("change")).toHaveLength(2)); expect(asked("change")[1].patch).toEqual({ title: "Budget review" });
    act(() => { (document.activeElement as HTMLElement)?.blur(); }); await act(async () => { key("z", { metaKey: true }); }); expect(asked("change")).toHaveLength(2);
  });
  it("can be read when it can't be changed, and answered still", async () => {
    events = [event({ ...today10, canEdit: false, canInvite: false, mine: "asked", location: "Room 2", attendees: [{ ...organised[1], organizer: true }, { email: "robin@people.example", name: "Robin Hale", self: true, rsvp: "asked" }] })];
    show(); await open(); expect(right().queryByLabelText("Title")).toBeNull(); expect(right().getByText("Only Ada Park can change it.")).toBeTruthy(); expect(right().getByRole("link", { name: "Room 2" }).getAttribute("rel")).toBe("noopener noreferrer");
    fireEvent.click(right().getByRole("button", { name: "Add a note" })); type("A note with your answer", "Ten minutes late"); await act(async () => { fireEvent.click(right().getByRole("button", { name: "Maybe" })); });
    await waitFor(() => expect(asked("answer")[0]).toMatchObject({ to: "maybe", how: { which: "this", note: "Ten minutes late" } }));
    expect(right().getByRole("button", { name: "Maybe" }).getAttribute("aria-pressed")).toBe("true");
  });
  it("offers a link only where it's a safe one", async () => {
    events = [event({ ...today10, join: { url: "javascript:alert(1)", name: "Call" }, link: "javascript:alert(2)", location: "javascript:alert(3)" })];
    show(); await open(); expect([...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")).filter((h) => !/^(https?:|mailto:)/.test(h!))).toEqual([]); expect(right().queryByText(/^Join/)).toBeNull();
  });
  it("moves it to another calendar, with what was typed", async () => {
    show(); await open(); type("Title", "Typed first"); await pick(/^Calendar/, "Northwind Studio");
    await waitFor(() => expect(asked("moveTo")[0]?.to).toBe("g1|studio")); expect(field("Title").value).toBe("Typed first");
    fireEvent.click(right().getByRole("button", { name: /^Calendar/ })); expect(within(document.querySelector<HTMLElement>("[data-kpop]")!).getByText("Work")).toBeTruthy();
    expect(screen.getByText(/In another account it's made again there and deleted here/)).toBeTruthy();
  });
  it("somebody else's goes only to another calendar of the same account", async () => {
    events = [event({ ...today10, attendees: [{ email: "ada@people.example", name: "Ada Park", organizer: true }, { email: "robin@people.example", name: "Robin Hale", self: true }] })];
    show(); await open(); fireEvent.click(right().getByRole("button", { name: /^Calendar/ })); expect(within(document.querySelector<HTMLElement>("[data-kpop]")!).queryByText("Work")).toBeNull();
  });
});

describe("what's asked before it's sent", () => {
  const series = () => { events = [event({ ...today10, series: "s1", repeat: "FREQ=WEEKLY;BYDAY=MO", attendees: organised })]; };
  it("nothing, where there's nothing to choose", async () => { show(); await open(); type("Title", "Quiet"); await save(); await waitFor(() => expect(asked("change")[0]?.how).toEqual({ which: "this", tell: false })); expect(screen.queryByRole("dialog")).toBeNull(); });
  it("which of a series, and whether the guests are emailed", async () => {
    series(); show(); await open(); type("Title", "Standup"); await save();
    fireEvent.click(dialog().getByLabelText("This one and those after it")); fireEvent.click(dialog().getByLabelText("Email the guest about it")); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); });
    await waitFor(() => expect(asked("change")[0]?.how).toMatchObject({ which: "following", tell: false }));
  });
  it("never how it repeats for only one of them", async () => {
    series(); show(); await open(); await pick(/^Repeat/, "Every day"); await save();
    expect(dialog().queryByLabelText("Only this one")).toBeNull(); expect(dialog().getByLabelText("All of them")).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" })); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(asked("change")).toHaveLength(0); expect(right().getByText(/You've changed how it repeats/)).toBeTruthy();
  });
  it("not about the guests, for what they never see", async () => {
    events = [event({ ...today10, attendees: organised })]; show(); await open(); await pick(/^Reminders/, "None"); await save();
    await waitFor(() => expect(asked("change")[0]?.how).toMatchObject({ tell: false })); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("Outlook always emails them: it says so and offers no choice", async () => {
    events = [event({ ...today10, provider: "microsoft", connectionId: "m1", attendees: organised })]; show(); await open(); type("Title", "Kick-off"); await save();
    expect(dialog().getByText(/It can't be told not to/)).toBeTruthy(); expect(dialog().queryByRole("checkbox")).toBeNull();
    await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); }); await waitFor(() => expect(asked("change")[0]?.how).toMatchObject({ tell: true }));
  });
});

describe("days of a series that were changed by themselves", () => {
  const words = "2 days of this series were changed by themselves. If you go on, they go back to the series' own time and words.", refused = () => { opts.refuse = { now: words, reason: "changed_days" }; };
  const later = async () => { events = [event({ ...today10, series: "s1", repeat: "FREQ=WEEKLY;BYDAY=MO" })]; const at = show(); await open(); type("Title", "Standup"); await save(); fireEvent.click(dialog().getByLabelText("This one and those after it")); refused(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); }); return at; };
  it("it's asked once, in the server's words, and Go on sends the same again with that said", async () => {
    await later(); expect(await screen.findByText(words)).toBeTruthy(); expect(screen.queryByText("Saved")).toBeNull(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Go on" })); });
    await waitFor(() => expect(asked("change").map((a) => [a.patch, a.how])).toEqual([[{ title: "Standup" }, { which: "following", tell: false }], [{ title: "Standup" }, { which: "following", tell: false, anyway: true }]])); expect(screen.queryByRole("dialog")).toBeNull(); expect(await screen.findByText("Saved “Budget review”. That can't be taken back from here.")).toBeTruthy();
  });
  it("Cancel leaves it all as it was, with what was typed", async () => {
    await later(); await screen.findByText(words); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Cancel" })); }); expect(asked("change")).toHaveLength(1); expect(screen.queryByText("Saved")).toBeNull(); expect(field("Title").value).toBe("Standup");
  });
  it("somebody who has left the page by then is told that it wasn't done", async () => {
    let say!: (e: unknown) => void; const no = { p: new Promise<never>((_, b) => { say = b; }), no: (e: unknown) => say(e) }, edits = () => { const { ask, asking } = useAskHow(), t = useToast(), e = useEdits({ data: { change: () => no.p } as unknown as CalendarData, ask, toast: t, zone, now: () => undefined }); return <><button type="button" onClick={() => { void e.change(event({ ...today10 }), { title: "x" }); }}>Go</button>{asking}</>; };
    const E = edits, All = ({ on }: { on: boolean }) => <ToastProvider>{on && <E />}</ToastProvider>, at = render(<All on />); await act(async () => { fireEvent.click(screen.getByText("Go")); }); at.rerender(<All on={false} />);
    await act(async () => { no.no(new CalendarError(words, 409, "changed_days")); }); expect(await screen.findByText(/“Budget review” is as it was: .* Kanbo has to ask you first/)).toBeTruthy();
  });
  it("to another calendar too; and several at once are asked about together", async () => {
    show(); await open(); refused(); await pick(/^Calendar/, "Work"); expect(await screen.findByText(words)).toBeTruthy(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Go on" })); }); await waitFor(() => expect(asked("moveTo").map((a) => a.how?.anyway)).toEqual([undefined, true])); cleanup();
    const sent: [string, boolean][] = [], data = { change: async (e: ExternalEvent, _p: object, h: { anyway?: true }) => { sent.push([e.id, !!h.anyway]); if (!h.anyway) throw new CalendarError(`${e.id}: ${words}`, 409, "changed_days"); return e; } } as unknown as CalendarData;
    const Two = () => { const { ask, asking } = useAskHow(), t = useToast(), e = useEdits({ data, ask, toast: t, zone, now: () => undefined }); return <><button type="button" onClick={() => { void e.changeAll(["a", "b"].map((id) => ({ e: event({ ...today10, id, title: id }), patch: { title: "x" } })), "Moved 2 things", () => []); }}>Go</button>{asking}</>; };
    render(<ToastProvider><Two /></ToastProvider>); await act(async () => { fireEvent.click(screen.getByText("Go")); });
    for (const id of ["a", "b"]) expect(dialog().getByText(new RegExp(`${id}: 2 days of this series`))).toBeTruthy(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Go on" })); });
    await waitFor(() => expect(sent).toEqual([["a", false], ["b", false], ["a", true], ["b", true]])); expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a series that stops repeating", () => {
  const stop = async (which: string) => { events = [event({ ...today10, series: "s1", repeat: "FREQ=WEEKLY;BYDAY=MO" })]; show(); await open(); await pick(/^Repeat/, "Doesn't repeat"); await save(); fireEvent.click(dialog().getByLabelText(which)); };
  it("for all of it says what goes, and offers no Undo that couldn't be kept", async () => {
    await stop("All of them"); expect(dialog().getByText(/The earlier ones go too: only this one is left\. You can't undo that\./)).toBeTruthy(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); });
    await waitFor(() => expect(asked("change")[0]).toMatchObject({ patch: { repeat: null }, how: { which: "all" } })); expect(await screen.findByText(/^Saved/)).toBeTruthy(); expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    act(() => { (document.activeElement as HTMLElement)?.blur(); }); await act(async () => { key("z", { metaKey: true }); }); expect(asked("change")).toHaveLength(1);
  });
  it("…and nothing of the sort for the ones after it, or for another way to repeat", async () => {
    await stop("This one and those after it"); expect(dialog().queryByText(/earlier ones go too/)).toBeNull(); cleanup();
    show(); await open(); await pick(/^Repeat/, "Every day"); await save(); fireEvent.click(dialog().getByLabelText("All of them")); expect(dialog().queryByText(/earlier ones go too/)).toBeNull(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); }); expect(await screen.findByRole("button", { name: "Undo" })).toBeTruthy();
  });
});

describe("a word with a deletion", () => {
  const theirs: EventPerson[] = [{ ...organised[1], organizer: true }, { email: "robin@people.example", name: "Robin Hale", self: true, rsvp: "yes" }], ms = { provider: "microsoft" as const, connectionId: "m1" };
  const remove = async (o: Partial<ExternalEvent>) => { cleanup(); opts.asked = []; events = [event({ ...today10, ...o })]; show(); await open(); await act(async () => { fireEvent.click(right().getByRole("button", { name: "Delete" })); }); return dialog(); }, note = "A note for them";
  it("is asked for only where it gets to them: in Outlook, with a cancellation of your own or with your no", async () => {
    let d = await remove({ ...ms, attendees: organised }); fireEvent.change(d.getByLabelText(note), { target: { value: " Ill today " } }); await act(async () => { fireEvent.click(d.getByRole("button", { name: "Delete" })); }); expect(asked("remove")[0].how).toEqual({ which: "this", tell: true, note: "Ill today" });
    d = await remove({ ...ms, mine: "yes", attendees: theirs }); expect(d.getByLabelText(note)).toBeTruthy(); expect(d.getByText(/whoever asked you sees that you've said no/)).toBeTruthy();
    for (const attendees of [organised, theirs]) expect((await remove({ attendees, ...(attendees === theirs ? { mine: "yes" as const } : {}) })).queryByLabelText(note)).toBeNull();   // (Google has nowhere for it)
    d = await remove({ ...ms, attendees: theirs.map((p) => ({ ...p, self: undefined })) }); expect(d.queryByLabelText(note)).toBeNull(); expect(d.queryByText(/you've said no/)).toBeNull();   // (in somebody else's calendar)
  });
  it("not for the ones from here on: a series that's cut short says nothing to anybody, and what was typed isn't sent", async () => {
    const d = await remove({ ...ms, series: "s1", repeat: "FREQ=WEEKLY;BYDAY=MO", attendees: organised }); fireEvent.change(d.getByLabelText(note), { target: { value: "Ill" } }); fireEvent.click(d.getByLabelText("This one and those after it")); expect(d.queryByLabelText(note)).toBeNull();
    await act(async () => { fireEvent.click(d.getByRole("button", { name: "Delete" })); }); expect(asked("remove")[0].how).toEqual({ which: "following", tell: true });
  });
});

it("in somebody else's calendar it's shown with their answer, and there's none of yours to give", async () => {
  events = [event({ ...today10, calendarId: "studio", canEdit: false, link: "https://calendar.example/e/1", attendees: [{ ...organised[1], organizer: true }, { email: "ben@people.example", name: "Ben Osei", rsvp: "maybe" }] })]; show(); await open();
  expect(right().queryByText("Going?")).toBeNull(); expect(right().queryByRole("button", { name: "Maybe" })).toBeNull(); expect(right().getByText(/1 maybe/)).toBeTruthy();
});

describe("one that's in several calendars", () => {
  const left = () => within(document.querySelector<HTMLElement>(".kcal-side")!), hide = (name: string) => fireEvent.click(left().getByRole("button", { name: new RegExp(`^${name}, (shown|hidden)`) })), there = () => document.querySelectorAll('.kcal-body [data-block="g1:e1"]');
  it("is drawn once, in the first that isn't hidden, and goes when they all are", async () => {
    events = [event({ ...today10, color: "#4285f4", calendarName: "Robin Hale", also: ["g1|studio"] })]; show(); expect(there()).toHaveLength(1); expect(there()[0].outerHTML).toMatch(/Robin Hale/);
    hide("Robin Hale"); expect(there()).toHaveLength(1); expect(there()[0].outerHTML).toMatch(/Northwind Studio/); expect(there()[0].outerHTML).not.toMatch(/Robin Hale/); expect(right().getByText("Budget review")).toBeTruthy();
    // (it's still changed in its own, and isn't offered a calendar it's in already)
    await open(); type("Title", "Again"); await save(); expect(asked("change")[0].of).toMatchObject({ calendarId: "primary" }); fireEvent.click(right().getByRole("button", { name: /^Calendar: Robin Hale/ })); const list = within([...document.querySelectorAll<HTMLElement>("[data-kpop]")].slice(-1)[0]); expect(list.queryByText("Northwind Studio")).toBeNull(); expect(list.getByText("Work")).toBeTruthy(); act(() => { key("Escape"); });
    hide("Northwind Studio"); expect(there()).toHaveLength(0);
  });
});

describe("several at once", () => {
  const Ask = ({ run }: { run(ask: ReturnType<typeof useAskHow>["ask"]): void }) => { const { ask, asking } = useAskHow(); return <><button type="button" onClick={() => run(ask)}>Go</button>{asking}</>; };
  it("are asked about once, and each gets the part of the answer that's its own", async () => {
    const got: unknown[] = [], one = event({ id: "a", series: "s", attendees: organised }), two = event({ id: "b", attendees: organised }), three = event({ id: "c" });
    render(<Ask run={(ask) => { for (const e of [one, two, three]) void ask(e, "remove").then((h) => got.push([e.id, h])); }} />); fireEvent.click(screen.getByText("Go"));
    await screen.findByText("Delete 2 events"); fireEvent.click(screen.getByLabelText("All of them")); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Delete" })); });
    expect(got).toEqual([["c", { which: "this", tell: false }], ["a", { which: "all", tell: true }], ["b", { which: "this", tell: true }]]);
  });
  it("a question from the server waits for the one that's open, and is asked then", async () => {
    const said: unknown[] = []; let n = 0; render(<Ask run={(ask) => { const id = `e${++n}`; void ask(event({ ...today10, id, title: id }), "change", undefined, `${id} has changed days.`).then((a) => said.push([id, a])); }} />);
    for (let i = 0; i < 2; i++) await act(async () => { fireEvent.click(screen.getByText("Go")); }); expect(screen.getByText("e1 has changed days.")).toBeTruthy(); expect(screen.queryByText("e2 has changed days.")).toBeNull(); expect(said).toEqual([]);
    await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Cancel" })); }); expect(screen.getByText("e2 has changed days.")).toBeTruthy(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Go on" })); }); expect(said).toEqual([["e1", null], ["e2", expect.anything()]]); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("are all left alone when somebody thinks better of it", async () => {
    const got: unknown[] = []; render(<Ask run={(ask) => { for (const id of ["a", "b"]) void ask(event({ id, series: "s" }), "move").then((h) => got.push(h)); }} />); fireEvent.click(screen.getByText("Go"));
    await screen.findByText("Move 2 events"); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); }); expect(got).toEqual([null, null]);
  });
});

it("a way back works once, from its message or from ⌘Z, and the last one goes first", () => {
  const back = vi.fn(), older = vi.fn(), toast = { action: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const { result } = renderHook(() => useEdits({ data: {} as CalendarData, ask: async () => null, toast: toast as unknown as Parameters<typeof useEdits>[0]["toast"], zone, now: () => undefined }));
  result.current.remember("older", older); const run = result.current.remember("one", back);
  expect(result.current.undo()).toBe(true); run(); expect(back).toHaveBeenCalledTimes(1); expect(older).not.toHaveBeenCalled(); expect(result.current.undo()).toBe(true); expect(older).toHaveBeenCalledTimes(1); expect(result.current.undo()).toBe(false);
});

it("too late to take back is said, and nothing says it was taken back", () => {
  const toast = { action: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() };
  const { result } = renderHook(() => useEdits({ data: {} as CalendarData, ask: async () => null, toast: toast as unknown as Parameters<typeof useEdits>[0]["toast"], zone, now: () => undefined }));
  expect(result.current.remember("one", () => false)()).toBe(false); expect(toast.error).toHaveBeenCalledWith("It has gone already, so it can't be taken back.");
  result.current.remember("two", () => false); expect(result.current.undo()).toBe(true); expect(toast.error).toHaveBeenCalledTimes(2); expect(toast.success).not.toHaveBeenCalled();
});
describe("a copy", () => {
  const more = { ref: "e1", description: "First half", attendees: organised, ...today10 };
  const copy = async () => { const el = document.querySelector<HTMLElement>('[data-id="g1:e1"] .kcb-open, [data-block="g1:e1"] .kcb-open')!; fireEvent.contextMenu(el, { clientX: 5, clientY: 5 }); await act(async () => { fireEvent.click(screen.getByRole("menuitem", { name: /^Make a copy/ })); }); };
  it("has the whole of its notes and nobody who was asked, isn't told to anybody, and is the one that's open", async () => {
    events = [event(more)]; warn = { details: async (e) => ({ ...e, description: "First half and the other half", repeat: "" }) }; show(); await copy();
    await waitFor(() => expect(asked("create")).toHaveLength(1)); const { patch, to, how } = asked("create")[0];
    expect(patch).toMatchObject({ title: "Budget review", description: "First half and the other half" }); expect(patch?.people).toBeUndefined(); expect([to, how]).toEqual(["g1|primary", { tell: false }]);
    await waitFor(() => expect(document.querySelector('[data-block^="g1:new"][data-sel]')).toBeTruthy());
  });
  it("of something in a calendar that can only be read goes to your own", async () => {
    events = [event({ ...more, connectionId: "g2", canEdit: false })]; show(); await copy(); await waitFor(() => expect(asked("create")[0]?.to).toBe("g1|primary"));
  });
});
it("an event that's opened is asked for whole: the list leaves out how it repeats and very long notes", async () => {
  events = [event({ ...today10, id: "g1:long" })]; const details = vi.fn(async (e: ExternalEvent) => ({ ...e, description: "All of the long notes" })); warn = { details }; show(); await open();
  await waitFor(() => expect(right().getByText("All of the long notes")).toBeTruthy()); expect(details).toHaveBeenCalledTimes(1);
});

describe("the menu on a block", () => {
  const cals = new Map(accounts().flatMap((a) => a.calendars).map((c) => [c.key, c]));
  const menu = (block: MenuProps["block"], o: Partial<MenuProps> = {}) => {
    const does = { onClose: vi.fn(), onMove: vi.fn(), onRemove: vi.fn(async () => undefined), onCopy: vi.fn(), onChange: vi.fn(async () => true), onAnswer: vi.fn(async () => true), onToggleTask: vi.fn(), onPatchTask: vi.fn(), onOpenTask: vi.fn() };
    render(<ToastProvider><BlockMenu {...({ data: { accounts: accounts(), writes: true }, prefs: DEFAULTS, readOnly: false, block, at: { x: 9, y: 9 }, ...does, ...o } as unknown as MenuProps)} /></ToastProvider>); return does;
  };
  const ev = (o: Partial<ExternalEvent> = {}) => eventBlock(event({ ...today10, ...o }), zone, cals)!;
  it("does for an event what a drag would, and more", () => {
    const b = ev(), does = menu(b); fireEvent.click(screen.getByText("A week later")); expect(does.onMove).toHaveBeenCalledWith([b.id], { days: 7, minutes: 0 });
    fireEvent.click(screen.getByText("Make a copy")); expect(does.onCopy).toHaveBeenCalledWith(b); fireEvent.click(screen.getByRole("menuitemradio", { name: "Green" })); expect(does.onChange).toHaveBeenCalledWith(b.event, { color: "#0b8043" });
    fireEvent.click(screen.getByText("Delete")); expect(does.onRemove).toHaveBeenCalledWith([b]);
  });
  it("offers only what may be done: an answer to somebody else's, no moving it", () => {
    const does = menu(ev({ canEdit: false, mine: "asked", attendees: [{ ...organised[1], organizer: true }] })); expect(screen.queryByText("A day later")).toBeNull(); expect(screen.queryByText("Delete")).toBeNull();
    fireEvent.click(screen.getByText("No")); expect(does.onAnswer).toHaveBeenCalledWith(expect.anything(), "no");
  });
  it("goes for everything chosen, and ticks a task off", () => {
    const a = ev(), t = taskBlock(task({ dueDate: today }), zone, today, "#123456", true)!, does = menu(a, { chosen: [a, t] }); expect(screen.getByText("2 chosen")).toBeTruthy();
    fireEvent.click(screen.getByText("A day earlier")); expect(does.onMove).toHaveBeenCalledWith([a.id, t.id], { days: -1, minutes: 0 }); fireEvent.click(screen.getByText("Tick it off")); expect(does.onToggleTask).toHaveBeenCalledWith("t1");
  });
});

describe("a task", () => {
  it("changes its day, its time, how long and whose it is, each at once", async () => {
    show({ tasks: [task({ dueDate: today })] }); fireEvent.click(right().getByRole("button", { name: /Write the brief/ })); await waitFor(() => expect(right().getByText("Open task")).toBeTruthy());
    fireEvent.click(right().getByRole("button", { name: "Give it a time" })); expect(patched).toHaveBeenLastCalledWith("t1", expect.objectContaining({ dueTime: "09:00" }));
    await pick(/^Takes/, "1 hr 30 min"); expect(patched).toHaveBeenLastCalledWith("t1", { dur: 90 }); await pick(/^Person/, "Ada Park"); expect(patched).toHaveBeenLastCalledWith("t1", { assigneeId: "ada" });
    type("Title", "Write the whole brief"); fireEvent.keyDown(field("Title"), { key: "Enter" }); expect(patched).toHaveBeenLastCalledWith("t1", { title: "Write the whole brief" });
  });
});

describe("something new", () => {
  const start = (title: string) => { key("c"); type("Title", title); };
  it("is an event with everything in the form, kept with Enter", async () => {
    show(); start("Lunch with Ada tomorrow 1pm 45m"); expect(right().getByRole("button", { name: "Leave it as words" })).toBeTruthy();
    fireEvent.click(right().getByRole("button", { name: "Ask Ada Park" })); type("Place", "12 Mill Lane"); fireEvent.click(right().getByRole("button", { name: "Add a Google Meet call" }));
    await act(async () => { fireEvent.keyDown(field("Title"), { key: "Enter" }); }); await waitFor(() => expect(asked("create")).toHaveLength(1));
    const day = addDays(today, 1), { patch, how, to } = asked("create")[0];
    expect(to).toBe("g1|primary"); expect(how).toMatchObject({ tell: true });
    expect(patch).toMatchObject({ title: "Lunch with Ada", when: { start: `${day}T13:00:00.000Z`, end: `${day}T13:45:00.000Z` }, location: "12 Mill Lane", meet: true, people: [{ email: "ada@people.example", name: "Ada Park" }] });
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Undo" })); }); expect(asked("remove")).toHaveLength(1);
  });
  it("reads the words as words when it's told to", async () => {
    show(); start("Plan 1pm launch"); fireEvent.click(right().getByRole("button", { name: "Leave it as words" }));
    await act(async () => { fireEvent.keyDown(field("Title"), { key: "Enter" }); }); await waitFor(() => expect(asked("create")[0]?.patch).toMatchObject({ title: "Plan 1pm launch", when: { start: `${today}T10:00:00.000Z` } }));
  });
  it("or a task; and what it was last is what it is next", async () => {
    show(); start("Call the printers"); fireEvent.click(right().getByText("Task")); await act(async () => { fireEvent.keyDown(field("Title"), { key: "Enter" }); });
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ title: "Call the printers", dueDate: today })); expect(asked("create")).toHaveLength(0);
    act(() => { (document.activeElement as HTMLElement)?.blur(); }); key("c"); expect(right().getByPlaceholderText("What needs doing?")).toBeTruthy();
  });
  it("is only a task where no calendar can be written in, says why, and has the way to change that", async () => {
    opts.accounts = accounts().slice(2); show(); key("c"); expect(right().getByText(/Kanbo can only read your calendars/)).toBeTruthy(); expect(right().queryByText("Event")).toBeNull();
    fireEvent.click(right().getByRole("button", { name: "Let Kanbo change it" })); expect(asked("allow")[0].to).toBe("g2");
  });
  it("Esc puts it aside: the next one is empty, and offers to go on with it", async () => {
    show(); start("Half a thought"); fireEvent.keyDown(field("Title"), { key: "Escape" }); expect(right().queryByLabelText("Title")).toBeNull(); expect(screen.getByText(/isn't added/)).toBeTruthy();
    key("c"); expect(field("Title").value).toBe(""); expect(right().getByText("“Half a thought” isn't added yet.")).toBeTruthy();
    // (something else typed instead: nothing of the old one is in it, and it's still there for the one after)
    type("Title", "Order flowers"); expect(right().queryByText(/isn't added yet/)).toBeNull(); type("Title", ""); onWithIt(); expect(field("Title").value).toBe("Half a thought"); expect(right().queryByText(/isn't added yet/)).toBeNull();
    await waitFor(() => expect([document.activeElement, field("Title").selectionStart]).toEqual([field("Title"), "Half a thought".length]));
  });
  it("two put aside one after the other: both can be gone on with, the latest first, each from its message too", () => {
    show(); start("First"); fireEvent.keyDown(field("Title"), { key: "Escape" }); key("c"); type("Title", "Second"); fireEvent.keyDown(field("Title"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Go on" })); expect(field("Title").value).toBe("Second"); expect(field("Title").selectionStart).toBe("Second".length); expect(screen.queryByRole("button", { name: "Go on" })).toBeNull();
    fireEvent.keyDown(field("Title"), { key: "Escape" }); key("c"); onWithIt(); expect(field("Title").value).toBe("Second"); fireEvent.change(field("Title"), { target: { value: "" } }); onWithIt(); expect(field("Title").value).toBe("First");
  });
  it("stays as it was when it's refused", async () => {
    opts.refuse.now = "Google said no."; show(); start("Try this"); await act(async () => { fireEvent.keyDown(field("Title"), { key: "Enter" }); });
    expect(await screen.findByText("Google said no.")).toBeTruthy(); expect(field("Title").value).toBe("Try this");
  });
  it("sent again in other words it has the same id, also from Go on; the next one has its own", async () => {
    const add = async () => { await act(async () => { fireEvent.keyDown(field("Title"), { key: "Enter" }); }); }, keys = () => asked("create").map((a) => a.key);
    opts.refuse.now = "No answer."; show(); start("Lunch"); await add(); type("Title", "Lunch with Kit"); opts.refuse.now = "No answer."; await add(); await waitFor(() => expect(keys()).toHaveLength(2)); expect(keys()[0]).toMatch(/^[0-9a-f]{32}$/); expect(keys()[1]).toBe(keys()[0]);
    fireEvent.keyDown(field("Title"), { key: "Escape" }); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Go on" })); }); opts.refuse.now = "No answer."; await add(); expect(keys()[2]).toBe(keys()[0]);
    fireEvent.keyDown(field("Title"), { key: "Escape" }); start("Dentist"); await add(); await waitFor(() => expect(keys()).toHaveLength(4)); expect(keys()[3]).not.toBe(keys()[0]);
    act(() => { (document.activeElement as HTMLElement)?.blur(); }); start("Paint"); await add(); await waitFor(() => expect(keys()).toHaveLength(5)); expect(new Set(keys()).size).toBe(3);
  });
});

describe("the keys", () => {
  const prefs = () => JSON.parse(Object.entries(localStorage).find(([k]) => /cal/.test(k) && !/hidden/i.test(k))?.[1] as string ?? "{}");
  it("show a day, a week, a month, a list, or so many days", () => {
    show();
    for (const [k, want] of [["d", { view: "days", days: 1 }], ["w", { view: "days", days: 7 }], ["m", { view: "month" }], ["l", { view: "list" }], ["4", { view: "days", days: 4 }]] as const) { key(k); expect(prefs()).toMatchObject(want); }
  });
  it("go on, back and to today", () => {
    show(); key("m"); key("j"); expect(screen.getAllByText("February 2027").length).toBeGreaterThan(0); key("ArrowLeft"); key("k"); expect(screen.getAllByText("December 2026").length).toBeGreaterThan(0); key("t"); expect(screen.getAllByRole("heading", { name: "January 2027" }).length).toBeGreaterThan(0);
  });
  it("say nothing while somebody types, in a dialog, with a block in the hand, or after G", async () => {
    show(); await open(); const was = localStorage.length; fireEvent.keyDown(field("Place"), { key: "m" }); expect(prefs().view ?? "days").toBe("days");
    key("g"); key("m"); expect(prefs().view ?? "days").toBe("days");
    document.documentElement.setAttribute("data-kcal-drag", ""); key("m"); document.documentElement.removeAttribute("data-kcal-drag"); expect(prefs().view ?? "days").toBe("days");
    key("?"); expect(dialog().getByText("New event or task")).toBeTruthy(); key("m"); expect(prefs().view ?? "days").toBe("days"); expect(was).toBeGreaterThanOrEqual(0);
  });
  it("Delete takes away what's chosen, and Undo brings it back", async () => {
    show(); await open(); act(() => { (document.activeElement as HTMLElement)?.blur(); }); await act(async () => { key("Delete"); }); await waitFor(() => expect(asked("remove")).toHaveLength(1));
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Undo" })); }); expect(asked("undo")).toHaveLength(1);
  });
});

it("what's next: the meeting you can join, from ten minutes before; not one you've said no to", () => {
  const join = { url: "https://meet.example/a", name: "Google Meet" }, soon = { start: `${today}T10:00:00Z`, end: `${today}T11:00:00Z` };
  events = [event({ id: "g1:no", title: "Not going", ...soon, mine: "no", join }), event({ title: "Going", ...soon, join })]; const a = show();
  expect(right().queryByText("Not going")).toBeNull(); expect(right().getByText("In 7 min")).toBeTruthy(); expect(right().getByRole("link", { name: /Join Google Meet/ }).getAttribute("data-variant")).toBe("primary"); a.unmount();
  vi.setSystemTime(new Date("2027-01-04T09:40:00Z")); show(); expect(right().getByRole("link", { name: /Join Google Meet/ }).getAttribute("data-variant")).toBe("secondary");
});

describe("the panel at the left", () => {
  const left = () => within(document.querySelector<HTMLElement>(".kcal-side")!);
  it("hides a calendar, colours it here, and says where new events go", async () => {
    show(); fireEvent.click(left().getByRole("button", { name: "Robin Hale, shown" })); expect(left().getByRole("button", { name: "Robin Hale, hidden" })).toBeTruthy(); expect(right().queryByText("Budget review")).toBeNull();
    fireEvent.click(left().getByRole("button", { name: "More about Northwind Studio" })); fireEvent.click(screen.getByText("New events go here")); key("c"); type("Title", "In the studio"); await act(async () => { fireEvent.keyDown(field("Title"), { key: "Enter" }); });
    await waitFor(() => expect(asked("create")[0]?.to).toBe("g1|studio"));
    fireEvent.click(left().getByRole("button", { name: "More about Work" })); fireEvent.click(screen.getByRole("menuitemradio", { name: "Green" })); expect(JSON.stringify({ ...localStorage })).toContain("#0b8043");
  });
  it("puts a task on a day, and takes it back", async () => {
    show({ tasks: [task({})] }); fireEvent.click(left().getByRole("button", { name: /Put “Write the brief” on a day/ })); fireEvent.click(screen.getByText("Tomorrow"));
    expect(patched).toHaveBeenCalledWith("t1", expect.objectContaining({ dueDate: addDays(today, 1) })); fireEvent.click(await screen.findByRole("button", { name: "Undo" })); expect(patched).toHaveBeenLastCalledWith("t1", expect.objectContaining({ dueDate: undefined }));
  });
  it("shows a teammate's busy times for now or for good, and says when it can't", async () => {
    show(); const box = left().getByLabelText("See when somebody is busy");
    for (const q of ["ada", "ben"]) { act(() => box.focus()); fireEvent.change(box, { target: { value: q } }); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); }); }
    expect(await left().findByText(/Their calendar isn't shared with you/)).toBeTruthy(); fireEvent.click(left().getByRole("button", { name: "Keep Ada Park here" }));
    act(() => box.blur()); key("Escape"); expect(left().queryByText("Ben Osei")).toBeNull(); expect(left().getByText("Ada Park")).toBeTruthy();
  });
  it("has the way to a first calendar, and to one that stopped", () => {
    opts.accounts = []; const a = show(); fireEvent.click(left().getByRole("button", { name: "Connect a calendar" })); expect(settings).toHaveBeenCalledTimes(1); a.unmount();
    opts.accounts = accounts().map((x, i) => (i ? x : { ...x, warning: "reconnect" as const })); show(); fireEvent.click(left().getByRole("button", { name: "Open Settings" })); expect(settings).toHaveBeenCalledTimes(2);
  });
  it("works with the calendar that only reads", async () => {
    opts.writes = false; opts.accounts = accounts().map((a) => ({ ...a, canWrite: false, mayAsk: false, calendars: a.calendars.map((c) => ({ ...c, canWrite: false })) })); events = [event({ ...today10, canEdit: false })];
    show(); await open(); expect(right().queryByLabelText("Title")).toBeNull(); expect(left().queryByLabelText("See when somebody is busy")).toBeNull(); expect(screen.queryByText("Let Kanbo change this calendar")).toBeNull();
  });
});

it("keeps only what makes sense of the settings on this device", () => {
  expect(cleanPrefs({ detail: "no", folded: ["mates", 3, "mates"], colors: { a: "#0b8043", b: "red", c: "url(x)", d: 4 } })).toMatchObject({ detail: true, folded: ["mates"], colors: { a: "#0b8043" } });
  expect(Object.keys(cleanPrefs({ colors: { a: "#0b8043", b: "red" } }).colors)).toEqual(["a"]);
});

describe("on a phone", () => {
  it("everything comes from below, and the bar has the month, the view, today and something new", () => {
    screenIs.turn(390); show(); expect(document.querySelector(".kcal-side")).toBeNull(); fireEvent.click(screen.getByRole("button", { name: "Show calendars and tasks" })); expect(dialog().getByText("Calendars and tasks")).toBeTruthy();
    fireEvent.click(dialog().getByRole("button", { name: "Close" })); fireEvent.click(screen.getByRole("button", { name: "New" })); expect(dialog().getByLabelText("Title")).toBeTruthy(); expect(screen.getByRole("heading", { name: "January" })).toBeTruthy();
  });
});

/* ---- what's typed isn't lost ---- */
const later = <T,>() => { let say!: (v: T) => void, no!: (e: Error) => void; const answer = new Promise<T>((a, b) => { say = a; no = b; }); return { answer, say, no }; };
const status = () => right().queryByRole("status")?.textContent ?? "";
const fresh = async () => { act(() => { (document.activeElement as HTMLElement | null)?.blur(); }); key("c"); await waitFor(() => expect(right().getByRole("button", { name: "Cancel" })).toBeTruthy()); };
const block = (id: string) => document.querySelector<HTMLElement>(`[data-block="${id}"] .kcb-open`)!;
const adas: EventPerson[] = [{ email: "ada@people.example", name: "Ada Park", organizer: true }, { email: "robin@people.example", name: "Robin Hale", self: true, rsvp: "asked" }];

describe("what's typed isn't lost", () => {
  it("leaving the page with something new half written keeps it for the next one", async () => {
    const at = show(); await fresh(); type("Title", "Half a thought"); type("Notes", "ask about the van"); at.unmount();
    show(); await fresh(); onWithIt(); expect(field("Title").value).toBe("Half a thought"); expect(field("Notes").value).toBe("ask about the van");
  });
  it("but not for somebody else in the same tab", async () => {
    const at = show(); await fresh(); type("Title", "Robin's own"); at.unmount();
    render(<ToastProvider><CalendarPage tasks={[]} projects={[]} people={people} me="ada" connections={[]} scope="mine" onScope={() => undefined} onOpenTask={() => undefined} onPatchTask={() => undefined} onToggleTask={() => undefined} onCreateTask={created} onOpenSettings={settings} readOnly={false} /></ToastProvider>);
    await fresh(); expect(field("Title").value).toBe(""); expect(right().queryByText(/isn't added yet/)).toBeNull();
  });
  it("⌘Enter in the time or people box sends what's in the box too", async () => {
    show(); await fresh(); type("Title", "Call"); const box = field("Starts"); act(() => box.focus()); fireEvent.change(box, { target: { value: "2pm" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter", metaKey: true }); }); await waitFor(() => expect(asked("create")[0]?.patch?.when).toMatchObject({ start: `${today}T14:00:00.000Z` }));
    await fresh(); type("Title", "Lunch"); const ask = field("Ask somebody"); act(() => ask.focus()); fireEvent.change(ask, { target: { value: "sam@gantry.example" } });
    await act(async () => { fireEvent.keyDown(ask, { key: "Enter", metaKey: true }); }); await waitFor(() => expect(asked("create")[1]?.patch?.people).toEqual([{ email: "sam@gantry.example" }]));
  });
  it("⌘Enter in an event's time box saves the time as well", async () => {
    show(); await open(); type("Place", "Room 9"); const box = field("Starts"); act(() => box.focus()); fireEvent.change(box, { target: { value: "2pm" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter", ctrlKey: true }); });
    await waitFor(() => expect(asked("change")[0]?.patch).toMatchObject({ location: "Room 9", when: { start: `${today}T14:00:00.000Z` } }));
  });
  it("what's typed while a save is on its way is there afterwards, saved or refused", async () => {
    const one = later<ExternalEvent>(), two = later<ExternalEvent>(), line = [one, two]; warn = { change: () => line.shift()!.answer }; show(); await open(); type("Title", "First"); await save(); type("Notes", "typed meanwhile");
    await act(async () => { one.say(event({ ...today10, title: "First", etag: "2" })); }); expect(field("Notes").value).toBe("typed meanwhile"); expect(status()).toMatch(/You've changed the notes/);
    type("Place", "Room 1"); await save(); type("Place", "Room 12"); await act(async () => { two.no(new Error("Not now.")); });
    expect(field("Place").value).toBe("Room 12"); expect(field("Notes").value).toBe("typed meanwhile");
  });
  it("what's put back while the save is on its way stays put back, and your own save isn't somebody else's change", () => {
    const kept = renderHook(() => useUnsaved()), one = event({ ...today10, location: "Room 1" }), made = event({ ...today10, location: "Room 2", title: "First", etag: "2" }), f = formOf(one, zone);
    act(() => { edit(one, { ...f, location: "Room 2", title: "First" }, zone); sending("g1:e1"); edit(one, { ...f, location: "Room 1", title: "Second" }, zone); renew(made); carry("g1:e1", made); });
    expect(kept.result.current.get("g1:e1")).toMatchObject({ form: { location: "Room 1", title: "Second" } }); expect(kept.result.current.get("g1:e1")?.both).toBeUndefined(); expect(kept.result.current.get("g1:e1")?.sent).toBeUndefined();
  });
  it("Esc while it's being added: it's added, and the next one begins empty", async () => {
    const one = later<ExternalEvent>(); warn = { create: () => one.answer }; show(); await fresh(); type("Title", "Launch call"); await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Add event/ })); });
    fireEvent.keyDown(field("Title"), { key: "Escape" }); expect(screen.queryByText(/isn't added/)).toBeNull();
    await fresh(); expect(field("Title").value).toBe(""); type("Title", "Another thing entirely"); await act(async () => { one.say(event({ id: "g1:e2", title: "Launch call" })); });
    expect(field("Title").value).toBe("Another thing entirely");
  });
  it("closed while it was being added, and then refused: it's kept after all", async () => {
    const one = later<ExternalEvent>(); warn = { create: () => one.answer }; show(); await fresh(); type("Title", "Launch call"); await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Add event/ })); });
    fireEvent.keyDown(field("Title"), { key: "Escape" }); await act(async () => { one.no(new Error("Google is busy.")); }); expect(screen.getByText(/“Launch call” isn't added/)).toBeTruthy(); await fresh(); onWithIt(); expect(field("Title").value).toBe("Launch call");
  });
  describe("no answer came when it was added", () => {
    const LOST = "No answer from Google, so Kanbo can't tell whether it was added.", made = vi.fn(), add = async (title: string) => { await fresh(); type("Title", title); await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Add event/ })); }); await screen.findByText(LOST); };
    const esc = async () => { await act(async () => { fireEvent.keyDown(field("Title"), { key: "Escape" }); }); };
    beforeEach(() => { made.mockReset(); warn = { create: async () => { throw new CalendarError(LOST, 502, "unavailable"); }, made }; });
    it("it's looked for before anybody is told that it isn't there; found, the kept words go and it says so", async () => {
      const one = later<ExternalEvent | null>(); made.mockReturnValue(one.answer); show(); await add("Lunch with Kit"); await esc(); expect(made).toHaveBeenCalledTimes(1); expect(screen.queryByText(/isn't added/)).toBeNull();
      await act(async () => { one.say(event({ id: "g1:e2", title: "Lunch with Kit" })); }); expect(screen.getByText("“Lunch with Kit” was added after all.")).toBeTruthy(); await fresh(); expect(right().queryByRole("button", { name: "Go on with it" })).toBeNull();
    });
    it("not there, or nobody can tell: it's kept, and it says which", async () => {
      made.mockResolvedValue(null); show(); await add("Lunch"); await esc(); expect(screen.getByText("“Lunch” isn't added yet. Kanbo keeps it.")).toBeTruthy(); await fresh(); onWithIt(); expect(field("Title").value).toBe("Lunch");
      made.mockRejectedValue(new Error("offline")); await esc(); expect(screen.getByText("Kanbo couldn't find out whether “Lunch” was added. It keeps what you wrote.")).toBeTruthy(); await fresh(); expect(right().getByText("Kanbo kept “Lunch”.")).toBeTruthy(); onWithIt(); expect(field("Title").value).toBe("Lunch");
    });
    it("found, but other words have been typed since: those are kept, and go on under the same id", async () => {
      made.mockResolvedValue(event({ id: "g1:e2", title: "Lunch" })); show(); await add("Lunch"); type("Title", "Late lunch"); await esc(); expect(screen.getByText("“Late lunch” was added as you first had it. Kanbo keeps what you changed since.")).toBeTruthy();
      const again = vi.fn(async () => event({ id: "g1:e2", title: "Late lunch" })); warn = { ...warn, create: again }; fireEvent.click(screen.getByRole("button", { name: "Go on" })); expect(field("Title").value).toBe("Late lunch"); await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Add event/ })); });
      expect((again.mock.calls as unknown[][])[0][3]).toBe(made.mock.calls[0][0]);
    });
    it("taken up again before the answer: it's theirs to finish, and nothing takes it away", async () => {
      const one = later<ExternalEvent | null>(); made.mockReturnValue(one.answer); show(); await add("Lunch"); await esc(); await fresh(); onWithIt(); await act(async () => { one.say(event({ id: "g1:e2", title: "Lunch" })); });
      expect(field("Title").value).toBe("Lunch"); expect(screen.queryByText(/added after all|as you first had it/)).toBeNull();
    });
  });
  it("a note with an answer is there when they come back to it, and after Esc", async () => {
    events = [event({ ...today10, canEdit: false, mine: "asked", attendees: adas }), event({ id: "g1:e2", title: "Design review", start: `${today}T12:00:00Z`, end: `${today}T13:00:00Z` })];
    show(); await open(); fireEvent.click(right().getByRole("button", { name: "Add a note" })); type("A note with your answer", "Only for half of it"); fireEvent.keyDown(field("A note with your answer"), { key: "Escape" });
    fireEvent.click(block("g1:e2")); await waitFor(() => expect(field("Title").value).toBe("Design review")); fireEvent.click(block("g1:e1"));
    await waitFor(() => expect(field("A note with your answer").value).toBe("Only for half of it")); await act(async () => { fireEvent.click(right().getByRole("button", { name: "Maybe" })); });
    expect(asked("answer")[0].how).toMatchObject({ note: "Only for half of it" }); await waitFor(() => expect(right().queryByLabelText("A note with your answer")).toBeNull());
  });
  it("Go on shows the notes that were typed, at the first press, on the day the event is on", async () => {
    events = [event({ ...today10, description: "The old notes" }), event({ id: "g1:e2", title: "Design review", start: `${today}T12:00:00Z`, end: `${today}T13:00:00Z` })];
    show(); await open(); fireEvent.click(right().getByRole("button", { name: "Change the notes" })); type("Notes", "The new notes"); fireEvent.click(block("g1:e2")); await waitFor(() => expect(field("Title").value).toBe("Design review"));
    key("j"); act(() => { (document.activeElement as HTMLElement | null)?.blur(); }); key("j"); key("j");
    fireEvent.click(screen.getByRole("button", { name: "Go on" })); await waitFor(() => expect(field("Title").value).toBe("Budget review")); expect(field("Notes").value).toBe("The new notes");
  });
  it("deleted, nothing of it is left to save; brought back, what was typed is too", async () => {
    show(); await open(); type("Place", "Room 9"); await act(async () => { fireEvent.click(right().getByRole("button", { name: "Delete" })); }); await waitFor(() => expect(asked("remove")).toHaveLength(1)); expect(screen.queryByText(/aren't saved/)).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); }); expect(screen.getByText(/Your changes to “Budget review” aren't saved/)).toBeTruthy();
  });
  it("notes and place go along when it becomes a task, and back", async () => {
    show(); await fresh(); type("Title", "Van"); type("Notes", "Tuesday is best"); type("Place", "12 Mill Lane"); fireEvent.click(right().getByRole("button", { name: "Task" })); expect(field("Notes").value).toBe("Tuesday is best");
    fireEvent.click(right().getByRole("button", { name: "Event" })); expect(field("Notes").value).toBe("Tuesday is best"); expect(field("Place").value).toBe("12 Mill Lane"); fireEvent.click(right().getByRole("button", { name: "Task" }));
    await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Add task/ })); }); expect(created.mock.calls[0][0]).toMatchObject({ description: "Tuesday is best\n\nPlace: 12 Mill Lane" });
  });
  it("whole day by mistake, and back: the hours are as they were", async () => {
    events = [event({ start: `${today}T22:00:00Z`, end: `${addDays(today, 1)}T02:00:00Z` })]; show(); await open(); const tick = () => fireEvent.click(right().getByLabelText("Whole day")); tick(); expect(status()).toMatch(/the time/); tick();
    expect([field("Starts").value, field("Ends").value]).toEqual(["22:00", "02:00"]); expect(status()).toBe("");
    await fresh(); fireEvent.focus(field("Starts")); type("Starts", "15:00"); fireEvent.blur(field("Starts")); tick(); tick(); expect(field("Starts").value).toBe("15:00");
  });
  it("something put aside elsewhere comes without the project that isn't here, and as an event where no task can be made", async () => {
    putAside({ makes: "task", spot: { day: today, minute: 600, length: 30 }, title: "From elsewhere", cal: null, more: { projectId: "elsewhere", notes: "its notes" } });
    show({ readOnly: true }); await fresh(); onWithIt(); expect(right().getByRole("button", { name: /^Add event/ })).toBeTruthy(); expect(field("Notes").value).toBe("its notes");
  });
});

/* ---- asked, and said, before anybody hears of it ---- */
describe("nobody is emailed by accident", () => {
  it("the Enter that asked isn't the answer: the focus is on a choice, never on the button that does it", async () => {
    events = [event({ ...today10, attendees: organised })]; show(); await open(); type("Place", "Room 3"); await save();
    const at = document.activeElement as HTMLInputElement; expect(at.type).toBe("checkbox"); expect(at.closest("[role=dialog]")).toBeTruthy();
  });
  it("not even where there's nothing to choose", async () => {
    events = [event({ ...today10, canEdit: true, provider: "microsoft", connectionId: "m1", attendees: organised })]; show(); await open(); type("Place", "Room 3"); await save();
    expect(dialog().getByText(/Outlook emails the guest about it/)).toBeTruthy(); expect(document.activeElement?.tagName).not.toBe("BUTTON"); expect(document.activeElement?.closest("[role=dialog]")).toBeTruthy();
  });
  it("somebody who didn't ask them is told they'd be emailed, and may say no", async () => {
    events = [event({ ...today10, attendees: adas })]; show(); await open(); type("Place", "Room 3"); await save();
    fireEvent.click(dialog().getByLabelText(/^Email the/)); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); }); await waitFor(() => expect(asked("change")[0].how).toEqual({ which: "this", tell: false }));
  });
  it("Outlook's guests aren't mentioned for what they never see", async () => {
    events = [event({ ...today10, provider: "microsoft", connectionId: "m1", attendees: organised })]; show(); await open(); await pick(/^Reminders/, "10 min before"); expect(status()).toBe("You've changed the reminders.");
    type("Place", "Room 3"); expect(status()).toMatch(/Outlook emails the guests/);
  });
  it("a guest added elsewhere meanwhile stays, and a title changed on both sides is said", async () => {
    events = [event({ ...today10, attendees: organised })]; const { rerender } = show(); await open(); const box = field("Ask somebody"); fireEvent.change(box, { target: { value: "sam@gantry.example," } }); type("Title", "Mine");
    warn = { events: [event({ ...today10, title: "Theirs", etag: "2", attendees: [...organised, { email: "ben@people.example", name: "Ben Osei" }] })] }; rerender(<Page />);
    await waitFor(() => expect(status()).toMatch(/The title changed in the calendar meanwhile/)); await save(); await act(async () => { fireEvent.click(dialog().getByRole("button", { name: "Save" })); });
    await waitFor(() => expect(asked("change")[0]?.patch?.people?.map((x) => x.email)).toEqual(["robin@people.example", "ada@people.example", "ben@people.example", "sam@gantry.example"]));
  });
  it("Backspace on a button in the panel isn't for the event", async () => {
    show(); await open(); const b = right().getByRole("button", { name: /^Repeat/ }); act(() => b.focus()); await act(async () => { key("Backspace"); key("Delete"); }); expect(asked("remove")).toHaveLength(0);
  });
  it("a copy is as private as the first one, with its reminders", async () => {
    events = [event({ ...today10, privacy: "private", free: true, reminders: [30], ownColor: true, color: "#0b8043" })]; show(); await open(); fireEvent.click(right().getByRole("button", { name: "More" })); await act(async () => { fireEvent.click(screen.getByText("Make a copy")); });
    await waitFor(() => expect(asked("create")[0]?.patch).toMatchObject({ privacy: "private", free: true, reminders: [30], color: "#0b8043" }));
  });
});

describe("an event as it is", () => {
  it("very long notes can't be typed over before they're here, and can be asked for again", async () => {
    const one = later<ExternalEvent>(); warn = { details: () => one.answer }; events = [event({ ...today10, etag: "long1" })]; show(); await open(); expect(right().queryByLabelText("Notes", { selector: "textarea" })).toBeNull(); expect(right().getByText("Fetching the notes…")).toBeTruthy();
    await act(async () => { one.no(new Error("no")); }); const two = later<ExternalEvent>(); warn = { details: () => two.answer }; expect(right().getByText(/Couldn't fetch the notes/)).toBeTruthy(); cleanup(); show(); await open();
    await act(async () => { two.say(event({ ...today10, etag: "long1", description: "x ".repeat(2500) })); }); expect(right().getByRole("button", { name: "Change the notes" })).toBeTruthy();
  });
  it("a place or a title with half an emoji in it opens", async () => {
    events = [event({ ...today10, title: "Budget review \ud83d", location: "Room 2 \ud83d", attendees: organised })]; show(); await open(); expect(right().getByLabelText("Show it on a map").getAttribute("href")).toMatch(/Room%202/);
  });
  it("its call is taken off only where that takes it off", async () => {
    events = [event({ ...today10, join: { url: "https://zoom.example/j/1", name: "Zoom" }, location: "https://zoom.example/j/1" })]; show(); await open(); expect(right().queryByRole("button", { name: "Take the call off" })).toBeNull();
  });
  it("read only, its reminders and that it's public are there to read", async () => {
    events = [event({ ...today10, canEdit: false, reminders: [10], privacy: "public" })]; show(); await open(); expect(right().getByText("10 min before")).toBeTruthy(); expect(right().getByText("Public")).toBeTruthy();
  });
  it("made in another zone, it repeats by the day there", async () => {
    const mon = "2027-01-05T01:00:00Z"; events = [event({ start: mon, end: "2027-01-05T02:00:00Z", tz: "America/New_York", series: "s", repeat: "FREQ=WEEKLY;BYDAY=MO" })]; show(); fireEvent.click(block("g1:e1")); await waitFor(() => expect(right().getByText(/By the day in New York/)).toBeTruthy());
    fireEvent.click(right().getByRole("button", { name: /^Repeat/ })); expect(screen.getByText(/Every 2 weeks on Monday/)).toBeTruthy(); expect(screen.queryByText(/on Tuesday/)).toBeNull();
  });
  it("the number of times can be emptied and typed again", async () => {
    show(); await open(); await pick(/^Repeat/, "Another way…"); fireEvent.click(right().getByRole("button", { name: "So many" })); const n = () => field("How many times"); expect(n().value).toBe("10"); fireEvent.change(n(), { target: { value: "" } }); expect(n().value).toBe(""); fireEvent.change(n(), { target: { value: "5" } }); fireEvent.blur(n());
    expect(n().value).toBe("5"); await save(); await waitFor(() => expect(asked("change")[0]?.patch?.repeat).toMatch(/COUNT=5/));
  });
  it("the arrows and Enter pick a person before a letter is typed", async () => {
    show(); await open(); const box = field("Ask somebody"); act(() => box.focus()); fireEvent.keyDown(box, { key: "Enter" }); expect(right().queryByText(/people:|1 person/)).toBeNull(); fireEvent.keyDown(box, { key: "ArrowDown" }); fireEvent.keyDown(box, { key: "Enter" }); expect(right().getByText(/1 person/)).toBeTruthy();
  });
});

describe("the keyboard keeps its place", () => {
  it("Esc leaves the field, then closes the panel, and the focus is on the event again", async () => {
    show(); const el = block("g1:e1"); act(() => el.focus()); fireEvent.click(el); await waitFor(() => expect(field("Title")).toBeTruthy()); act(() => field("Title").focus());
    key("Escape"); expect(field("Title")).toBeTruthy(); expect(document.activeElement).not.toBe(field("Title")); await act(async () => { key("Escape"); }); expect(document.querySelector(".kcal-detail [aria-label='Title']")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(block("g1:e1")));
  });
  it("and on New, when the form was opened from there", async () => {
    show(); const b = screen.getByRole("button", { name: "New" }); act(() => b.focus()); fireEvent.click(b); act(() => field("Title").focus()); await act(async () => { key("Escape"); }); await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "New" })));
  });
});

/* ---- the function that only reads (the one that's live now) ---- */
describe("where calendars can only be read", () => {
  const reads = () => { opts.writes = false; opts.accounts = accounts().map((a) => ({ ...a, canWrite: false, mayAsk: false, calendars: a.calendars.map((c) => ({ ...c, canWrite: false })) })); events = [{ id: "g1:e1", title: "Budget review", ...today10, allDay: false, provider: "google", connectionId: "g1", calendarId: "primary", calendarName: "Robin Hale" } as ExternalEvent]; };
  it("a right click on an event opens it, and no empty menu", async () => {
    reads(); show(); fireEvent.contextMenu(block("g1:e1"), { clientX: 5, clientY: 5 }); await waitFor(() => expect(right().getByRole("button", { name: "Close" })).toBeTruthy()); expect(document.querySelector("[data-kpop]")).toBeNull(); expect(right().queryByRole("button", { name: "More" })).toBeNull();
  });
  it("says where it can be changed", async () => { reads(); show(); await open(); expect(right().getByText(/Kanbo only reads your calendars for now\. To change this, open Google Calendar\./)).toBeTruthy(); });
  it("lists no key that does nothing", () => { reads(); show(); key("?"); expect(dialog().queryByText("Delete what's chosen")).toBeNull(); expect(dialog().getByText("New task")).toBeTruthy(); expect(dialog().getByText("Save changes")).toBeTruthy(); });
  it("doesn't say to press a day where nothing opens", () => { reads(); events = []; show({ readOnly: true }); expect(screen.getByText("Nothing left today.")).toBeTruthy(); expect(screen.queryByText(/Press a day or an hour/)).toBeNull(); cleanup(); show(); expect(screen.getByText(/Press a day or an hour/)).toBeTruthy(); });
  it("doesn't say the day is over when it hasn't been fetched", () => { reads(); events = []; show(); key("m"); key("j"); key("j"); expect(screen.queryByText("Nothing left today.")).toBeNull(); expect(screen.getByText(/aren't fetched from this far away/)).toBeTruthy(); fireEvent.click(screen.getByRole("button", { name: "Back to today" })); expect(screen.getByText("Nothing left today.")).toBeTruthy(); });
  it("a task half written is kept too", async () => { reads(); const at = show(); await fresh(); type("Title", "Order the signs"); at.unmount(); show(); await fresh(); onWithIt(); expect(field("Title").value).toBe("Order the signs"); });
});

describe("the menu goes to another calendar", () => {
  it("with every one that can be written in, and says what another account means", async () => {
    show(); fireEvent.contextMenu(block("g1:e1"), { clientX: 5, clientY: 5 }); fireEvent.click(await screen.findByText("Move to…")); const m = within(document.querySelector<HTMLElement>("[data-kpop]")!); expect(m.queryByText("Bank holidays")).toBeNull(); expect(m.getByText("Work")).toBeTruthy(); expect(m.getByText(/made again there and deleted here/)).toBeTruthy();
    await act(async () => { fireEvent.click(m.getByText("Northwind Studio")); }); await waitFor(() => expect(asked("moveTo")[0]?.to).toBe("g1|studio"));
  });
});

describe("where the panels go", () => {
  const panel = () => document.querySelector<HTMLElement>(".kcal-detail")!, side = () => document.querySelector<HTMLElement>(".kcal-side");
  it.each([1100, 1280, 1440])("at %i what's chosen takes the left panel's place, and gives it back", async (w) => {
    screenIs.turn(w); show(); expect(side()!.hasAttribute("data-under")).toBe(false); fireEvent.click(block("g1:e1")); expect(panel().hasAttribute("data-instead")).toBe(true); expect(side()!.hasAttribute("data-under")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Show calendars and tasks" })); expect(document.querySelector(".kcal-detail")).toBeNull(); expect(side()!.hasAttribute("data-under")).toBe(false);
  });
  it("with no left panel, it lies over the days it isn't about", async () => {
    screenIs.turn(1000); events = [0, 3, 6].map((n) => event({ id: `g1:e${n}`, title: `On ${n}`, start: `${addDays(today, n)}T10:30:00Z`, end: `${addDays(today, n)}T11:30:00Z` })); show();
    for (const [n, left] of [[0, false], [3, true], [6, true]] as const) { fireEvent.click(block(`g1:e${n}`)); expect(panel().hasAttribute("data-over")).toBe(true); expect(panel().hasAttribute("data-left")).toBe(left); }
  });
  it("on a phone, what's next comes from below, and goes when something in it is pressed", async () => {
    screenIs.turn(390); show(); fireEvent.click(screen.getByRole("button", { name: "What's next" })); fireEvent.click(dialog().getByRole("button", { name: /Budget review/ })); await waitFor(() => expect(right().getByLabelText("Title")).toBeTruthy());
    fireEvent.click(right().getByRole("button", { name: "Close" })); await waitFor(() => expect(document.querySelector(".kcp-sheet")).toBeNull());
  });
  it("an event that comes up doesn't begin at its Delete", async () => {
    screenIs.turn(390); show(); fireEvent.click(block("g1:e1")); await waitFor(() => expect(right().getByLabelText("Title")).toBeTruthy()); await waitFor(() => expect(document.activeElement?.classList.contains("kcp-sheet")).toBe(true));
  });
});
