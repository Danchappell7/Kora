/* Tasks: the keyboard keeps its place when one leaves the list, and each has its own address. A call's notes are read on the call.
   A note from a meeting is on everything the meeting is on, and people the CRM knows go by name. Formatting as it's typed in a note. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CrmTask, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { setSelectionOffsets, getSelectionOffsets } from "../../../components/docs/docDom";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { currentRoute, go, useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { RecordCalls, RecordMeetings } from "./calls";
import { CallsPage } from "./CallsPage";
import { Comments } from "./comments";
import { MeetingSheet } from "./MeetingSheet";
import { NewTask } from "./NewTask";
import { RecordNotes } from "./notes";
import { RecordTasks } from "./tasks";
import { TasksPage } from "./TasksPage";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm;
const put = (ui: ReactNode) => { const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>); };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

const rows = () => [...document.querySelectorAll<HTMLElement>(".kcr-task")];
const row = (title: string) => rows().find((r) => r.querySelector(".kcr-task-t")?.textContent === title)!;
const tick = (title: string) => [...row(title).querySelectorAll<HTMLElement>("button")].find((b) => !b.closest(".kcr-task-pick"))!;
const said = () => screen.getAllByRole("status").map((x) => x.textContent).join(" | ");
const three = async () => {
  crm = makeTestCrm();
  const r = crm.record("Castleford Homes");
  for (const t of await crm.backend.tasks({ includeDone: true })) await crm.backend.deleteTask(t.id);
  const made: CrmTask[] = [];
  for (const title of ["Ring Ann", "Send the quote", "Book the visit"]) made.push(await crm.backend.saveTask({ title, recordIds: [r.id], dueDate: `2030-01-0${made.length + 1}` }));
  return { r, made };
};

describe("keeping your place in a list of tasks", () => {
  for (const [where, page] of [["the Tasks page", () => <TasksPage route={{ page: "tasks" }} />], ["a record's tasks", () => <RecordTasks record={crm.record("Castleford Homes")} canWrite />]] as const) {
    it(`goes to the next one, then the one before, then the box that adds one: ${where}`, async () => {
      await three();
      put(page());
      await screen.findByText("Send the quote");
      act(() => tick("Send the quote").focus());
      fireEvent.click(tick("Send the quote"));
      await waitFor(() => expect(document.activeElement).toBe(tick("Book the visit")));
      expect(said()).toContain("Done: Send the quote");
      // the last one: back to the one before it
      fireEvent.click(tick("Book the visit"));
      await waitFor(() => expect(document.activeElement).toBe(tick("Ring Ann")));
      expect(said()).toContain("Done: Book the visit");
    });
  }
  it("after deleting one from its menu too, and to the box when it was the only one", async () => {
    await three();
    put(<RecordTasks record={crm.record("Castleford Homes")} canWrite />);
    await screen.findByText("Send the quote");
    const remove = async (title: string) => {
      const more = within(row(title)).getByRole("button", { name: `More for ${title}` });
      act(() => more.focus());
      fireEvent.click(more);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
      await waitFor(() => expect(row(title)).toBeUndefined());
    };
    await remove("Ring Ann");
    await waitFor(() => expect(document.activeElement).toBe(tick("Send the quote")));
    await remove("Send the quote"); await remove("Book the visit");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Add a task")));
  });
  it("leaves the keyboard alone when it's already somewhere else", async () => {
    await three();
    put(<><button>Elsewhere</button><TasksPage route={{ page: "tasks" }} /></>);
    await screen.findByText("Send the quote");
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    fireEvent.click(tick("Send the quote"));
    await waitFor(() => expect(said()).toContain("Done: Send the quote"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Elsewhere" }));
  });
  it("and after doing something with several", async () => {
    await three();
    put(<TasksPage route={{ page: "tasks" }} />);
    await screen.findByText("Send the quote");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Ring Ann" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Send the quote" }));
    const done = within(screen.getByRole("toolbar", { name: /selected$/ })).getByRole("button", { name: "Done" });
    act(() => done.focus());
    fireEvent.click(done);
    await waitFor(() => expect(document.activeElement).toBe(tick("Book the visit")));
  });
});

describe("a task's own address", () => {
  const Routed = () => { const r = useCrmRoute(); return r.page === "tasks" ? <TasksPage route={r} /> : null; };
  const opened = () => screen.getByRole("region", { name: "The task you opened" });

  it("opens that one, above the rest, finished or not and whoever it's for", async () => {
    const { r, made } = await three();
    const boot = await crm.backend.boot(crm.workspaceId), sam = boot.members.find((m) => m.id !== boot.me.id && m.role !== "guest")!;
    const theirs = await crm.backend.saveTask({ title: "Sam's own", assigneeId: sam.id, recordIds: [r.id] });
    await crm.backend.saveTask({ id: theirs.id, done: true });
    go({ page: "tasks", id: theirs.id });
    put(<Routed />);
    expect(await within(opened()).findByText("Sam's own")).toBeTruthy();
    expect(row("Sam's own").hasAttribute("data-done")).toBe(true);
    // another address, the same page: one that's in the list too shows once
    act(() => go({ page: "tasks", id: made[1].id }));
    expect(await within(opened()).findByText("Send the quote")).toBeTruthy();
    expect(screen.getAllByText("Send the quote").length).toBe(1);
    fireEvent.click(within(opened()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "The task you opened" })).toBeNull());
    expect(currentRoute()).toEqual({ page: "tasks" });
    expect(rows().length).toBe(3);
  });
  it("says so when it's gone, or was never there", async () => {
    const { made } = await three();
    await crm.backend.deleteTask(made[0].id);
    for (const id of [made[0].id, "11111111-2222-4333-8444-555555555555"]) {
      go({ page: "tasks", id });
      const x = put(<Routed />);
      expect(await within(opened()).findByText(/^This task isn’t here any more/)).toBeTruthy();
      x.unmount();
    }
  });
  it("is where New task's message goes, and what its notice links to", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes");
    put(<NewTask recordIds={[r.id]} title="Ring Tom" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Add/ }));
    fireEvent.click(await screen.findByRole("button", { name: "See the task" }));
    const made = (await crm.backend.tasks({ includeDone: true })).find((t) => t.title === "Ring Tom")!;
    expect(currentRoute()).toEqual({ page: "tasks", id: made.id });
  });
});

describe("a call's notes", () => {
  it("are on the call, in the lists, and found by the search, for a teammate too", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes");
    const i = await crm.backend.logActivity({ kind: "call", at: new Date().toISOString(), title: "Photography price", body: "Dana to quote by Friday.", outcome: null, recordIds: [r.id] });
    const c = await crm.backend.saveCall({ title: "Photography price", at: i.at, recordIds: [r.id], interactionId: i.id });
    expect(c.notes).toBe("Dana to quote by Friday.");
    const list = put(<RecordCalls record={r} canWrite />);
    const line = (await screen.findByText("Photography price")).closest("button")!;
    expect(line.textContent).toContain("Dana to quote by Friday.");
    fireEvent.click(line);
    expect((await screen.findByRole("region", { name: "Notes" })).textContent).toContain("Dana to quote by Friday.");
    list.unmount();
    put(<CallsPage route={{ page: "calls", id: c.id }} />);
    expect((await screen.findByRole("region", { name: "Notes" })).textContent).toContain("Dana to quote by Friday.");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search calls" }), { target: { value: "quote by friday" } });
    await waitFor(() => expect(screen.getAllByText("Photography price").length).toBeGreaterThan(0));
    // changed on the activity, they change here
    await crm.backend.updateActivity(i.id, { body: "Sam to quote by Monday." });
    expect((await crm.backend.calls({ ids: [c.id] }))[0].notes).toBe("Sam to quote by Monday.");
    expect((await crm.backend.searchActivity("monday quote")).map((h) => h.id)).toContain(c.id);
  });
});

describe("what comes of a meeting", () => {
  it("says who came to one that's over, not who's coming", async () => {
    crm = makeTestCrm();
    const co = crm.record("Castleford Homes"), [any] = await crm.backend.interactions({ recordIds: [co.id], kinds: ["meeting"] });
    const past = { ...any, title: "Kick-off", at: "2026-01-05T10:00:00.000Z", endsAt: "2026-01-05T11:00:00.000Z", participants: [{ email: "a@x.example", name: "Ann", role: "to", response: "accepted" }, { email: "b@x.example", name: "Bea", role: "to", response: "declined" }] } as Interaction;
    vi.spyOn(crm.backend, "interaction").mockResolvedValue(past);
    put(<MeetingSheet id={past.id} onClose={() => {}} />);
    const sheet = await screen.findByRole("dialog", { name: "Kick-off" });
    await within(sheet).findByText("Ann");
    expect(sheet.textContent).not.toMatch(/Coming/);
  });
  it("a note written from one is on every record it's with", async () => {
    crm = makeTestCrm();
    const co = crm.record("Castleford Homes");
    const [i] = await crm.backend.interactions({ recordIds: [co.id], kinds: ["meeting"] });
    expect(i.recordIds.length).toBeGreaterThan(1);
    const first = put(<RecordMeetings record={co} canWrite />);
    const write = (await screen.findAllByRole("button", { name: /^Write a note about/ }))[0];
    fireEvent.click(write);
    const title = await screen.findByRole("textbox", { name: "Note title" });
    // named after the meeting to begin with, as it is from Home and from the meeting itself
    expect((title as HTMLTextAreaElement).value).toBe(write.getAttribute("aria-label")!.replace("Write a note about ", ""));
    fireEvent.change(title, { target: { value: "Agreed the scope" } });
    await act(async () => { fireEvent.blur(title); });
    await waitFor(async () => { const n = (await crm.backend.notes({ limit: 5 })).find((x) => x.interactionId); expect(n).toBeTruthy(); expect([n!.recordId, ...n!.linkedIds].sort()).toEqual([...new Set((await crm.backend.interaction(n!.interactionId!)).recordIds)].sort()); });
    // and on the other one's Meetings, under that meeting
    first.unmount();
    const n = (await crm.backend.notes({ limit: 5 })).find((x) => x.interactionId)!, other = [n.recordId!, ...n.linkedIds].find((x) => x !== co.id)!;
    put(<RecordMeetings record={(await crm.backend.recordsById([other]))[0]} canWrite />);
    expect(await screen.findByRole("button", { name: "Agreed the scope" })).toBeTruthy();
  });
  it("calls a guest what the CRM does when the invitation only had an address", async () => {
    crm = makeTestCrm();
    const co = crm.record("Castleford Homes"), real = crm.backend.interactions.bind(crm.backend);
    const [i] = await real({ recordIds: [co.id], kinds: ["meeting"] }), person = (await crm.backend.recordsById(i.recordIds)).find((r) => r.id !== co.id)!;
    vi.spyOn(crm.backend, "interactions").mockImplementation(async (q) => (await real(q)).map((x) => ({ ...x, participants: x.participants.map((y) => ({ ...y, name: "" })) })));
    put(<RecordMeetings record={co} canWrite />);
    expect((await screen.findAllByText((t) => t.includes(person.name))).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/@\S+\.\S+/);
  });
});

describe("mentioning somebody who can't see it", () => {
  it("is said while the comment is being written, and only of them", async () => {
    crm = makeTestCrm();
    const boot = await crm.backend.boot(crm.workspaceId), [sam] = boot.members.filter((m) => m.role === "member" && m.id !== boot.me.id), first = sam.name.split(" ")[0];
    crm.object("deals").access = { workspace: 0, members: {} };
    const r = crm.record("New homes launch campaign");
    put(<Comments record={r} canWrite />);
    const box = await screen.findByRole("textbox", { name: /^Comment on/ });
    fireEvent.change(box, { target: { value: "What do you think?" } });
    expect(screen.queryByText(/won't be told/)).toBeNull();
    fireEvent.change(box, { target: { value: `What do you think, @${sam.name}?` } });
    expect((await screen.findByText(/won't be told/)).textContent).toBe(`${first} can't see deals, so won't be told.`);
    await act(async () => { await crm.backend.saveObject({ id: crm.object("deals").id, access: { workspace: 1, members: {} } }); });
    await waitFor(() => expect(screen.queryByText(/won't be told/)).toBeNull());
  });
});

describe("formatting as it's typed in a note", () => {
  const line = () => screen.getAllByRole("textbox").find((x) => x.classList.contains("kdoc-text")) as HTMLElement;
  const press = (el: HTMLElement, text: string) => { for (const c of text) { insert(el, getSelectionOffsets(el)!.start, c); fireEvent.input(el, { data: c, inputType: "insertText" }); } };
  /** as a browser does: into the text the caret is in, formatting and all */
  const insert = (el: HTMLElement, at: number, c: string) => {
    const sel = window.getSelection()!, node = sel.anchorNode!;
    if (node.nodeType === Node.TEXT_NODE) { const o = sel.anchorOffset; (node as Text).insertData(o, c); sel.collapse(node, o + c.length); } else { el.append(c); setSelectionOffsets(el, at + c.length); }
  };
  it("bold when the last star is typed; the next words are plain; undo gives the stars back", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes"), n = await crm.backend.saveNote({ title: "Visit", recordId: r.id, body: [{ id: "a", type: "p", spans: [{ text: "Send " }] }], text: "Send" });
    put(<RecordNotes record={r} canWrite openId={n.id} />);
    await screen.findByRole("textbox", { name: "Note title" });
    act(() => { line().focus(); setSelectionOffsets(line(), 5); });
    press(line(), "**the price**");
    await waitFor(() => expect(line().querySelector("strong")?.textContent).toBe("the price"));
    expect(line().textContent).toBe("Send the price");
    fireEvent.keyDown(line(), { key: "z", metaKey: true, ctrlKey: true });
    await waitFor(() => expect(line().textContent).toBe("Send **the price**"));
    expect(line().querySelector("strong")).toBeNull();
    fireEvent.keyDown(line(), { key: "z", metaKey: true, ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(line().querySelector("strong")?.textContent).toBe("the price"));
  });
  it("what's typed after it is plain, a letter or a space", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes"), n = await crm.backend.saveNote({ title: "Visit", recordId: r.id, body: [{ id: "a", type: "p", spans: [] }], text: "" });
    put(<RecordNotes record={r} canWrite openId={n.id} />);
    await screen.findByRole("textbox", { name: "Note title" });
    act(() => { line().focus(); setSelectionOffsets(line(), 0); });
    press(line(), "_soon_ and `x` y");
    await waitFor(() => expect(line().textContent).toBe("soon and x y"));
    expect(line().querySelector("em")?.textContent).toBe("soon");
    expect(line().querySelector("code")?.textContent).toBe("x");
  });
});
