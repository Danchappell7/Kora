/* What's asked, sent and taken back, with the real messages and ⌘Z, and a calendar that isn't there. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { useAskHow } from "./useAskHow";

const Z = "Europe/London", me: EventPerson = { email: "robin@people.example", name: "Robin Hale", self: true, organizer: true }, ada: EventPerson = { email: "ada@people.example", name: "Ada Park", rsvp: "yes" }, ben: EventPerson = { email: "ben@people.example", name: "Ben Osei", rsvp: "yes" };
const at = (day: string, h = 10) => ({ start: `${day}T${h}:00:00.000Z`, end: `${day}T${h + 1}:00:00.000Z` }), when = (day: string, h = 10): EventInput["when"] => ({ ...at(day, h), tz: Z });
const gym = (day: string, o: Partial<ExternalEvent> = {}) => event({ id: `g1:gym_${day}`, title: "Gym", series: "gym", ...at(day), ...o });
let edits: ReturnType<typeof useEdits>, gone: { e: ExternalEvent; how?: SendHow; undo: ReturnType<typeof vi.fn>; now: ReturnType<typeof vi.fn> }[];
const change = vi.fn(), moveTo = vi.fn(), create = vi.fn(), remove = vi.fn();
function Here() {
  const { ask, asking } = useAskHow(), toast = useToast();
  edits = useEdits({ data: { accounts: accounts(), change, moveTo, create, remove, details: async (e: ExternalEvent) => e } as unknown as CalendarData, ask, toast, zone: Z, now: () => undefined }); return <>{asking}</>;
}
const block = (e: ExternalEvent) => ({ kind: "event", id: e.id, event: e, movable: true }) as EventBlock;
const show = () => render(<ToastProvider><Here /></ToastProvider>);
const dialog = () => within(screen.getByRole("dialog")), press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole("button", { name })); }); };
const answer = async (which: string | null, go: string) => { await screen.findByRole("dialog"); if (which) fireEvent.click(dialog().getByLabelText(which)); await press(go); };
/** the app's ⌘Z, and the calendar's own after it (keys.ts) */
const back = async () => { let said: string | null | false = null; await act(async () => { if (hasUndo()) said = undoLast(); else edits.undo(); }); return said; };
beforeEach(() => {
  gone = []; clearUndo(); for (const f of [change, moveTo, create, remove]) f.mockReset();
  // (as the server: cut from a day on there's no way back)
  change.mockImplementation(async (e: ExternalEvent, p: Partial<EventInput>, how?: SendHow) => ({ ...e, ...(p.title !== undefined ? { title: p.title } : {}), ...(how?.which === "following" ? {} : { before: { put: { was: e.id } } }) }));
  remove.mockImplementation((e: ExternalEvent, how?: SendHow) => { const one = { e, how, undo: vi.fn(() => true), now: vi.fn(), sent: Promise.resolve() }; gone.push(one); return one; });
  create.mockImplementation(async (_: string, p: EventInput) => event({ id: "g1:new", title: p.title }));
});
afterEach(() => { cleanup(); clearUndo(); vi.useRealTimers(); });

describe("several days of one series at once", () => {
  const days = () => ["2027-01-20", "2027-01-06", "2027-01-13"].map((d) => gym(d)), moved = (e: ExternalEvent) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } });
  it("“All of them” is one change, from the earliest, and so is “those after it”", async () => {
    show(); void edits.changeAll(days().map(moved), "Moved 3 things", () => []); await answer("All of them", "Move");
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1)); expect(change.mock.calls[0].slice(0, 2)).toEqual([days()[1], { when: when("2027-01-06", 12) }]);
    void edits.changeAll([...days().map(moved), moved(event(at("2027-01-07")))], "Moved 4 things", () => []); await answer("This one and those after it", "Move"); await waitFor(() => expect(change).toHaveBeenCalledTimes(3)); expect(change.mock.calls.slice(1).map((c) => [c[0].id, c[2].which])).toEqual([["g1:gym_2027-01-06", "following"], ["g1:e1", "this"]]);
  });
  it("“Only this one” is each of them, and another series or calendar is its own", async () => {
    show(); void edits.changeAll(days().map(moved), "Moved 3 things", () => []); await answer(null, "Move"); await waitFor(() => expect(change).toHaveBeenCalledTimes(3));
    void edits.changeAll([gym("2027-01-06"), gym("2027-01-06", { id: "x", series: "other" }), gym("2027-01-06", { id: "y", calendarId: "studio" })].map(moved), "Moved", () => []); await answer("All of them", "Move"); await waitFor(() => expect(change).toHaveBeenCalledTimes(6));
  });
  it("deleted together: one deletion, and its message says one", async () => {
    show(); void edits.remove(days().map(block)); await answer("All of them", "Delete"); await screen.findByText("Deleted “Gym”"); expect(gone.map((g) => [g.e.id, g.how?.which])).toEqual([["g1:gym_2027-01-06", "all"]]);
  });
  it("taken back only when every one is: else it says which stays, and nothing says it was undone", async () => {
    show(); const a = event({ id: "a", title: "Lunch", ...at("2027-01-06") }), b = event({ id: "b", title: "Call", ...at("2027-01-07") });
    await act(async () => { await edits.changeAll([a, b].map(moved), "Moved 2 things", () => []); });
    change.mockImplementation(async (e: ExternalEvent) => { if (e.id === "b") throw new CalendarError("Somebody changed this event a moment ago.", 409, "changed"); return e; });
    expect(await back()).toBe(false); expect(await screen.findByText("“Call” has been changed since, so Kanbo left it as it is.")).toBeTruthy(); expect(screen.queryByText(/^Taken back/)).toBeNull();
    change.mockImplementation(async (e: ExternalEvent) => ({ ...e, before: {} })); await act(async () => { await edits.changeAll([a, b].map(moved), "Moved 2 things again", () => []); }); await press("Undo"); expect(await screen.findByText("Taken back: Moved 2 things again")).toBeTruthy();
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
    show(); void edits.changeAll([gym("2027-01-13"), event({ ...at("2027-01-07"), title: "Lunch" })].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } })), "Moved 2 things", () => []); await answer("This one and those after it", "Move");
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
    void edits.changeAll([g, m].map((e) => ({ e, patch: { when: when(e.start.slice(0, 10), 12) } })), "Moved 2 things", () => []); await screen.findByRole("dialog");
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
