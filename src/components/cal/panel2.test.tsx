import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventPerson, ExternalEvent, Project } from "../../data/types";
import { PROJECTS } from "../../data/data";
import type { CalendarData } from "../../lib/cal/types";
import { addDays, dayAt, localZone } from "../../lib/cal/days";
import { clearTaskDrafts } from "../../lib/taskDrafts";
import { claimLocalData } from "../../auth/localData";
import { screenOf } from "../../test/screen";
import { CalendarError } from "../../data/store";
import { ToastProvider } from "../Toast";
import { CalendarPage } from "./CalendarPage";
import { event, usePretend, type Asked } from "./panel/pretendCal";
import { forget, keepNote, putAside } from "./panel/unsaved";

// (the page whole, over calendars that aren't there: words that are being typed while something else happens)
let events: ExternalEvent[], opts: { asked: Asked[]; refuse: { now?: string; reason?: string } }, warn: Partial<CalendarData>, poke: () => void;
vi.mock("../../lib/cal/useCalendar", () => ({ useCalendar: () => { const d = usePretend(events, opts), [, go] = useState(0); poke = () => go((n) => n + 1); return { ...d, ...warn }; } }));

const AT = new Date("2027-01-04T09:53:00Z"), zone = localZone(), today = dayAt(AT.getTime(), zone), KEPT = "kanbo-unsaved:robin:calendar";
const people = [{ id: "robin", name: "Robin Hale", email: "robin@people.example" }, { id: "ada", name: "Ada Park", email: "ada@people.example" }, { id: "ben", name: "Ben Osei", email: "ben@people.example" }, { id: "maya", name: "Maya Osei", email: "maya@people.example" }];
const mine10 = { start: `${today}T10:30:00Z`, end: `${today}T11:30:00Z` };
const adas: EventPerson[] = [{ email: "ada@people.example", name: "Ada Park", organizer: true }, { email: "robin@people.example", name: "Robin Hale", self: true, rsvp: "asked" }];

let screenIs: ReturnType<typeof screenOf>;
const page = (me = "robin") => <ToastProvider><CalendarPage tasks={[]} projects={PROJECTS as Project[]} people={people} me={me} connections={[]} scope="mine" onScope={() => undefined} readOnly={false} onOpenTask={() => undefined} onPatchTask={() => undefined} onToggleTask={() => undefined} onCreateTask={() => ""} onOpenSettings={() => undefined} /></ToastProvider>;
const show = (me?: string) => render(page(me));
const asked = (what: string) => opts.asked.filter((a) => a.what === what);
const box = () => document.querySelector<HTMLElement>(".kcal-detail, .kcp-sheet.kcp-detail")!, right = () => within(box());
const open = async (title = "Budget review") => { fireEvent.click(right().getByRole("button", { name: new RegExp(title) })); await waitFor(() => expect(right().getByRole("button", { name: "Close" })).toBeTruthy()); };
const save = async () => { await act(async () => { fireEvent.click(right().getByRole("button", { name: /^Save/ })); }); };
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(right().getByRole("button", { name })); }); };
const pick = async (field: RegExp, item: string | RegExp) => { fireEvent.click(right().getByRole("button", { name: field })); await act(async () => { fireEvent.click(within([...document.querySelectorAll<HTMLElement>("[data-kpop]")].slice(-1)[0]).getByText(item)); }); };
const field = (name: string) => right().getByLabelText(name, { selector: "input, textarea" }) as HTMLInputElement;
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
/** as somebody would: they're in it */
const into = (name: string, value?: string) => { const el = field(name); act(() => el.focus()); if (value !== undefined) fireEvent.change(el, { target: { value } }); return el; };
const key = (k: string, o: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...o });
const later = <T,>() => { let say!: (v: T) => void, no!: (e: Error) => void; const answer = new Promise<T>((a, b) => { say = a; no = b; }); return { answer, say, no }; };
const status = () => right().queryByRole("status")?.textContent ?? "";
const fresh = async () => { act(() => { (document.activeElement as HTMLElement | null)?.blur(); }); key("c"); await waitFor(() => expect(right().getByRole("button", { name: "Cancel" })).toBeTruthy()); };
const messages = () => document.querySelector(".ktoasts")?.textContent ?? "";
/** the calendar has this now */
const hear = (...now: ExternalEvent[]) => act(() => { warn.events = now; poke(); });
/** the page is loaded again: only what the tab keeps is there */
const reload = async () => { const was = sessionStorage.getItem(KEPT); cleanup(); clearTaskDrafts(); if (was) sessionStorage.setItem(KEPT, was); await act(async () => { show(); }); };
/** the browser's question before it leaves */
const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: AT }); localStorage.clear(); sessionStorage.clear(); screenIs = screenOf(1600); warn = {};
  events = [event({ ...mine10 })]; opts = { asked: [], refuse: {} };
});
afterEach(() => { cleanup(); act(() => { ["g1:e1", "g1:e1-moved", "g1:new1", "g1:other"].forEach((id) => { forget(id); keepNote(id, null); }); putAside(null); }); clearTaskDrafts(); screenIs.back(); vi.useRealTimers(); });

