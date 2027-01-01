import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { CrmRecord, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { useRecord } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { currentRoute, go } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { useFinishDeletes } from "./around";
import { RecordCalls, RecordMeetings } from "./calls";
import { CallsPage } from "./CallsPage";
import { Comments } from "./comments";
import { RecordFiles } from "./files";
import { LogCall } from "./LogCall";
import { MeetingSheet } from "./MeetingSheet";
import { NotePane } from "./notes";
import { NotesPage } from "./NotesPage";
import { TasksPage } from "./TasksPage";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm;
const show = (ui: ReactNode, opts?: Parameters<typeof makeTestCrm>[0]) => { crm = makeTestCrm(opts); return put(ui); };
const put = (ui: ReactNode) => { const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>); };
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
function Live({ name, children }: { name: string; children(r: CrmRecord): ReactNode }) {
  const { record } = useRecord(crm.record(name).id);
  return record ? <>{children(record)}</> : null;
}
const meeting = async (over: Partial<Interaction> = {}) => {
  const r = crm.record("Castleford Homes");
  const [i] = await crm.backend.interactions({ recordIds: [r.id], kinds: ["meeting"] });
  const it = { ...i, ...over };
  vi.spyOn(crm.backend, "interaction").mockImplementation(async () => it);
  return it;
};
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

