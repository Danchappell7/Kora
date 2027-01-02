/* What's asked, sent and taken back, with the real messages and ⌘Z, and a calendar that isn't there. */
import { createEvent, act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarError } from "../../data/store";
import type { EventPerson, ExternalEvent } from "../../data/types";
import { formOf } from "../../lib/cal/fields";
import type { CalendarData, EventBlock, EventInput, SendHow } from "../../lib/cal/types";
import { clearTaskDrafts } from "../../lib/taskDrafts";
import { clearUndo, hasUndo, pushUndo, undoLast } from "../../lib/undoStack";
import { ToastProvider, useToast } from "../Toast";
import { accounts, event } from "./panel/pretendCal";
import { edit, keptFor, unsavedOf } from "./panel/unsaved";
import { useEdits } from "./panel/useEdits";
import { useAnswer } from "./panel/useAnswer";
import { useAskHow } from "./useAskHow";

const Z = "Europe/London", me: EventPerson = { email: "robin@people.example", name: "Robin Hale", self: true, organizer: true }, ada: EventPerson = { email: "ada@people.example", name: "Ada Park", rsvp: "yes" }, ben: EventPerson = { email: "ben@people.example", name: "Ben Osei", rsvp: "yes" };
const at = (day: string, h = 10) => ({ start: `${day}T${h}:00:00.000Z`, end: `${day}T${h + 1}:00:00.000Z` }), when = (day: string, h = 10): EventInput["when"] => ({ ...at(day, h), tz: Z });
const gym = (day: string, o: Partial<ExternalEvent> = {}) => event({ id: `g1:gym_${day}`, title: "Gym", series: "gym", ...at(day), ...o });
let edits: ReturnType<typeof useEdits>, say: ReturnType<typeof useAnswer>, gone: { e: ExternalEvent; how?: SendHow; undo: ReturnType<typeof vi.fn>; now: ReturnType<typeof vi.fn> }[];
let live: ExternalEvent[] = [], extra: unknown[] = [], renamed: [string, string][] = [];
const change = vi.fn(), moveTo = vi.fn(), create = vi.fn(), remove = vi.fn(), give = vi.fn();
function Here() {
  const { ask, asking } = useAskHow(), toast = useToast(), data = { accounts: [...accounts(), ...extra], change, moveTo, create, remove, answer: give, details: async (e: ExternalEvent) => e } as unknown as CalendarData, now = (id: string) => live.find((e) => e.id === id);
  edits = useEdits({ data, ask, toast, zone: Z, now, moved: (from, to) => { renamed.push([from, to]); } }); say = useAnswer({ data, ask, toast, done: edits.done, final: edits.final, lost: edits.lost, now, people: [], declined: true, show: () => undefined }); return <>{asking}</>;
}
const block = (e: ExternalEvent) => ({ kind: "event", id: e.id, event: e, movable: true }) as EventBlock;
const show = () => render(<ToastProvider><Here /></ToastProvider>);
const dialog = () => within(screen.getByRole("dialog")), press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };
const answer = async (which: string | null, go: string) => { await screen.findByRole("dialog"); if (which) fireEvent.click(dialog().getByLabelText(which)); await press(go); };
/** the app's ⌘Z, and the calendar's own after it (keys.ts) */
const back = async () => { let said: string | null | false = null; await act(async () => { if (hasUndo()) said = undoLast(); else edits.undo(); }); return said; };
beforeEach(() => {
  gone = []; live = []; extra = []; renamed = []; clearUndo(); for (const f of [change, moveTo, create, remove, give]) f.mockReset();
  // (as the server: cut from a day on there's no way back)
  change.mockImplementation(async (e: ExternalEvent, p: Partial<EventInput>, how?: SendHow) => ({ ...e, ...(p.title !== undefined ? { title: p.title } : {}), ...(how?.which === "following" ? {} : { before: { put: { was: e.id } } }) }));
  remove.mockImplementation((e: ExternalEvent, how?: SendHow) => { const one = { e, how, undo: vi.fn(() => true), now: vi.fn(), sent: Promise.resolve() }; gone.push(one); return one; });
  create.mockImplementation(async (_: string, p: EventInput) => event({ id: "g1:new", title: p.title }));
});
afterEach(() => { cleanup(); clearUndo(); vi.useRealTimers(); });

describe("several days of one series at once", () => {
  const days = () => ["2027-01-20", "2027-01-06", "2027-01-13"].map((d) => gym(d)), moved = (e: ExternalEvent) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } });
  it("“All of them” is one change, from the earliest, and so is “those after it”", async () => {
    show(); void edits.changeAll(days().map(moved), () => []); await answer("All of them", "Move");
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1)); expect(change.mock.calls[0].slice(0, 2)).toEqual([days()[1], { when: when("2027-01-06", 12) }]);
    void edits.changeAll([...days().map(moved), moved(event(at("2027-01-07")))], () => []); await answer("This one and those after it", "Move"); await waitFor(() => expect(change).toHaveBeenCalledTimes(3)); expect(change.mock.calls.slice(1).map((c) => [c[0].id, c[2].which])).toEqual([["g1:gym_2027-01-06", "following"], ["g1:e1", "this"]]);
  });
  it("“Only this one” is each of them, and another series or calendar is its own", async () => {
    show(); void edits.changeAll(days().map(moved), () => []); await answer(null, "Move"); await waitFor(() => expect(change).toHaveBeenCalledTimes(3));
    void edits.changeAll([gym("2027-01-06"), gym("2027-01-06", { id: "x", series: "other" }), gym("2027-01-06", { id: "y", calendarId: "studio" })].map(moved), () => []); await answer("All of them", "Move"); await waitFor(() => expect(change).toHaveBeenCalledTimes(6));
  });
  it("deleted together: one deletion, and its message says one", async () => {
    show(); void edits.remove(days().map(block)); await answer("All of them", "Delete"); await screen.findByText("Deleted “Gym”"); expect(gone.map((g) => [g.e.id, g.how?.which])).toEqual([["g1:gym_2027-01-06", "all"]]);
  });
  it("taken back only when every one is: else it says which stays, and nothing says it was undone", async () => {
    show(); const a = event({ id: "a", title: "Lunch", ...at("2027-01-06") }), b = event({ id: "b", title: "Call", ...at("2027-01-07") });
    await act(async () => { await edits.changeAll([a, b].map(moved), () => []); });
    change.mockImplementation(async (e: ExternalEvent) => { if (e.id === "b") throw new CalendarError("Somebody changed this event a moment ago.", 409, "changed"); return e; });
    expect(await back()).toBe(false); expect(await screen.findByText("“Call” has been changed since, so Kanbo left it as it is.")).toBeTruthy(); expect(screen.queryByText(/^Taken back/)).toBeNull();
    change.mockImplementation(async (e: ExternalEvent) => ({ ...e, before: {} })); await act(async () => { await edits.changeAll([a, b].map(moved), () => []); }); await press("Undo"); expect(await screen.findByText("Taken back: Moved 2 things")).toBeTruthy();
  });
});