describe("a box that somebody is typing in stays", () => {
  const slow = () => { const all: ReturnType<typeof later<ExternalEvent>>[] = []; warn.details = () => { const l = later<ExternalEvent>(); all.push(l); return l.answer; }; return all; };
  it("the notes, while the newest details are fetched after a save, or after somebody else's change", async () => {
    show(); await open(); const all = slow(); const notes = into("Notes"); type("Title", "Once"); await save(); expect(field("Notes")).toBe(notes); expect(document.activeElement).toBe(notes);
    fireEvent.change(notes, { target: { value: "ask about the van" } }); hear(event({ ...mine10, title: "Once", etag: "7", location: "Room 4" }));
    expect(field("Notes")).toBe(notes); expect(notes.value).toBe("ask about the van"); expect(document.activeElement).toBe(notes); expect(field("Place").value).toBe("Room 4"); expect(all.length).toBeGreaterThan(0);
  });
  it("very long notes that aren't the newest are looked at before they're written over", async () => {
    const long = "long ".repeat(900); events = [event({ ...mine10, description: undefined })]; let now = { ...events[0], description: long }; warn.details = async () => now;
    show(); await open(); await waitFor(() => expect(right().getByRole("button", { name: "Change the notes" })).toBeTruthy()); await press("Change the notes"); type("Notes", "mine instead");
    now = { ...now, description: `${long} and theirs`, etag: "2" }; const wait = later<ExternalEvent>(); warn.details = () => wait.answer; hear(event({ ...mine10, description: undefined, etag: "2" }));
    expect(field("Notes").value).toBe("mine instead"); await save(); expect(asked("change")).toHaveLength(0); await act(async () => wait.say(now));
    expect(asked("change")).toHaveLength(0); expect(field("Notes").value).toBe("mine instead"); expect(box().textContent).toMatch(/notes/i); await save(); expect(asked("change")).toHaveLength(1); expect(asked("change")[0].patch).toEqual({ description: "mine instead" });
  });
  it("the event comes back from its save under another id: its panel isn't built anew", async () => {
    const one = later<ExternalEvent>(); warn.change = () => one.answer; show(); await open(); type("Title", "From here on"); await save(); const place = into("Place", "Roo");
    const made = event({ ...mine10, id: "g1:other", title: "From here on", etag: "2" }); await act(async () => { warn.events = [made]; poke(); one.say(made); }); 
    expect(field("Place")).toBe(place); expect(document.activeElement).toBe(place); expect(place.value).toBe("Roo"); expect(field("Title").value).toBe("From here on");
  });
  it("somebody else deletes it, or it goes to a day that isn't shown", async () => {
    show(); await open(); const place = into("Place", "Roo"); hear(); expect(field("Place")).toBe(place); expect(document.activeElement).toBe(place); cleanup(); forget("g1:e1"); warn = {};
    show(); await open(); const again = into("Place", "Room"); hear(event({ ...mine10, start: "2027-03-01T10:30:00Z", end: "2027-03-01T11:30:00Z", etag: "3" })); expect(field("Place")).toBe(again); expect(document.activeElement).toBe(again);
  });
});