describe("one meeting, opened", () => {
  it("says when, where, who's coming, and joins", async () => {
    crm = makeTestCrm();
    const soon = new Date(Date.now() + 3600000).toISOString();
    const i = await meeting({ title: "Site visit", at: soon, endsAt: null, place: "Unit 4, Leeds", joinUrl: "https://meet.example/abc", participants: [
      { email: "a@x.example", name: "Ann", role: "to", response: "declined" }, { email: "b@x.example", name: "Bea", role: "organizer", response: "accepted" }] });
    put(<MeetingSheet id={i.id} onClose={() => {}} />);
    const sheet = await screen.findByRole("dialog", { name: "Site visit" });
    expect(await within(sheet).findByText("Unit 4, Leeds")).toBeTruthy();
    const join = within(sheet).getByRole("link", { name: /^Join/ });
    expect(join.getAttribute("href")).toBe("https://meet.example/abc");
    expect(join.getAttribute("rel")).toContain("noopener");
    const people = within(within(sheet).getByRole("region", { name: "People" })).getAllByRole("listitem").map((x) => x.textContent);
    expect(people[0]).toMatch(/Bea.*Organiser.*Coming/);
    expect(people[1]).toMatch(/Ann.*Not coming/);
  });

  it("never joins anything but https", async () => {
    crm = makeTestCrm();
    const i = await meeting({ title: "Odd", at: new Date(Date.now() + 3600000).toISOString(), endsAt: null, joinUrl: "javascript:alert(1)" });
    put(<MeetingSheet id={i.id} onClose={() => {}} />);
    await screen.findByRole("region", { name: "Records" });
    expect(screen.queryByRole("link", { name: /^Join/ })).toBeNull();
  });

  it("asks to see one that's private, once", async () => {
    crm = makeTestCrm();
    const i = await meeting({ title: null, body: null, userId: "somebody-else", share: "metadata" });
    const ask = vi.spyOn(crm.backend, "requestAccess").mockResolvedValue(undefined as never);
    put(<MeetingSheet id={i.id} onClose={() => {}} />);
    expect(await screen.findByRole("dialog", { name: "Meeting" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Ask to see it" }));
    expect(await screen.findByText(/^Asked\./)).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(i.id);
  });

  it("doesn't offer to ask about a protected address", async () => {
    crm = makeTestCrm();
    const i = await meeting({ title: null, protected: true, userId: "somebody-else" });
    put(<MeetingSheet id={i.id} onClose={() => {}} />);
    expect(await screen.findByText(/with a protected address/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask to see it" })).toBeNull();
  });

  it("says when it couldn't load, and tries again", async () => {
    crm = makeTestCrm();
    const spy = vi.spyOn(crm.backend, "interaction").mockRejectedValueOnce(new CrmError("OFFLINE", "You're offline."));
    put(<MeetingSheet id="nope" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Try again/ }));
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(1));
  });
});

describe("logging what happened", () => {
  it("logs a meeting with its place and length, and it shows on the record", async () => {
    crm = makeTestCrm();
    const close = vi.fn(), r = crm.record("Stratum Software");
    put(<><LogCall recordIds={[r.id]} kind="meeting" onClose={close} /><Live name="Stratum Software">{(x) => <RecordMeetings record={x} canWrite onOpenRecord={() => {}} />}</Live></>);
    type(await screen.findByRole("textbox", { name: "What was it about?" }), "Kick-off");
    type(screen.getByRole("textbox", { name: "Where" }), "Their office");
    type(screen.getByRole("textbox", { name: "Length in minutes" }), "45");
    fireEvent.click(screen.getByRole("button", { name: /^Log meeting/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const i = (await crm.backend.interactions({ recordIds: [r.id], kinds: ["meeting"] })).find((x) => x.title === "Kick-off")!;
    expect(i.place).toBe("Their office");
    expect(Date.parse(i.endsAt!) - Date.parse(i.at)).toBe(45 * 60000);
    expect((await screen.findAllByRole("button", { name: "Kick-off" })).length).toBeGreaterThan(0);
  });

  it("asks what one of the workspace's own kinds asks, and won't go without what's required", async () => {
    crm = makeTestCrm();
    const kind = await crm.backend.saveActivityKind({ name: "Showroom tour", icon: "calendar", attributes: [
      { id: "site", title: "Site", type: "text", required: true }, { id: "stage", title: "Stage", type: "select", options: [{ id: "o1", title: "First" }, { id: "o2", title: "Second" }] }] } as never);
    const close = vi.fn(), r = crm.record("Stratum Software");
    put(<LogCall recordIds={[r.id]} onClose={close} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Showroom tour" }));
    fireEvent.click(screen.getByRole("button", { name: /^Log it/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Fill in Site/);
    type(screen.getByRole("textbox", { name: /^Site/ }), "Leeds");
    fireEvent.click(screen.getByRole("button", { name: "Second" }));
    fireEvent.click(screen.getByRole("button", { name: /^Log it/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const i = (await crm.backend.interactions({ recordIds: [r.id], kinds: ["other"] }))[0];
    expect(i).toMatchObject({ kindId: kind.id, title: "Showroom tour", kindValues: { site: "Leeds", stage: "o2" } });
  });

  it("an answer that got lost: the next press goes on with what's in, as the form has it now", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software"), b = crm.backend, close = vi.fn(), all = async (kind: "call" | "meeting") => (await b.interactions({ recordIds: [r.id], kinds: [kind], limit: 500 })).filter((i) => /^Terms/.test(i.title ?? ""));
    const lose = (method: "logActivity" | "saveCall") => { const real = (b[method] as (a: unknown) => Promise<unknown>).bind(b); vi.spyOn(b, method).mockImplementationOnce((async (a: unknown) => { await real(a); throw new CrmError("OFFLINE", "Kanbo couldn't be reached."); }) as never); };
    for (const [kind, button, method] of [["call", /^Log call/, "logActivity"], ["call", /^Log call/, "saveCall"], ["meeting", /^Log meeting/, "logActivity"]] as const) {
      const before = (await all(kind)).length, pages = (await b.calls({ recordId: r.id })).length, { unmount } = put(<LogCall recordIds={[r.id]} kind={kind} onClose={close} />), title = `Terms ${method} ${kind}`;
      type(await screen.findByRole("textbox", { name: "What was it about?" }), title); lose(method);
      fireEvent.click(screen.getByRole("button", { name: button })); expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be reached/);
      expect(screen.getByRole("radio", { name: "Something else" })).toBeDisabled();   // (it's in as what it was)
      type(screen.getByRole("textbox", { name: "Length in minutes" }), "25"); close.mockClear(); fireEvent.click(screen.getByRole("button", { name: button })); await waitFor(() => expect(close).toHaveBeenCalled());
      const now = await all(kind); expect([title, now.length - before, (await b.calls({ recordId: r.id })).length - pages]).toEqual([title, 1, kind === "call" ? 1 : 0]);
      if (method === "logActivity") { const i = now.find((x) => x.title === title)!; expect(Date.parse(i.endsAt!) - Date.parse(i.at)).toBe(25 * 60_000); }
      unmount();
    }
  });
  it("two answers lost, and other words in between: still the one call, on the records it has now", async () => {
    crm = makeTestCrm(); const r = crm.record("Stratum Software"), b = crm.backend, close = vi.fn(), calls = async () => (await b.interactions({ recordIds: [r.id], kinds: ["call"], limit: 500 })).filter((i) => /^Terms/.test(i.title ?? ""));
    const press = () => fireEvent.click(screen.getByRole("button", { name: /^Log call/ })), words = async (t: string) => type(await screen.findByRole("textbox", { name: "What was it about?" }), t);
    const lose = (method: "logActivity" | "updateActivity" | "saveCall") => { const real = (b[method] as (...a: unknown[]) => Promise<unknown>).bind(b); vi.spyOn(b, method).mockImplementationOnce((async (...a: unknown[]) => { await real(...a); throw new CrmError("OFFLINE", "Kanbo couldn't be reached."); }) as never); };
    const log = vi.spyOn(b, "logActivity"), pages = (await b.calls({ recordId: r.id })).length; put(<LogCall recordIds={[r.id]} onClose={close} />);
    await words("Terms one"); lose("logActivity"); press(); await screen.findByRole("alert");
    await words("Terms two"); lose("updateActivity"); press(); await waitFor(async () => expect((await calls()).map((i) => i.title)).toEqual(["Terms two"])); await screen.findByRole("alert");
    await words("Terms three"); lose("saveCall"); press(); await waitFor(async () => expect(await b.calls({ recordId: r.id })).toHaveLength(pages + 1)); await screen.findByRole("alert");
    await words("Terms four"); press(); await waitFor(() => expect(close).toHaveBeenCalled());
    expect((await calls()).map((i) => i.title)).toEqual(["Terms four"]); expect(await b.calls({ recordId: r.id })).toHaveLength(pages + 1); expect(log).toHaveBeenCalledTimes(1);
  });
  it("another one at the same minute isn't taken for it", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software"), b = crm.backend, close = vi.fn(); const at = new Date(); at.setSeconds(0, 0);
    await b.logActivity({ kind: "call", at: at.toISOString(), title: "Delivery", body: "", outcome: null, recordIds: [r.id] });
    vi.useFakeTimers({ toFake: ["Date"], now: at.getTime() + 1000 }); put(<LogCall recordIds={[r.id]} onClose={close} />);
    type(await screen.findByRole("textbox", { name: "What was it about?" }), "Terms"); b.failNext("logActivity", new CrmError("OFFLINE", "You're offline."));
    fireEvent.click(screen.getByRole("button", { name: /^Log call/ })); await screen.findByRole("alert"); fireEvent.click(screen.getByRole("button", { name: /^Log call/ })); await waitFor(() => expect(close).toHaveBeenCalled());
    const then = async () => (await b.interactions({ recordIds: [r.id], kinds: ["call"] })).filter((i) => i.at === at.toISOString()).map((i) => i.title).sort(); expect(await then()).toEqual(["Delivery", "Terms"]);
    // (…and theirs is found behind it)
    close.mockClear(); cleanup(); put(<LogCall recordIds={[r.id]} onClose={close} />); type(await screen.findByRole("textbox", { name: "What was it about?" }), "Colours");
    const real = b.logActivity.bind(b); vi.spyOn(b, "logActivity").mockImplementationOnce(async (a) => { await real(a); throw new CrmError("UNKNOWN", "That took too long."); });
    fireEvent.click(screen.getByRole("button", { name: /^Log call/ })); await screen.findByRole("alert"); fireEvent.click(screen.getByRole("button", { name: /^Log call/ })); await waitFor(() => expect(close).toHaveBeenCalled()); vi.useRealTimers();
    expect(await then()).toEqual(["Colours", "Delivery", "Terms"]);
  });

  it("changes a call that was logged, and the call behind it", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software"), at = new Date(Date.now() - 7200000).toISOString();
    const i = await crm.backend.logActivity({ kind: "call", at, title: "Terms", body: "", outcome: null, recordIds: [r.id] });
    const c = await crm.backend.saveCall({ title: "Terms", at, durationMin: 10, recordIds: [r.id], interactionId: i.id });
    const close = vi.fn();
    put(<LogCall recordIds={[r.id]} edit={i} onClose={close} />);
    expect(await screen.findByRole("dialog", { name: "Edit call" })).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Length in minutes" }) as HTMLInputElement).value).toBe("10"));
    type(screen.getByRole("textbox", { name: "What was it about?" }), "Contract terms");
    type(screen.getByRole("textbox", { name: "Length in minutes" }), "25");
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect((await crm.backend.interaction(i.id)).title).toBe("Contract terms");
    expect((await crm.backend.calls({ recordId: r.id })).find((x) => x.id === c.id)).toMatchObject({ title: "Contract terms", durationMin: 25 });
  });

  it("deletes one from the list, and Undo brings it back", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software");
    await crm.backend.logActivity({ kind: "meeting", at: new Date().toISOString(), title: "Wrong one", body: "", outcome: null, recordIds: [r.id] });
    put(<Live name="Stratum Software">{(x) => <RecordMeetings record={x} canWrite onOpenRecord={() => {}} />}</Live>);
    const drop = async () => { fireEvent.click(await screen.findByRole("button", { name: "More for Wrong one" })); fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" })); await waitFor(() => expect(screen.queryByRole("button", { name: "Wrong one" })).toBeNull()); };
    await drop();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByRole("button", { name: "Wrong one" })).toBeTruthy();
    await drop();
    act(() => { fireEvent.click(screen.getByRole("button", { name: /^Dismiss: Meeting deleted/ })); });
    await waitFor(async () => expect((await crm.backend.interactions({ recordIds: [r.id], kinds: ["meeting"] })).some((i) => i.title === "Wrong one")).toBe(false));
  });

  it("writes down a delete the page closed on, and nothing that was undone", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software"), log = (title: string) => crm.backend.logActivity({ kind: "meeting", at: new Date().toISOString(), title, body: "", outcome: null, recordIds: [r.id] });
    const gone = await log("Going"); await log("Staying");
    vi.spyOn(crm.backend, "deleteActivity").mockImplementation(() => new Promise(() => {})); // it left with the page, and never got there
    put(<Live name="Stratum Software">{(x) => <RecordMeetings record={x} canWrite onOpenRecord={() => {}} />}</Live>);
    const drop = async (name: string) => { fireEvent.click(await screen.findByRole("button", { name: `More for ${name}` })); fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" })); await waitFor(() => expect(screen.queryByRole("button", { name })).toBeNull()); };
    await drop("Staying");
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await drop("Going");
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    const kept = Object.keys(localStorage).filter((k) => k.startsWith("kanbo-crm-deleting:"));
    expect(kept.map((k) => JSON.parse(localStorage.getItem(k)!))).toEqual([[gone.id]]);
  });

  it("finishes what the last visit left as the CRM opens, and forgets what had gone already", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software"), left = await crm.backend.logActivity({ kind: "meeting", at: new Date().toISOString(), title: "Left over", body: "", outcome: null, recordIds: [r.id] });
    const at = `kanbo-crm-deleting:activity:${crm.workspaceId}:${crm.backend.bootSync(crm.workspaceId).me.id}`;
    localStorage.setItem(at, JSON.stringify([left.id, "11111111-1111-4111-8111-111111111111"]));
    const Opens = () => { useFinishDeletes(); return null; };
    put(<Opens />);
    await waitFor(() => expect(localStorage.getItem(at)).toBeNull());
    expect((await crm.backend.interactions({ recordIds: [r.id], kinds: ["meeting"] })).map((i) => i.title)).not.toContain("Left over");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers no menu on what came from a calendar", async () => {
    show(<Live name="Castleford Homes">{(x) => <RecordMeetings record={x} canWrite onOpenRecord={() => {}} />}</Live>);
    await screen.findByRole("region", { name: "Meetings" });
    expect((await screen.findAllByRole("listitem")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /^More for/ })).toBeNull();
  });
});

describe("calls", () => {
  it("narrows to a person and a time, remembers it, and clears", async () => {
    crm = makeTestCrm();
    const spy = vi.spyOn(crm.backend, "calls");
    const { unmount } = put(<CallsPage route={{ page: "calls" }} />);
    await screen.findByRole("button", { name: /Budget and timings with Castleford/ });
    fireEvent.click(screen.getByRole("button", { name: "Filter by when" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Last 7 days" }));
    await waitFor(() => expect(spy.mock.calls.some(([q]) => !!q.since)).toBe(true));
    expect(screen.getByRole("button", { name: "When: Last 7 days" })).toBeTruthy();
    unmount();
    put(<CallsPage route={{ page: "calls" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear when" }));
    expect(await screen.findByRole("button", { name: /Budget and timings with Castleford/ })).toBeTruthy();
  });

  it("sums one up a chosen way, and writes the follow-up", async () => {
    crm = makeTestCrm();
    const t = await crm.backend.saveCallTemplate({ name: "Discovery", prompt: "What do they need?" });
    const sum = vi.spyOn(crm.backend, "summarizeCall"), follow = vi.spyOn(crm.backend, "followUp");
    put(<Live name="Castleford Homes">{(r) => <RecordCalls record={r} canWrite onOpenRecord={() => {}} />}</Live>);
    fireEvent.click(await screen.findByRole("button", { name: /Budget and timings with Castleford/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^Summarise/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Discovery" }));
    await waitFor(() => expect(sum).toHaveBeenCalledWith(expect.any(String), t.id));
    fireEvent.click(await screen.findByRole("button", { name: "Write a follow-up" }));
    await waitFor(() => expect(follow).toHaveBeenCalledTimes(1));
  });
});

describe("several tasks at once", () => {
  it("ticks some by keyboard, finishes them together, and one Undo puts them back", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software"), titles = ["One of three", "Two of three", "Three of three"];
    for (const title of titles) await crm.backend.saveTask({ title, recordIds: [r.id], dueDate: "2020-01-01" });
    put(<TasksPage route={{ page: "tasks" }} />);
    for (const t of titles) fireEvent.click(await screen.findByRole("checkbox", { name: `Select ${t}` }));
    const bar = await screen.findByRole("toolbar", { name: /./ });
    fireEvent.click(within(bar).getByRole("button", { name: /^Done/ }));
    const done = async () => (await crm.backend.tasks({ includeDone: true })).filter((t) => titles.includes(t.title) && t.done).length;
    await waitFor(async () => expect(await done()).toBe(3));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(async () => expect(await done()).toBe(0));
  });
});

describe("a new note on the notes page", () => {
  // the address shows at once, before anything else that's waiting to be drawn: as it does in a browser
  function Page() {
    const [r, setR] = useState(currentRoute);
    useEffect(() => { const on = () => flushSync(() => setR(currentRoute())); window.addEventListener("kanbo:crm-nav", on); return () => window.removeEventListener("kanbo:crm-nav", on); }, []);
    return r.page === "notes" ? <NotesPage route={r} /> : null;
  }
  it("keeps its words and its editor when its first save gives it an address", async () => {
    crm = makeTestCrm();
    go({ page: "notes" });
    put(<Page />);
    fireEvent.click((await screen.findAllByRole("button", { name: "New note" }))[0]);
    const title = await screen.findByRole("textbox", { name: "Note title" });
    type(title, "Loose note");
    // (jsdom leaves window.event on the last click, which would draw the save's changes all at once: a browser doesn't)
    Object.defineProperty(window, "event", { value: undefined, configurable: true, writable: true });
    await waitFor(() => expect(window.location.pathname).toMatch(/\/notes\/.+/), { timeout: 4500 });
    const now = screen.getByRole("textbox", { name: "Note title" }) as HTMLTextAreaElement;
    expect(now).toBe(title);
    expect(now.value).toBe("Loose note");
    // and what's written next goes on the same note
    type(now, "Loose note, longer");
    await waitFor(async () => expect((await crm.backend.notes({})).filter((n) => n.title.startsWith("Loose note")).map((n) => n.title)).toEqual(["Loose note, longer"]), { timeout: 4500 });
  }, 12000);
});

describe("adding tasks quickly", () => {
  it("takes the next one while the last is still saving", async () => {
    crm = makeTestCrm();
    const real = crm.backend.saveTask.bind(crm.backend);
    vi.spyOn(crm.backend, "saveTask").mockImplementation(async (t) => { await new Promise((r) => setTimeout(r, 120)); return real(t); });
    put(<TasksPage route={{ page: "tasks" }} />);
    const box = await screen.findByRole("combobox", { name: "Add a task" });
    for (const t of ["Alpha job", "Beta job"]) { type(box, t); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); }); }
    await waitFor(async () => expect((await crm.backend.tasks({})).filter((t) => / job$/.test(t.title))).toHaveLength(2));
  });
  it("puts back what didn't save, and says so", async () => {
    crm = makeTestCrm();
    put(<TasksPage route={{ page: "tasks" }} />);
    const box = await screen.findByRole("combobox", { name: "Add a task" });
    crm.backend.failNext("saveTask", new CrmError("OFFLINE", "You're offline."));
    type(box, "Gamma job"); await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); });
    await waitFor(() => expect((box as HTMLInputElement).value).toBe("Gamma job"));
    expect(await screen.findByText("You're offline.")).toBeTruthy();
  });
});

describe("a task that repeats", () => {
  it("is set from its menu, and ticking it off brings the next", async () => {
    crm = makeTestCrm();
    const r = crm.record("Stratum Software");
    await crm.backend.saveTask({ title: "Weekly check in", recordIds: [r.id], dueDate: "2020-01-01" });
    put(<TasksPage route={{ page: "tasks" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Weekly check in" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Repeat/ }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Every week" }));
    expect(await screen.findByRole("img", { name: "Every week" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Done: Weekly check in" }));
    await waitFor(async () => expect((await crm.backend.tasks({ recordId: r.id })).filter((t) => t.title === "Weekly check in" && !t.done)).toHaveLength(1));
    expect(await screen.findByRole("checkbox", { name: "Done: Weekly check in" })).toBeTruthy();
  });
});

describe("links among the files", () => {
  it("adds one, renames it, and leaves out what belongs to a note", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes");
    await crm.backend.uploadFile(r.id, new File(["x"], "in-a-note.png", { type: "image/png" }), "note-1");
    put(<Live name="Castleford Homes">{(x) => <RecordFiles record={x} canWrite />}</Live>);
    fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
    const box = await screen.findByRole("dialog", { name: /link/i });
    type(within(box).getByRole("textbox", { name: "Link" }), "docs.example.com/deck");
    type(within(box).getByRole("textbox", { name: /^Name/ }), "Pitch deck");
    fireEvent.click(within(box).getByRole("button", { name: "Add link" }));
    const link = await screen.findByRole("link", { name: /Pitch deck/ });
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual(["https://docs.example.com/deck", "_blank", "noopener noreferrer"]);
    expect(screen.queryByText("in-a-note.png")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More for Pitch deck" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Rename/ }));
    const input = await screen.findByRole("textbox", { name: "Name of Pitch deck" });
    type(input, "Spring deck"); fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(async () => expect((await crm.backend.files(r.id)).some((f) => f.name === "Spring deck")).toBe(true));
  });
});

describe("a comment made on a list", () => {
  it("says which list, and a list's own comments stay to that list", async () => {
    crm = makeTestCrm();
    const boot = crm.backend.bootSync(crm.workspaceId), l = boot.lists[0], e = (await crm.backend.entries(l.id))[0];
    const [{ name }] = await crm.backend.recordsById([e.recordId]);
    await crm.backend.saveComment({ recordId: e.recordId, body: "On the record" });
    await crm.backend.saveComment({ recordId: e.recordId, entryId: e.id, body: "On the list" });
    const { unmount } = put(<Live name={name}>{(r) => <Comments record={r} canWrite />}</Live>);
    await screen.findByText("On the list");
    expect(await screen.findByText(`In ${l.name}`)).toBeTruthy();
    unmount();
    put(<Live name={name}>{(r) => <Comments record={r} entryId={e.id} canWrite />}</Live>);
    await screen.findByText("On the list");
    expect(screen.queryByText("On the record")).toBeNull();
  });
});

describe("records, pictures and people in a note", () => {
  const png = () => new File(["png"], "plan.png", { type: "image/png" });
  const paste = (el: Element, files: File[]) => fireEvent.paste(el, { clipboardData: { getData: () => "", files } });

  it("shows a record by the name it has now, and opens it", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes");
    const n = await crm.backend.saveNote({ title: "T", recordId: r.id, text: "x", body: [{ id: "a", type: "p", spans: [{ text: "See " }, { text: "An old name", href: `/crm/o/companies/${r.id}` }] }] });
    put(<NotePane note={n} recordId={r.id} />);
    const chip = await screen.findByText("Castleford Homes", { selector: ".kcr-ref" });
    expect(chip.getAttribute("role")).toBe("link");
    // looking at it changes nothing
    expect((await crm.backend.notes({ recordId: r.id })).find((x) => x.id === n.id)!.updatedAt).toBe(n.updatedAt);
  });

  it("puts a pasted picture in, kept with the record, and out of the Files tab", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes"), up = vi.spyOn(crm.backend, "uploadFile");
    let id = "";
    put(<NotePane note={null} recordId={r.id} onSaved={(n) => { id = n.id; }} />);
    paste((await screen.findAllByRole("textbox")).find((x) => x.classList.contains("kdoc-text"))!, [png()]);
    expect(await screen.findByRole("figure", { name: "Picture: plan.png" })).toBeTruthy();
    expect(up).toHaveBeenCalledWith(r.id, expect.any(File), id);
    await waitFor(async () => {
      const n = (await crm.backend.notes({ recordId: r.id })).find((x) => x.id === id)!;
      expect((n.body as { spans?: { href?: string }[] }[]).some((b) => /^crm-file:/.test(b.spans?.[0]?.href ?? ""))).toBe(true);
    }, { timeout: 4000 });
    expect((await crm.backend.notes({ recordId: r.id })).filter((x) => x.id === id || (!x.title && !x.text.trim())).length).toBe(1);
  });

  it("says a note needs a record before it can hold one", async () => {
    show(<NotePane note={null} recordId={null} />);
    paste((await screen.findAllByRole("textbox")).find((x) => x.classList.contains("kdoc-text"))!, [png()]);
    expect(await screen.findByText(/Link this note to a record first/)).toBeTruthy();
  });

  it("says when somebody mentioned can't open what it's about", async () => {
    crm = makeTestCrm();
    const boot = crm.backend.bootSync(crm.workspaceId), r = crm.record("Castleford Homes"), o = crm.object("companies"), m = boot.members.find((x) => x.role === "member")!;
    o.access = { workspace: 0, members: {} };
    const n = await crm.backend.saveNote({ title: "T", recordId: r.id, text: "x", body: [{ id: "a", type: "p", spans: [{ text: `@${m.name}`, mention: m.id }] }] });
    put(<NotePane note={n} recordId={r.id} />);
    expect(await screen.findByText(new RegExp(`${m.name.split(" ")[0]} can't open`))).toBeTruthy();
  });
});