describe("the way back", () => {
  it("sends back what the calendar itself had, with the answer to the question as it was", async () => {
    show(); void edits.change(gym("2027-01-06", { attendees: [me, ada] }), { title: "" }); await answer("All of them", "Save"); await press("Undo"); await waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(change.mock.calls[1].slice(1)).toEqual([{ title: "Gym" }, { which: "all", tell: true, back: { put: { was: "g1:gym_2027-01-06" } } }]);
  });
  it("after “This one and those after it” it says there's none, and ⌘Z stops there and takes back nothing older", async () => {
    const older = vi.fn(), words = "Saved “Gym”. That can't be taken back from here."; show(); pushUndo("Completed “Order flowers”", older);
    await act(async () => { await edits.change(event(at("2027-01-06")), { title: "First" }); }); void edits.change(gym("2027-01-13"), { title: "Run" }, "Saved “Gym”"); await answer("This one and those after it", "Save");
    expect(await screen.findByText(words)).toBeTruthy(); change.mockClear();
    for (let i = 0; i < 3; i++) expect(await back()).toBe(false); expect(older).not.toHaveBeenCalled(); expect(change).not.toHaveBeenCalled(); expect(screen.getAllByText(words).length).toBeGreaterThan(1);
    clearUndo(); await back(); await back(); expect(change).not.toHaveBeenCalled();   // (and the calendar's own ⌘Z, once the messages have gone)
    await act(async () => { await edits.change(event(at("2027-01-08")), { title: "Newer" }); }); change.mockClear(); await back(); expect(change).toHaveBeenCalledTimes(1);
  });
  it("…and with others in the same go, those come back and it says which doesn't", async () => {
    show(); void edits.changeAll([gym("2027-01-13"), event({ ...at("2027-01-07"), title: "Lunch" })].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } })), () => []); await answer("This one and those after it", "Move");
    await screen.findByText("Moved 2 things. “Gym” and those after it can't be taken back from here"); change.mockClear(); await press("Undo"); expect(await screen.findByText("“Gym” and those after it stay where they are now.")).toBeTruthy(); expect(change.mock.calls.map((c) => c[0].title)).toEqual(["Lunch"]);
  });
  it("a whole series that had days of its own: the calendar's answer has no way back, it's said at once, and ⌘Z stops there", async () => {
    change.mockImplementation(async (e: ExternalEvent) => e); show(); void edits.change(gym("2027-01-06"), { when: when("2027-01-06", 12) }, "Moved “Gym”", "move"); await answer("All of them", "Move");
    expect(await screen.findByText("Moved “Gym”. That can't be taken back from here.")).toBeTruthy(); expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(); change.mockClear(); expect(await back()).toBe(false); expect(change).not.toHaveBeenCalled();
  });
  it("changed since, by anybody: it's left as it is, and that's said", async () => {
    show(); await act(async () => { await edits.change(event({ ...at("2027-01-06"), title: "Call" }), { location: "Room 2" }); });
    change.mockRejectedValue(new CalendarError("It has been changed since, so Kanbo left it as it is.", 409, "changed")); await press("Undo"); expect(await screen.findByText("“Call” has been changed since, so Kanbo left it as it is.")).toBeTruthy(); expect(screen.queryByText(/^Taken back/)).toBeNull();
  });
  it("something newer in the same series takes the older message off the screen; another event's stays, and ⌘Z has them in their order", async () => {
    show(); void edits.change(gym("2027-01-06"), { title: "Run" }, "Saved one"); await answer(null, "Save"); await screen.findByText("Saved one");
    await act(async () => { await edits.change(event(at("2027-01-07")), { title: "x" }, "Saved another"); }); void edits.change(gym("2027-01-13"), { title: "Swim" }, "Saved two"); await answer("All of them", "Save");
    await screen.findByText("Saved two"); expect(screen.queryByText("Saved one")).toBeNull(); expect(screen.getByText("Saved another")).toBeTruthy();
    void edits.remove([block(gym("2027-01-20"))]); await answer(null, "Delete"); await screen.findByText("Deleted “Gym”"); expect(screen.queryByText("Saved two")).toBeNull();
  });
});