describe("a page that's loaded again", () => {
  it("has the changes that weren't saved, and the browser asks before it goes", async () => {
    show(); await open(); expect(asks()).toBe(false); type("Title", "Half typed"); expect(asks()).toBe(true); await reload();
    fireEvent.click(await screen.findByRole("button", { name: "Go on" })); await waitFor(() => expect(field("Title").value).toBe("Half typed")); await press("Discard"); expect(asks()).toBe(false); expect(sessionStorage.getItem(KEPT)).toBeNull();
  });
  it("has something new that was being written, and a word with an answer", async () => {
    events = [event({ ...mine10, mine: "asked", canEdit: false, attendees: adas })]; show(); await open(); await press("Add a note"); type("A note with your answer", "Ten minutes late"); expect(asks()).toBe(true); act(() => key("Escape")); await fresh(); type("Title", "Half a thought"); await reload();
    expect(messages()).toMatch(/Half a thought/); await fresh(); await press("Go on with it"); expect(field("Title").value).toBe("Half a thought"); await press("Cancel"); await open(); expect(field("A note with your answer").value).toBe("Ten minutes late");
  });
  it("is asked about no more once it's put aside, and keeps it still", async () => {
    show(); await fresh(); type("Title", "Later perhaps"); expect(asks()).toBe(true); await press("Cancel"); expect(asks()).toBe(false); await reload(); await fresh(); await press("Go on with it"); expect(field("Title").value).toBe("Later perhaps");
  });
  it("signed out, nothing of it is left: not in the tab, not in memory, and nobody is asked", async () => {
    const at = show(); await open(); type("Title", "Private"); act(() => key("Escape")); await fresh(); type("Title", "Very private"); expect(sessionStorage.getItem(KEPT)).toContain("Very private");
    act(() => { clearTaskDrafts(); }); expect(asks()).toBe(false); type("Title", "Very private!"); at.unmount(); expect(Object.keys(sessionStorage).filter((k) => k.includes("calendar"))).toEqual([]); expect(asks()).toBe(false);
    show(); expect(screen.queryByText(/aren't saved/)).toBeNull(); await fresh(); expect(right().queryByText(/isn't added yet/)).toBeNull();
  });
  it("somebody else signs in at the same desk: what the one before left is gone, their own stays", async () => {
    sessionStorage.setItem(KEPT, "{}"); sessionStorage.setItem("kanbo-unsaved:ada:calendar", "{}"); sessionStorage.setItem("kanbo-unsaved:robin:doc:1", "x"); act(() => { claimLocalData("ada"); });
    expect(sessionStorage.getItem(KEPT)).toBeNull(); expect(sessionStorage.getItem("kanbo-unsaved:ada:calendar")).toBe("{}"); expect(sessionStorage.getItem("kanbo-unsaved:robin:doc:1")).toBe("x");
  });
  it("what can't be read is left where it is", async () => { sessionStorage.setItem(KEPT, "{\"all\":3"); show(); await open(); type("Title", "Works"); expect(field("Title").value).toBe("Works"); });
});

describe("a name under People that wasn't picked", () => {
  it("the only one it can mean is asked in", async () => {
    show(); await fresh(); type("Title", "Lunch"); into("Ask somebody", "ada"); await press(/^Add event/); await waitFor(() => expect(asked("create")[0]?.patch?.people).toEqual([{ email: "ada@people.example", name: "Ada Park" }]));
  });
  it("two it could mean, or nobody: nothing is sent, and the box says so", async () => {
    show(); await open(); type("Title", "Lunch"); into("Ask somebody", "osei"); await save(); expect(asked("change")).toHaveLength(0); expect(document.activeElement).toBe(field("Ask somebody")); expect(right().getByRole("alert").textContent).toMatch(/“osei” hasn’t been added/);
    into("Ask somebody", "sam@gantry.example"); expect(right().queryByRole("alert")).toBeNull(); await save(); fireEvent.click(within(screen.getAllByRole("dialog").slice(-1)[0]).getByRole("button", { name: "Save" })); await waitFor(() => expect(asked("change")[0]?.patch?.people).toEqual([{ email: "sam@gantry.example" }]));
  });
  it("⌘Enter doesn't take the first of several either", async () => {
    show(); await fresh(); type("Title", "Lunch"); into("Ask somebody", "osei"); await act(async () => { key("Enter", { metaKey: true }); }); expect(asked("create")).toHaveLength(0); expect(right().getByRole("alert")).toBeTruthy();
  });
});

