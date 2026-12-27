/* What's from long ago is still there: opened by its address, found by its words, and reached by reading on. And what's furthest
   ahead never hides what's next, or what has happened. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CrmNote, CrmTask, Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError, type CrmBackend } from "../../data/backend";
import { useRecord } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { toNowAndBack } from "./around";
import { RecordMeetings } from "./calls";
import { CallsPage } from "./CallsPage";
import { NotePane, useNotePages } from "./notes";
import { NotesPage } from "./NotesPage";
import { RecordPage } from "./RecordPage";
import { TasksPage } from "./TasksPage";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

const NOBODY = "00000000-0000-4000-8000-000000000000";
let crm: TestCrm;
const put = (ui: ReactNode) => { const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>); };
const type = (label: string, value: string) => fireEvent.change(screen.getByRole("searchbox", { name: label }), { target: { value } });
const rows = (region: string) => within(screen.getByRole("region", { name: region })).queryAllByRole("listitem");
const offline = () => Promise.reject(new CrmError("OFFLINE", "You're offline."));
/** 80 at a time, until there are no more */
const toTheEnd = async (region: string, all: number) => {
  const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent === name : name.test(b.textContent ?? "")));
  for (let n = 80; ; n += 80) {
    await waitFor(() => expect(rows(region)).toHaveLength(Math.min(n, all)), { timeout: 4000 });
    if (n >= all) break;
    await waitFor(() => expect(button("Show more")).toBeTruthy());
    fireEvent.click(button("Show more")!);
  }
  await waitFor(() => expect(button(/^(Show more|Loading…)$/)).toBeUndefined());
};