describe("a deletion", () => {
  it("goes when its message goes, never while there's an Undo to press", async () => {
    vi.useFakeTimers(); show(); await act(async () => { await edits.remove([block(event(at("2027-01-06")))]); });
    act(() => { vi.advanceTimersByTime(6600); }); fireEvent.mouseEnter(screen.getByText("Deleted “Budget review”").closest(".kora-toast, [role=status], [role=alert]") ?? screen.getByText("Deleted “Budget review”")); act(() => { vi.advanceTimersByTime(60_000); });
    expect(screen.getByRole("button", { name: /Undo/ })).toBeTruthy(); expect(gone[0].now).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Undo/ })); }); act(() => { vi.advanceTimersByTime(60_000); }); expect(gone[0].undo).toHaveBeenCalledTimes(1); expect(gone[0].now).not.toHaveBeenCalled();
  });
  it("…and then it does go, by itself or with the ×", async () => {
    vi.useFakeTimers(); show(); await act(async () => { await edits.remove([block(event(at("2027-01-06")))]); }); act(() => { vi.advanceTimersByTime(9_900); }); expect(gone[0].now).not.toHaveBeenCalled(); act(() => { vi.advanceTimersByTime(200); }); expect(gone[0].now).toHaveBeenCalledTimes(1);
    await act(async () => { await edits.remove([block(event(at("2027-01-06")))]); }); fireEvent.click(screen.getByRole("button", { name: /Dismiss|Close/ })); expect(gone[1].now).toHaveBeenCalledTimes(1);
  });
  it("one day of a series, and then something for all of it: its Undo goes, since it has to be sent first", async () => {
    show(); void edits.remove([block(gym("2027-01-06"))]); await answer(null, "Delete"); await screen.findByText("Deleted “Gym”"); void edits.change(gym("2027-01-13"), { title: "Run" }); await answer("All of them", "Save");
    await waitFor(() => expect(change).toHaveBeenCalled()); expect(gone[0].now).toHaveBeenCalledTimes(1); expect(screen.queryByText("Deleted “Gym”")).toBeNull();
  });
  it("out of sight its message goes too, and ⌘Z says that it has gone", async () => {
    const see = (v: "hidden" | "visible") => { const s = vi.spyOn(document, "visibilityState", "get").mockReturnValue(v); document.dispatchEvent(new Event("visibilitychange")); s.mockRestore(); };
    show(); await act(async () => { await edits.remove([block(event(at("2027-01-06")))]); }); act(() => see("hidden")); await waitFor(() => expect(screen.queryByText("Deleted “Budget review”")).toBeNull()); expect(gone[0].now).toHaveBeenCalledTimes(1);
    gone[0].undo.mockReturnValue(false); await back(); expect(await screen.findByText("It has gone already, so it can't be taken back.")).toBeTruthy();
  });
  it("refused: what was typed in it and not saved is there again, and in the days that went with it", async () => {
    let no!: (x: unknown) => void; remove.mockImplementationOnce(() => ({ undo: () => false, now: () => undefined, sent: new Promise((_, b) => { no = b; }) })); keptFor("u1");
    const days = ["2027-01-06", "2027-01-13"].map((d) => gym(d)); for (const e of days) edit(e, { ...formOf(e, Z), title: `Typed ${e.start.slice(0, 10)}` }, Z);
    show(); void edits.remove(days.map(block)); await answer("All of them", "Delete"); await screen.findByText("Deleted “Gym”"); expect(days.map((e) => unsavedOf(e.id))).toEqual([undefined, undefined]);
    await act(async () => { no(new CalendarError("Only Ada can delete it.", 403, "no")); }); expect(await screen.findByText("Only Ada can delete it.")).toBeTruthy(); expect(days.map((e) => unsavedOf(e.id)?.form.title)).toEqual(["Typed 2027-01-06", "Typed 2027-01-13"]);
    // (not for whoever signs in next, where they've signed out meanwhile)
    remove.mockImplementationOnce(() => ({ undo: () => false, now: () => undefined, sent: new Promise((_, b) => { no = b; }) })); void edits.remove(days.map(block)); await answer("All of them", "Delete"); clearTaskDrafts(); await act(async () => { no(new Error("no")); }); expect(unsavedOf(days[0].id)).toBeUndefined();
  });
  it("something just added, taken back: that goes at once, and is said when it's gone", async () => {
    show(); await act(async () => { await edits.create("g1|primary", { title: "Lunch", when: when("2027-01-06") }); }); await press("Undo"); expect(gone[0].now).toHaveBeenCalledTimes(1); expect(await screen.findByText("Taken back: Added “Lunch”")).toBeTruthy();
  });
});