describe("on a phone", () => {
  it("messages have a place above what's opened, and the page its own again when that's closed", async () => {
    screenIs.back(); screenIs = screenOf(390); show(); const at = () => document.documentElement.dataset.kcpSaid, el = document.querySelector<HTMLElement>('[data-block="g1:e1"] .kcb-open')!; expect(at()).toBeUndefined(); await act(async () => { fireEvent.click(el); });
    await waitFor(() => expect(at()).toBe("low")); await act(async () => { key("Escape"); }); await waitFor(() => expect(at()).toBeUndefined()); expect(document.documentElement.style.getPropertyValue("--kcp-said")).toBe("");
  });
});

describe("an answer to an invitation", () => {
  const invited = (o: Partial<ExternalEvent>) => { events = [event({ ...mine10, canEdit: false, attendees: adas.map((p) => (p.self ? { ...p, rsvp: o.mine } : p)), ...o })]; };
  it("No says what was answered and to whom it went, and Undo sends the one before", async () => {
    invited({ mine: "yes" }); show(); await open(); await press("No"); await waitFor(() => expect(messages()).toMatch(/You said no to “Budget review”\. Ada Park has been told\./));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); }); await waitFor(() => expect(asked("answer").map((a) => a.to)).toEqual(["no", "yes"]));
  });
  it("where there was none, it can be shown instead", async () => {
    invited({ mine: "asked" }); show(); await open(); await press("No"); await waitFor(() => expect(messages()).toMatch(/Ada Park has been told/)); expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Show it" })); }); await waitFor(() => expect(right().getByRole("button", { name: "No" }).getAttribute("aria-pressed")).toBe("true")); expect(asked("answer")).toHaveLength(1);
  });
  it("two presses are one answer, and the one that's given isn't sent again", async () => {
    invited({ mine: "asked" }); const wait = later<void>(), sent: string[] = []; warn.answer = (_, a) => { sent.push(a); return wait.answer; }; show(); await open(); await press("Maybe"); await press("Maybe"); await press("Yes"); await act(async () => wait.say()); expect(sent).toEqual(["maybe"]);
    cleanup(); warn = {}; invited({ mine: "yes" }); show(); await open(); await press("Yes"); expect(asked("answer")).toHaveLength(0);
  });
});

describe("words in an event that isn't there any more", () => {
  it("go on in a new one, without the guests it had", async () => {
    events = [event({ ...mine10, attendees: [{ email: "robin@people.example", name: "Robin Hale", self: true, organizer: true }, { email: "ben@people.example", name: "Ben Osei", rsvp: "yes" }] })];
    show(); await open(); type("Title", "Budget, again"); type("Notes", "bring the plan"); act(() => key("Escape")); warn.details = async () => { throw new CalendarError("That event isn't in the calendar any more.", 404, "gone"); }; hear();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Go on" })); }); await waitFor(() => expect(right().getByRole("button", { name: /^Add event/ })).toBeTruthy());
    expect(field("Title").value).toBe("Budget, again"); expect(field("Notes").value).toBe("bring the plan"); expect(field("Starts").value).toBe("10:30"); expect(messages()).toMatch(/isn't in the calendar any more/); expect(screen.queryByText(/aren't saved/)).toBeNull();
    await press(/^Add event/); await waitFor(() => expect(asked("create")[0]?.patch).toMatchObject({ title: "Budget, again", description: "bring the plan" })); expect(asked("create")[0].patch?.people ?? []).toEqual([]);
  });
  it("taken back just after it was added, there's no line about its words", async () => {
    show(); await fresh(); type("Title", "Lunch"); await press(/^Add event/); await waitFor(() => expect(right().getByRole("button", { name: "Close" })).toBeTruthy()); type("Place", "Room 9"); expect(status()).toMatch(/You've changed/);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Undo" })); }); await waitFor(() => expect(asked("remove")).toHaveLength(1)); expect(screen.queryByText(/aren't saved/)).toBeNull(); expect(asks()).toBe(false);
  });
});