beforeEach(() => { crm = makeTestCrm(); localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

describe("notes from long ago", () => {
  let old: CrmNote, about: CrmNote, all: number;
  beforeEach(async () => {
    const b = crm.backend;
    old = await b.saveNote({ title: "Budget sign-off for Harrogate", text: "They want the second phase in March." });
    about = await b.saveNote({ title: "Second visit", text: "Went well.", recordId: crm.record("Castleford Homes").id });
    for (let i = 0; i < 510; i++) await b.saveNote({ title: `Filler ${i}`, text: "Nothing much." });
    all = (await b.notes({ limit: 1000 })).length;
  });

  it("opens by its address, and is only said to be missing when the server says so", async () => {
    const page = put(<NotesPage route={{ page: "notes", id: old.id }} />);
    expect(((await screen.findByRole("textbox", { name: "Note title" })) as HTMLInputElement).value).toBe(old.title);
    page.unmount();
    const read = crm.backend.notes.bind(crm.backend), notes = vi.spyOn(crm.backend, "notes").mockImplementation((q) => (q.ids ? offline() : read(q)));
    const again = put(<NotesPage route={{ page: "notes", id: about.id }} />);
    expect(await screen.findByText("This note didn't load")).toBeTruthy();
    expect(screen.queryByText("This note isn't here")).toBeNull();
    notes.mockImplementation(read);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(((await screen.findByRole("textbox", { name: "Note title" })) as HTMLInputElement).value).toBe(about.title);
    again.unmount();
    put(<NotesPage route={{ page: "notes", id: NOBODY }} />);
    expect(await screen.findByText("This note isn't here")).toBeTruthy();
  });

  it("is found by its words and by who it's about, and nothing is said to be missing before the server has looked", async () => {
    put(<NotesPage route={{ page: "notes" }} />);
    await screen.findByRole("button", { name: /Filler 509/ });
    type("Search notes", "harrogate march");
    expect(screen.queryByText(/No notes match/)).toBeNull();
    expect(await screen.findByRole("button", { name: /Budget sign-off for Harrogate/ })).toBeTruthy();
    type("Search notes", "castleford");
    expect(await screen.findByRole("button", { name: /Second visit/ })).toBeTruthy();
    type("Search notes", "nowhere at all");
    expect(await screen.findByText("No notes match “nowhere at all”")).toBeTruthy();
    vi.spyOn(crm.backend, "notes").mockImplementation(offline);
    type("Search notes", "nowhere else");
    expect(await screen.findByText("Older notes didn't load")).toBeTruthy();
    expect(screen.queryByText(/No notes match/)).toBeNull();
  });

  it("is reached with Show more, which goes on to the very first", async () => {
    put(<NotesPage route={{ page: "notes" }} />);
    await toTheEnd("All notes", all);
    expect(rows("All notes").some((x) => x.textContent?.includes(old.title))).toBe(true);
  }, 20000);

  it("keeps its place while others are written, and shows a change to it at once", async () => {
    const W = crm.Wrapper, { result } = renderHook(() => useNotePages({}), { wrapper: ({ children }: { children: ReactNode }) => <W>{children}</W> });
    await waitFor(() => expect(result.current.items).toHaveLength(200));
    while (!result.current.done) { act(() => result.current.more()); await waitFor(() => expect(result.current.busy).toBe(false)); }
    expect(result.current.items).toHaveLength(all);
    await act(async () => { for (let i = 0; i < 3; i++) await crm.backend.saveNote({ title: `Written since ${i}`, text: "New." }); });
    await waitFor(() => expect(result.current.items).toHaveLength(all + 3), { timeout: 3000 });
    expect(new Set(result.current.items.map((n) => n.id)).size).toBe(all + 3);
    act(() => result.current.put({ ...old, title: "Harrogate, agreed" }));
    expect(result.current.items.find((n) => n.id === old.id)?.title).toBe("Harrogate, agreed");
  });
});

describe("calls from long ago", () => {
  let old: Id;
  beforeEach(async () => {
    const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString(), r = crm.record("Castleford Homes").id;
    old = (await crm.backend.saveCall({ title: "The first of them", at: at(900), recordIds: [r], transcript: "Asked about the Harrogate plot." })).id;
    for (let i = 0; i < 310; i++) await crm.backend.saveCall({ title: `Call number ${i}`, at: at(200 + i), recordIds: [r] });
  });

  it("opens by its address, is found by what was said, and is only said to be missing when it is", async () => {
    const page = put(<CallsPage route={{ page: "calls", id: old }} />);
    expect(await screen.findByRole("region", { name: "The first of them" })).toBeTruthy();
    page.unmount();
    const none = put(<CallsPage route={{ page: "calls", id: NOBODY }} />);
    expect(await screen.findByText("This call isn't here")).toBeTruthy();
    none.unmount();
    put(<CallsPage route={{ page: "calls" }} />);
    await screen.findByRole("button", { name: /Call number 0/ });
    type("Search calls", "harrogate plot");
    expect(screen.queryByText(/No calls match/)).toBeNull();
    expect(await screen.findByRole("button", { name: /The first of them/ })).toBeTruthy();
    type("Search calls", "nobody said this");
    expect(await screen.findByText("No calls match “nobody said this”")).toBeTruthy();
  });

  it("is reached with Show more", async () => {
    const all = (await crm.backend.calls({ limit: 1000 })).length;
    put(<CallsPage route={{ page: "calls" }} />);
    await toTheEnd("All calls", all);
    expect(rows("All calls").some((x) => x.textContent?.includes("The first of them"))).toBe(true);
  }, 20000);
});

describe("a diary booked a long way ahead", () => {
  const HOUR = 3_600_000;
  let diary: Interaction[];
  /** what the server does: the latest first, a page's last moment never cut in two */
  const read: CrmBackend["interactions"] = async (q) => {
    const l = diary.filter((i) => (!q.kinds?.length || q.kinds.includes(i.kind)) && (!q.before || i.at < q.before)).sort((a, b) => (a.at < b.at ? 1 : -1)), end = l[(q.limit ?? 50) - 1]?.at;
    return end ? l.filter((i) => i.at >= end) : l;
  };
  const meeting = (some: Interaction, id: string, hours: number): Interaction => ({ ...some, id, kind: "meeting", title: id, at: new Date(Date.now() + hours * HOUR).toISOString(), endsAt: new Date(Date.now() + (hours + 1) * HOUR).toISOString() });
  const book = async (ahead: number, been: number) => {
    const some = (await crm.backend.interactions({ recordIds: [crm.record("Castleford Homes").id], limit: 1 }))[0]!;
    diary = [...Array.from({ length: ahead }, (_, i) => meeting(some, `Ahead ${i + 1}`, 24 * (i + 1))), ...Array.from({ length: been }, (_, i) => meeting(some, `Been ${i + 1}`, -24 * (i + 1)))];
    vi.spyOn(crm.backend, "interactions").mockImplementation(read);
  };

  it("shows what's next first, and what has happened", async () => {
    await book(140, 30);
    put(<RecordPage route={{ page: "record", slug: "companies", id: crm.record("Castleford Homes").id }} />);
    const next = within(await screen.findByRole("region", { name: "Coming up" })), latest = within(screen.getByRole("region", { name: "Latest activity" }));
    await next.findByRole("button", { name: "Ahead 1" });
    expect(next.getAllByRole("button", { name: /^Ahead/ }).map((x) => x.textContent)).toEqual(["Ahead 1", "Ahead 2", "Ahead 3"]);
    expect(latest.queryByText("Nothing yet.")).toBeNull();
    expect(await latest.findByText("Been 1")).toBeTruthy();
    expect(latest.queryByText(/^Ahead/)).toBeNull();
  });

  it("is all there in Meetings, the nearest at the top, back to the first", async () => {
    await book(110, 150);
    const Live = () => { const { record } = useRecord(crm.record("Castleford Homes").id); return record ? <RecordMeetings record={record} /> : null; };
    put(<Live />);
    const titles = () => screen.queryAllByText(/^(Ahead|Been) \d+$/).map((x) => x.textContent);
    await waitFor(() => expect(titles()[0]).toBe("Ahead 1"));
    expect(titles().slice(0, 111)).toEqual([...Array.from({ length: 110 }, (_, i) => `Ahead ${i + 1}`), "Been 1"]);
    for (let i = 0; i < 10 && screen.queryByRole("button", { name: /Show older|Loading/ }); i++) { fireEvent.click(screen.getByRole("button", { name: /Show older|Loading/ })); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }
    expect(titles()).toHaveLength(260);
    expect(titles()[259]).toBe("Been 150");
  });

  it("reads no further than it has to, and loses nothing at the edge of a page", async () => {
    await book(3, 200);
    const asked = vi.fn(read), one = await toNowAndBack({ interactions: asked }, {}, 60);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(one).toMatchObject({ done: false });
    // five at one moment, just where the first page would end
    await book(58, 40);
    for (let i = 0; i < 5; i++) diary[56 + i] = { ...diary[56 + i]!, at: diary[58]!.at };
    const two = await toNowAndBack({ interactions: read }, {}, 60), ids = new Set(two.items.map((i) => i.id));
    expect(diary.filter((i) => Date.parse(i.at) > Date.now()).every((i) => ids.has(i.id))).toBe(true);
    const rest = await read({ before: two.items[two.items.length - 1]!.at, limit: 1000 });
    expect(new Set([...ids, ...rest.map((i) => i.id)]).size).toBe(98);
  });

  it("names the meeting a note is from, however long ago it was", async () => {
    await book(60, 90);
    vi.spyOn(crm.backend, "interaction").mockImplementation(async (id) => diary.find((i) => i.id === id)!);
    const note = await crm.backend.saveNote({ title: "Kick-off", text: "Agreed the plan.", recordId: crm.record("Castleford Homes").id, interactionId: "Been 90" });
    put(<NotePane note={note} recordId={note.recordId} onSaved={() => {}} onDeleted={() => {}} />);
    expect(await screen.findByRole("button", { name: /^Been 90, / })).toBeTruthy();
  });
});

it("says when there are more tasks than it can show, and how to get to them", async () => {
  const some = (await crm.backend.tasks({}))[0]!;
  vi.spyOn(crm.backend, "tasks").mockResolvedValue(Array.from({ length: 2000 }, (_, i): CrmTask => ({ ...some, id: `t${i}`, title: `Task ${i}`, done: false })));
  put(<TasksPage route={{ page: "tasks" }} />);
  expect(await screen.findByText(/^These are the first 2,000, soonest due first\./)).toBeTruthy();
});