describe("what's asked", () => {
  const theirs: Partial<ExternalEvent> = { attendees: [{ ...ada, organizer: true }, { ...me, organizer: undefined }], mine: "yes" }, which = () => dialog().getAllByRole("radio").map((r) => r.closest("label")!.textContent);
  it("somebody else's meeting isn't ended from a day on; your own is. Nor is theirs changed so, or how it repeats", async () => {
    show(); void edits.remove([block(gym("2027-01-06", theirs))]); await screen.findByRole("dialog"); expect(which()).toEqual(["Only this one", "All of them"]); await press("Cancel");
    void edits.remove([block(gym("2027-01-06"))]); await screen.findByRole("dialog"); expect(which()).toHaveLength(3); await press("Cancel");
    void edits.remove([block(gym("2027-01-06")), block(gym("2027-01-07", { ...theirs, id: "x", series: "s2" }))]); await screen.findByRole("dialog"); expect(which()).toHaveLength(2); await press("Cancel"); void edits.change(gym("2027-01-06", theirs), { title: "x" }); await screen.findByRole("dialog"); expect(which()).toEqual(["Only this one", "All of them"]); await press("Cancel");
    void edits.change(gym("2027-01-06", theirs), { when: when("2027-01-06", 15) }, undefined, "move"); await screen.findByRole("dialog"); expect(which()).toEqual(["Only this one", "All of them"]); await press("Cancel");
    void edits.change(gym("2027-01-06", theirs), { repeat: "FREQ=DAILY" }); await screen.findByRole("dialog"); expect(screen.getByRole("dialog").textContent).not.toContain("those after it"); await press("Save"); await waitFor(() => expect(change.mock.calls[0][2].which).toBe("all"));
  });
  it("a day at a time of its own, with the others: says how far they move", async () => {
    show(); const e = gym("2027-01-06", { moved: true }), words = /This one isn't at the series' own time/; void edits.change(e, { when: when("2027-01-06", 15) }, undefined, "move"); await screen.findByRole("dialog");
    expect(dialog().queryByText(words)).toBeNull(); fireEvent.click(dialog().getByLabelText("All of them")); expect(dialog().getByText(words)).toBeTruthy(); await press("Cancel");
    void edits.change(e, { title: "Run" }); await screen.findByRole("dialog"); fireEvent.click(dialog().getByLabelText("All of them")); expect(dialog().queryByText(words)).toBeNull();
  });
  it("one in Outlook among them: that's said beside the box for the others, and the box doesn't go for it", async () => {
    show(); const g = event({ ...at("2027-01-06"), attendees: [me, ada] }), m = event({ ...at("2027-01-07"), id: "m1:e", title: "Kick-off", provider: "microsoft", connectionId: "m1", attendees: [me, ada] });
    void edits.changeAll([g, m].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } })), () => []); await screen.findByRole("dialog");
    expect(dialog().getByText("Outlook emails the guests of “Kick-off” about it. It can't be told not to.")).toBeTruthy(); fireEvent.click(dialog().getByLabelText("Email the guests of those in Google Calendar about it")); await press("Move");
    await waitFor(() => expect(change.mock.calls.map((c) => [c[0].id, c[2].tell])).toEqual([["g1:e1", false], ["m1:e", true]]));
  });
  it("somebody asked in: it's about them, and without the email it says what that means", async () => {
    const people = (...p: EventPerson[]) => ({ people: p.map(({ email, name }) => ({ email, name })) }), e = event({ ...at("2027-01-06"), attendees: [me, ada] });
    show(); void edits.change(e, people(ada, ben)); await screen.findByRole("dialog"); const box = dialog().getByLabelText("Email Ben Osei an invitation, and tell the other guest"); expect(dialog().queryByText(/won't get/)).toBeNull();
    fireEvent.click(box); expect(dialog().getByText("Ben Osei won't get an invitation.")).toBeTruthy(); await press("Save"); await waitFor(() => expect(change.mock.calls[0][2]).toMatchObject({ tell: false }));
    void edits.change(event(at("2027-01-06")), people(ben)); expect(await screen.findByLabelText("Email Ben Osei an invitation")).toBeTruthy(); await press("Cancel");
    void edits.change({ ...e, provider: "microsoft" }, people(ada, ben)); await screen.findByRole("dialog"); expect(dialog().getByText("Outlook emails Ben Osei an invitation. It can't be told not to.")).toBeTruthy(); expect(dialog().queryByRole("checkbox")).toBeNull();
  });
});

/** a mouse's or a finger's click says how many it was; a key's, and this file's others, don't */
const by = async (name: string, detail: number) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name }), { detail }); }); }, wait = (ms: number) => act(async () => { await new Promise((r) => { setTimeout(r, ms); }); });
describe("a question is answered by somebody who can have read it", () => {
  const twoAsk = async () => { change.mockImplementation(async (e: ExternalEvent, _: unknown, how?: SendHow & { anyway?: true }) => { if (e.title === "Standup") await new Promise((r) => { setTimeout(r, 20); }); if (!how?.anyway) throw new CalendarError(`1 day of “${e.title}” was changed by itself.`, 409, "changed_days"); return e; }); show(); void edits.changeAll([gym("2027-01-06"), gym("2027-01-07", { id: "x", title: "Standup", series: "other" })].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } })), () => []); await answer("All of them", "Move"); await screen.findByText(/“Gym” was changed by itself/); await wait(60); change.mockClear(); };
  const again = () => change.mock.calls.filter((c) => c[2].anyway).map((c) => c[0].title);
  it("the second of two quick clicks isn't the answer to the one that comes up in its place", async () => {
    await twoAsk(); await wait(480); await by("Go on", 1); await by("Go on", 2); expect(again()).toEqual(["Gym"]); expect(dialog().getByText(/“Standup” was changed by itself/)).toBeTruthy();
    await by("Cancel", 2); expect(screen.getByRole("dialog")).toBeTruthy(); await wait(480); await by("Go on", 1); expect(again()).toEqual(["Gym", "Standup"]); expect(screen.queryByRole("dialog")).toBeNull(); await wait(40);
  });
  it("a page that's busy hears of a press late: what counts is when it was made", async () => {
    await twoAsk(); await wait(480); await by("Go on", 1); await wait(480); const go = screen.getByRole("button", { name: "Go on" }), e = createEvent.click(go, { detail: 2 }); Object.defineProperty(e, "timeStamp", { value: performance.now() - 470 }); await act(async () => { fireEvent(go, e); }); expect(again()).toEqual(["Gym"]); await by("Go on", 1); expect(again()).toEqual(["Gym", "Standup"]); await wait(40);
  });
  it("nor is an Enter that's held: each question begins with the focus away from its buttons", async () => {
    await twoAsk(); const go = screen.getByRole("button", { name: "Go on" }); act(() => go.focus()); await press("Go on"); expect(dialog().getByText(/“Standup” was changed by itself/)).toBeTruthy(); expect(screen.getByRole("button", { name: "Go on" })).not.toBe(go); expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true); expect(document.activeElement?.tagName).not.toBe("BUTTON");
  });
  it("and the first: two quick clicks on what asks it don't answer it too", async () => {
    show(); void edits.change(gym("2027-01-06", { attendees: [me, ada] }), { title: "Run" }); await screen.findByRole("dialog"); await by("Save", 2); expect(change).not.toHaveBeenCalled(); await wait(480); await by("Save", 1); expect(change).toHaveBeenCalledTimes(1);
  });
});
it("refused after they've gone to another page: it's said which one it was, and that what they typed is kept", async () => {
  const r = show(), e = event({ ...at("2027-01-06"), title: "Plan" }); keptFor("robin"); edit(e, { ...formOf(e, Z), notes: "bring the plan" }, Z); let no!: (x: unknown) => void; change.mockImplementationOnce(() => new Promise((_, b) => { no = b; }));
  void edits.change(e, { description: "bring the plan" }); await act(async () => undefined); r.rerender(<ToastProvider><p>Today</p></ToastProvider>); await act(async () => { no(BUSY()); });
  expect(screen.getByText("“Plan” wasn't saved: Google is busy just now. Try again in a minute. Kanbo keeps what you typed.")).toBeTruthy(); act(() => clearTaskDrafts());
});