describe("what's typed while something new is being added", () => {
  const slow = () => { const one = later<ExternalEvent>(); warn.create = () => one.answer; return { ...one, say: (e: ExternalEvent) => { warn.events = [e]; poke(); one.say(e); } }; };
  const made = (o: Partial<ExternalEvent> = {}) => event({ ...mine10, id: "g1:new1", title: "Lunch", ...o });
  it("is in the event that was made, where the hand was, and not saved yet", async () => {
    const one = slow(); show(); await fresh(); type("Title", "Lunch"); await press(/^Add event/); const place = into("Place", "Mill La"); expect(place.value).toBe("Mill La"); await act(async () => one.say(made()));
    await waitFor(() => expect(right().getByRole("button", { name: "Close" })).toBeTruthy()); expect(field("Place").value).toBe("Mill La"); expect(document.activeElement).toBe(field("Place")); expect(status()).toMatch(/You've changed the place/);
  });
  it("is in the form still when it's refused, and in what's kept when the form was closed", async () => {
    const one = slow(); show(); await fresh(); type("Title", "Lunch"); await press(/^Add event/); type("Notes", "by the window"); await act(async () => one.no(new Error("Not now."))); expect(field("Notes").value).toBe("by the window"); expect(field("Title").value).toBe("Lunch");
    const two = slow(); await act(async () => poke()); await press(/^Add event/); type("Notes", "by the window, at one"); await press("Close"); await act(async () => two.no(new Error("Not now."))); await fresh(); await press("Go on with it"); expect(field("Notes").value).toBe("by the window, at one");
  });
  it("nothing typed meanwhile: the keys are the page's again, and Backspace isn't this event's end", async () => {
    show(); await fresh(); into("Title", "Lunch"); await act(async () => { key("Enter"); }); await waitFor(() => expect(right().getByRole("button", { name: "Close" })).toBeTruthy()); expect(box().contains(document.activeElement)).toBe(true); expect(document.activeElement!.matches("input, textarea")).toBe(false);
    await act(async () => { key("Backspace"); }); expect(asked("remove")).toHaveLength(0);
  });
});

describe("the keyboard's place", () => {
  it("stays in the panel after Save and Discard, and Backspace deletes nothing", async () => {
    show(); await open(); for (const name of ["Discard", "Save"]) {
      type("Title", `Before ${name}`); act(() => right().getByRole("button", { name: new RegExp(`^${name}`) }).focus()); await act(async () => { fireEvent.click(document.activeElement!); }); await waitFor(() => expect(right().queryByRole("button", { name: "Discard" })).toBeNull());
      await waitFor(() => expect(box().contains(document.activeElement)).toBe(true)); await act(async () => { key("Backspace"); }); expect(asked("remove")).toHaveLength(0); expect(screen.queryByRole("dialog")).toBeNull();
    }
  });
  it("goes from Add a call to Take it off, and back", async () => {
    show(); await open(); const add = right().getByRole("button", { name: /Google Meet/ }); act(() => add.focus()); await act(async () => { fireEvent.click(add); }); expect(document.activeElement?.textContent).toBe("Take it off");
    await act(async () => { fireEvent.click(document.activeElement!); }); expect(document.activeElement?.textContent).toMatch(/Google Meet/);
  });
});

describe("something that repeats on other days than its own", () => {
  const tomorrow = addDays(today, 1);
  it("is on the first day it has as soon as that's chosen, its block with it, and back again", async () => {
    show(); await fresh(); type("Title", "Yoga"); const day = () => right().getByRole("button", { name: /^(Day|Starts on)/ }).textContent; const was = day();
    await pick(/^Repeat/, "Another way…"); await press("Tuesday"); await press("Monday"); expect(day()).not.toBe(was); expect(document.querySelector('.kcal-body [data-block="draft"] .kcb-open')!.getAttribute("aria-label")).toMatch(/Tuesday 5 January/);
    await press("Monday"); expect(day()).toBe(was); await press("Monday");
    await press(/^Add event/); await waitFor(() => expect(asked("create")).toHaveLength(1)); expect(asked("create")[0].patch?.repeat).toMatch(/BYDAY=TU/); expect((asked("create")[0].patch?.when as { start: string }).start.slice(0, 10)).toBe(tomorrow);
  });
  it("one of a series stays on its own day", async () => {
    events = [event({ ...mine10, series: "s1", repeat: "FREQ=WEEKLY;BYDAY=MO" })]; show(); await open(); const was = right().getAllByRole("button").map((b) => b.textContent).find((t) => /4 Jan/.test(t ?? "")); expect(was).toBeTruthy(); await pick(/^Repeat/, "Another way…"); await press("Tuesday"); await press("Monday"); expect(right().getAllByRole("button").some((b) => b.textContent === was)).toBe(true);
  });
});