/** refused once by Google or Outlook, who were busy: certainly not done */
const BUSY = () => new CalendarError("Google is busy just now. Try again in a minute.", 502, "unavailable"), LOST = () => new CalendarError("No answer came, so Kanbo can't tell whether that was done. Look at your calendar before you try again.", 504, "unavailable", true);
const NO = "“Lunch” stays as it is now. Google is busy just now. Try again in a minute.", lunch = () => event({ ...at("2027-01-07"), id: "b", title: "Lunch" }), plan = () => event({ ...at("2027-01-06"), id: "a", title: "Plan" });
const both = async () => { show(); await act(async () => { await edits.change(plan(), { location: "x" }, "Moved “Plan”"); }); await act(async () => { await edits.change(lunch(), { location: "y" }, "Moved “Lunch”"); }); change.mockClear(); };
const ids = () => change.mock.calls.map((c) => c[0].id as string), undos = () => screen.queryAllByRole("button", { name: /^Undo/ });
describe("⌘Z only ever touches the last thing that was done", () => {
  it("busy, it's still that one: by ⌘Z, by its message, and once the messages have gone. Then the one before it", async () => {
    await both(); for (let i = 0; i < 3; i++) change.mockRejectedValueOnce(BUSY());
    expect(await back()).toBe(false); expect(screen.getByText(NO)).toBeTruthy(); expect(undos()).toHaveLength(2); await back(); expect(ids()).toEqual(["b", "b"]);
    await act(async () => { fireEvent.click(within(screen.getByText(NO).closest(".ktoast") as HTMLElement).getByRole("button", { name: /Undo/ })); }); expect(ids()).toEqual(["b", "b", "b"]);
    clearUndo(); await back(); expect(ids()).toEqual(["b", "b", "b", "b"]); expect(screen.getByText("Taken back: Moved “Lunch”")).toBeTruthy(); await back(); expect(ids().slice(4)).toEqual(["a"]);
  });
  it("something else done in the app before it isn't touched either", async () => {
    show(); const older = vi.fn(); pushUndo("Completed “Order flowers”", older); await act(async () => { await edits.change(lunch(), { location: "y" }, "Moved “Lunch”"); }); change.mockClear(); change.mockRejectedValueOnce(BUSY()); await back(); await back(); expect(ids()).toEqual(["b", "b"]); expect(older).not.toHaveBeenCalled(); expect(await back()).toBe("Completed “Order flowers”"); expect(older).toHaveBeenCalledTimes(1);
  });
  it("pressed twice before there's an answer: the second waits, and goes on only when the first was done", async () => {
    await both(); let go!: (x: unknown) => void, no!: (x: unknown) => void; const wait = () => change.mockImplementationOnce(() => new Promise((a, b) => { go = a; no = b; }));
    wait(); await back(); await back(); expect(ids()).toEqual(["b"]); await act(async () => { no(BUSY()); }); expect(ids()).toEqual(["b"]); expect(screen.queryByText(/^Taken back/)).toBeNull();
    wait(); await back(); await back(); expect(ids()).toEqual(["b", "b"]); await act(async () => { go({ ...lunch(), before: {} }); }); expect(ids()).toEqual(["b", "b", "a"]); expect(screen.getByText("Taken back: Moved “Lunch”")).toBeTruthy(); expect(await screen.findByText("Taken back: Moved “Plan”")).toBeTruthy(); expect(await back()).toBeNull();
  });
  it("changed since, or gone: it can't ever be done, so it's off the list", async () => {
    for (const [why, words] of [["changed", "“Lunch” has been changed since, so Kanbo left it as it is."], ["gone", "“Lunch” isn't where it was any more, so there's nothing to take back."]]) { await both(); change.mockRejectedValueOnce(new CalendarError("no", 409, why)); await back(); expect(screen.getByText(words)).toBeTruthy(); expect(within(screen.getByText(words).closest(".ktoast") as HTMLElement).queryByRole("button", { name: /Undo/ })).toBeNull(); clearUndo(); await back(); expect(ids()).toEqual(["b", "a"]); cleanup(); clearUndo(); }
  });
  it("its own answer got lost: nobody can tell, nothing says that it stays, and the next ⌘Z asks for the same one again", async () => {
    await both(); change.mockRejectedValueOnce(LOST()); await back(); expect(screen.getByText(LOST().message)).toBeTruthy(); expect(screen.queryByText(/stays as it is|Taken back/)).toBeNull();
    change.mockRejectedValueOnce(new CalendarError("no", 409, "changed")); await back(); expect(ids()).toEqual(["b", "b"]); expect(screen.getByText("“Lunch” has been taken back already, or changed since. Kanbo left it as it is.")).toBeTruthy(); await back(); expect(ids()).toEqual(["b", "b", "a"]);
  });
  it("…and one that can't even be sent after that doesn't say that it stays either: the first may have been done", async () => {
    await both(); change.mockRejectedValueOnce(LOST()); await back(); const off = "Couldn't reach your calendar. Check your connection and try again."; change.mockRejectedValueOnce(new CalendarError(off, 0, "unavailable")); await back(); expect(screen.getByText(off)).toBeTruthy(); expect(ids()).toEqual(["b", "b"]);
    await back(); expect(await screen.findByText("Taken back: Moved “Lunch”")).toBeTruthy(); change.mockRejectedValueOnce(new CalendarError(off, 0, "unavailable")); await back(); expect(screen.getByText(`“Plan” stays as it is now. ${off}`)).toBeTruthy();
  });
  it("a change whose answer never came is the last thing too: ⌘Z says that nobody can tell, once, and takes back nothing older", async () => {
    const older = vi.fn(); show(); pushUndo("Completed “Order flowers”", older); await act(async () => { await edits.change(plan(), { location: "x" }, "Moved “Plan”"); }); change.mockRejectedValueOnce(LOST()); await act(async () => { await edits.change(lunch(), { location: "y" }, "Moved “Lunch”"); });
    expect(screen.getAllByText(LOST().message)).toHaveLength(1); expect(screen.queryByText(/^Kanbo can't tell whether “Lunch”/)).toBeNull(); change.mockClear(); const words = "Kanbo can't tell whether “Lunch” was changed. That can't be taken back from here.";
    await back(); expect(screen.getAllByText(words)).toHaveLength(1); await back(); clearUndo(); await back(); expect(change).not.toHaveBeenCalled(); expect(older).not.toHaveBeenCalled();
  });
  it("one that was refused was never done, so the last thing is the one before it", async () => {
    await both(); change.mockRejectedValueOnce(BUSY()); await act(async () => { await edits.change(event({ ...at("2027-01-08"), id: "c" }), { title: "z" }); }); await back(); expect(ids()).toEqual(["c", "b"]);
  });
  it("something added: still there when its Undo was refused, and the same one again next time; gone already is as good as taken away", async () => {
    for (const why of ["busy", "gone"]) { await both(); gone = []; await act(async () => { await edits.create("g1|primary", { title: "Paint", when: when("2027-01-08") }); }); const no = (x: unknown) => remove.mockImplementationOnce((e: ExternalEvent) => { gone.push({ e, undo: vi.fn(), now: vi.fn() }); const sent = Promise.reject(x); sent.catch(() => undefined); return { undo: () => false, now: () => undefined, sent }; });
    if (why === "gone") { no(new CalendarError("That event isn't there any more.", 404, "gone")); await back(); expect(screen.getByText("Taken back: Added “Paint”")).toBeTruthy(); await back(); expect(ids()).toEqual(["b"]); return; }
    no(BUSY()); await back(); expect(screen.getByText("“Paint” is still there. Google is busy just now. Try again in a minute.")).toBeTruthy(); await back(); expect(gone.map((g) => g.e.id)).toEqual(["g1:new", "g1:new"]); expect(change).not.toHaveBeenCalled(); expect(screen.getByText("Taken back: Added “Paint”")).toBeTruthy(); cleanup(); clearUndo(); }
  });
  it("one that's being added and got no answer is the last thing, until its form sends it again", async () => {
    await both(); create.mockRejectedValueOnce(LOST()); const add = () => edits.create("g1|primary", { title: "Paint", when: when("2027-01-08") }, undefined, "f1"); await act(async () => { await expect(add()).rejects.toThrow(); }); expect(screen.queryByText(LOST().message)).toBeNull(); await back(); expect(change).not.toHaveBeenCalled(); expect(screen.getByText("Kanbo can't tell whether “Paint” was added. That can't be taken back from here.")).toBeTruthy();
    await act(async () => { await add(); }); await back(); expect(gone.map((g) => g.e.id)).toEqual(["g1:new"]); await back(); expect(ids()).toEqual(["b"]);
  });
  it("a deletion that was refused is there again, and isn't the last thing; one nobody can tell about is", async () => {
    let no!: (x: unknown) => void; const wait = () => remove.mockImplementationOnce((e: ExternalEvent) => { gone.push({ e, undo: vi.fn(), now: vi.fn() }); return { undo: () => false, now: () => undefined, sent: new Promise((_, b) => { no = b; }) }; });
    for (const [x, hit] of [[new CalendarError("Only Ada can delete it.", 403, "no"), ["b"]], [LOST(), []]] as const) { await both(); wait(); await act(async () => { await edits.remove([block(event({ ...at("2027-01-08"), id: "c", title: "Paint" }))]); }); fireEvent.click(within(screen.getByText("Deleted “Paint”").closest(".ktoast") as HTMLElement).getByRole("button", { name: /Dismiss|Close/ })); await act(async () => { no(x); }); for (const name of screen.queryAllByRole("button", { name: /^Dismiss: (Only|No answer)/ })) fireEvent.click(name); clearUndo(); await back(); expect(ids()).toEqual(hit); if (!hit.length) expect(screen.getByText("Kanbo can't tell whether “Paint” was deleted. That can't be taken back from here.")).toBeTruthy(); cleanup(); clearUndo(); }
  });
  it("an answer: said to be taken back when it is, and not before; busy, it's still the last thing", async () => {
    await both(); const invite = event({ ...at("2027-01-08"), id: "i", title: "Review", mine: "yes", attendees: [{ ...ada, organizer: true }, { ...me, organizer: undefined }] }); await act(async () => { await say(invite, "maybe"); }); expect(screen.getByText("You said maybe to “Review”. Ada Park has been told.")).toBeTruthy();
    let go!: () => void; give.mockRejectedValueOnce(BUSY()); expect(await back()).toBe(false); expect(screen.getByText("You've still said maybe to “Review”. Google is busy just now. Try again in a minute.")).toBeTruthy(); expect(screen.queryByText(/has been told/)).toBeNull();
    give.mockImplementationOnce(() => new Promise<void>((ok) => { go = ok; })); await back(); expect(screen.queryByText(/has been told|Taken back/)).toBeNull(); await act(async () => { go(); }); expect(screen.getByText("You're back to yes for “Review”. Ada Park has been told.")).toBeTruthy(); expect(give.mock.calls.map((c) => c[1])).toEqual(["maybe", "yes", "yes"]); expect(change).not.toHaveBeenCalled();
  });
});

describe("several moved at once: what's said is what was done", () => {
  const two = () => [plan(), lunch()].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } }));
  it("one refused, or its question answered with no: the other one is named", async () => {
    show(); change.mockRejectedValueOnce(new CalendarError("That event isn't there any more.", 404, "gone")); await act(async () => { await edits.changeAll(two(), () => []); }); expect(screen.getByText("Moved “Lunch”")).toBeTruthy(); expect(screen.getByText("That event isn't there any more.")).toBeTruthy(); cleanup(); clearUndo();
    show(); change.mockRejectedValueOnce(new CalendarError("1 day of this series was changed by itself.", 409, "changed_days")); void edits.changeAll(two(), () => []); await screen.findByText("1 day of this series was changed by itself."); await press("Cancel"); expect(await screen.findByText("Moved “Lunch”")).toBeTruthy(); expect(screen.queryByText(/things/)).toBeNull();
  });
  it("tasks that went with them count, and are named where nothing else went", async () => {
    show(); const undo = vi.fn(); await act(async () => { await edits.changeAll(two(), () => [{ name: "Order flowers", back: undo }]); }); expect(screen.getByText("Moved 3 things")).toBeTruthy(); change.mockRejectedValue(BUSY()); await act(async () => { await edits.changeAll(two(), () => [{ name: "Order flowers", back: undo }]); }); expect(screen.getByText("Moved “Order flowers”")).toBeTruthy();
  });
  it("several days of a series that went with one of them have all gone", async () => {
    show(); void edits.changeAll([gym("2027-01-06"), gym("2027-01-13"), lunch()].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } })), () => []); await answer("All of them", "Move"); expect(await screen.findByText("Moved 3 things")).toBeTruthy(); expect(change).toHaveBeenCalledTimes(2);
  });
  it("taken back: the ones that weren't are tried again, and only those", async () => {
    show(); const undo = vi.fn(); await act(async () => { await edits.changeAll(two(), () => [{ name: "Order flowers", back: undo }]); }); change.mockClear(); change.mockImplementationOnce(async (e: ExternalEvent) => ({ ...e, before: {} })).mockRejectedValueOnce(BUSY()); await back(); expect(screen.getByText(NO)).toBeTruthy(); await back(); expect(ids()).toEqual(["a", "b", "b"]); expect(undo).toHaveBeenCalledTimes(1); expect(screen.getByText("Taken back: Moved 3 things")).toBeTruthy();
  });
  it("one that nobody can tell about isn't counted, and stays the last thing once the others are back", async () => {
    show(); change.mockRejectedValueOnce(LOST()); await act(async () => { await edits.changeAll(two(), () => []); }); expect(screen.getByText("Moved “Lunch”")).toBeTruthy(); await back(); expect(ids()).toEqual(["a", "b", "b"]); await back(); expect(screen.getByText("Kanbo can't tell whether “Plan” was moved. That can't be taken back from here.")).toBeTruthy();
  });
});

describe("to another calendar", () => {
  const outlook = { id: "m1", provider: "microsoft", email: me.email, canWrite: true, mayAsk: false, calendars: [{ key: "m1|cal", connectionId: "m1", calendarId: "cal", name: "Office", color: "#38a06b", provider: "microsoft", accountEmail: me.email, primary: true, canWrite: true }] };
  const met = (o: Partial<ExternalEvent> = {}) => event({ ...at("2027-01-06"), title: "Plan", attendees: [me, ada], ...o });
  const start = () => { extra = [outlook]; moveTo.mockImplementation(async (e: ExternalEvent, key: string) => ({ ...e, id: `in ${key}`, connectionId: key.split("|")[0], calendarId: key.split("|")[1], provider: key.startsWith("m1") ? "microsoft" : "google" })); show(); };
  it("into Outlook or out of it there's no box to untick: Outlook emails them. And they hear the truth last: taken back, they're told both ends again", async () => {
    for (const [e, to, home] of [[met(), "m1|cal", "g1|primary"], [met({ provider: "microsoft", connectionId: "m1", calendarId: "cal" }), "g1|primary", "m1|cal"]] as const) {
      start(); moveTo.mockClear(); void edits.moveTo(e, to); await screen.findByRole("dialog"); expect(dialog().queryByRole("checkbox")).toBeNull(); expect(dialog().getByText("Outlook emails the guest about it. It can't be told not to.")).toBeTruthy(); await press("Move"); await screen.findByText("Moved “Plan” to another calendar"); await press("Undo"); await screen.findByText("Taken back: Moved “Plan” to another calendar");
      expect(moveTo.mock.calls.map((c) => [c[1], c[2].tell])).toEqual([[to, true], [home, true]]); cleanup(); clearUndo();
    }
    start(); moveTo.mockClear(); void edits.moveTo(met(), "g1|studio"); await screen.findByRole("dialog"); fireEvent.click(dialog().getByLabelText("Email the guest about it")); await press("Move"); await waitFor(() => expect(moveTo.mock.calls[0][2].tell).toBe(false));
  });
  it("a series that loses what some of its days had of their own, after a yes to that: there's no way back, and it's said", async () => {
    start(); moveTo.mockRejectedValueOnce(new CalendarError("1 day of this series was changed by itself.", 409, "changed_days")); void edits.moveTo(gym("2027-01-06"), "g1|studio"); await answer("All of them", "Move"); await screen.findByText("1 day of this series was changed by itself."); await press("Go on");
    expect(await screen.findByText("Moved “Gym” to another calendar. That can't be taken back from here.")).toBeTruthy(); expect(undos()).toEqual([]); moveTo.mockClear(); await back(); expect(moveTo).not.toHaveBeenCalled();
  });
  it("taken back with no answer, it isn't tried twice: there could be two of it", async () => {
    start(); await act(async () => { await edits.moveTo(plan(), "g1|studio"); }); moveTo.mockClear(); moveTo.mockRejectedValueOnce(LOST()); await back(); expect(screen.getByText(LOST().message)).toBeTruthy(); await back(); expect(moveTo).toHaveBeenCalledTimes(1); expect(screen.getByText("Kanbo can't tell whether this was taken back: Moved “Plan” to another calendar")).toBeTruthy();
    moveTo.mockRejectedValueOnce(BUSY()); await act(async () => { await edits.moveTo(lunch(), "g1|studio"); }); expect(moveTo).toHaveBeenCalledTimes(2);
  });
  it("one day of a series comes back as an event of its own, and that's said; all of them, or one that was alone before, just come back", async () => {
    const taken = "Taken back: Moved “Gym” to another calendar", own = `${taken}. That day is on its own now, no longer part of the series.`; start(); moveTo.mockImplementation(async (e: ExternalEvent, key: string, how?: SendHow) => ({ ...e, id: `in ${key}`, calendarId: key.split("|")[1], ...(how?.which === "all" ? {} : { series: undefined }) }));
    for (const [which, says] of [[null, own], ["All of them", taken]] as const) { void edits.moveTo(gym("2027-01-06"), "g1|studio"); await answer(which, "Move"); await screen.findByText("Moved “Gym” to another calendar"); await back(); expect(await screen.findByText(says)).toBeTruthy(); cleanup(); clearUndo(); start(); moveTo.mockImplementation(async (e: ExternalEvent, key: string) => ({ ...e, id: `in ${key}` })); }
    await act(async () => { await edits.moveTo(gym("2027-01-06", { series: undefined }), "g1|studio"); }); await back(); expect(await screen.findByText(taken)).toBeTruthy();
  });
  it("what's typed in it goes along, there and back", async () => {
    start(); keptFor("u1"); const e = plan(); edit(e, { ...formOf(e, Z), title: "Typed" }, Z); await act(async () => { await edits.moveTo(e, "g1|studio"); }); expect(unsavedOf("in g1|studio")?.form.title).toBe("Typed"); await back(); expect(unsavedOf("in g1|primary")?.form.title).toBe("Typed"); expect(renamed).toEqual([["a", "in g1|studio"], ["in g1|studio", "in g1|primary"]]);
  });
});

describe("a change and its way back", () => {
  it("pass the new id on, both, and what's typed goes along", async () => {
    show(); keptFor("u1"); change.mockImplementation(async (e: ExternalEvent, p: { when: { start: string; end: string } }) => ({ ...e, id: `gym at ${p.when.start.slice(11, 13)}`, start: p.when.start, end: p.when.end, before: {} })); const e = gym("2027-01-06"); edit(e, { ...formOf(e, Z), notes: "Typed" }, Z);
    void edits.change(e, { when: when("2027-01-06", 12) }); await answer("All of them", "Save"); await waitFor(() => expect(unsavedOf("gym at 12")?.form.notes).toBe("Typed")); await back(); expect(unsavedOf("gym at 10")?.form.notes).toBe("Typed"); expect(renamed).toEqual([["g1:gym_2027-01-06", "gym at 12"], ["gym at 12", "gym at 10"]]); clearTaskDrafts();
  });
  it("under the same id there may be another day by then: the way back is for the one that was changed", async () => {
    show(); change.mockImplementation(async (e: ExternalEvent, p: { when?: { start: string; end: string } }) => ({ ...e, id: "s_07", ...(p.when ? { start: p.when.start } : {}), before: {} })); void edits.change(gym("2027-01-06", { id: "s_06" }), { when: when("2027-01-07") }); await answer("All of them", "Save"); await waitFor(() => expect(change).toHaveBeenCalled());
    live = [gym("2027-01-08", { id: "s_07" })]; await back(); expect(change.mock.calls[1][0].start).toBe(at("2027-01-07").start);
  });
  it("asked for once more after the question about changed days, the series goes to the time it was asked to, though that day stands elsewhere by then", async () => {
    show(); change.mockRejectedValueOnce(new CalendarError("1 day of this series was changed by itself.", 409, "changed_days")); const to = { start: "2027-01-06T10:30:00.000Z", end: "2027-01-06T11:30:00.000Z", tz: Z };
    void edits.change(gym("2027-01-06"), { when: to }); await answer("All of them", "Save"); await screen.findByText("1 day of this series was changed by itself."); live = [gym("2027-01-06", { start: "2027-01-06T10:45:00.000Z", end: "2027-01-06T11:45:00.000Z", moved: true })]; await press("Go on");
    // (a quarter of an hour on from where the series stands is three from where this day does: lib/cal/changes, and the server the same way)
    await waitFor(() => expect(change).toHaveBeenCalledTimes(2)); expect(change.mock.calls[1][1]).toEqual({ when: { start: "2027-01-06T11:15:00.000Z", end: "2027-01-06T12:15:00.000Z", tz: Z } }); expect(change.mock.calls[1][2]).toMatchObject({ which: "all", anyway: true });
  });
});
