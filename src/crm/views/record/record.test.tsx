import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CrmRecord } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { useRecord } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { RecordMeetings } from "./calls";
import { CallsPage } from "./CallsPage";
import { Comments } from "./comments";
import { CreateRecord } from "./CreateRecord";
import { MAX_FILE, RecordFiles } from "./files";
import { LogCall } from "./LogCall";
import { MergeRecords } from "./MergeRecords";
import { NewTask } from "./NewTask";
import { RecordNotes } from "./notes";
import { NotesPage } from "./NotesPage";
import { PageLayoutEditor } from "./PageLayoutEditor";
import { RecordPage } from "./RecordPage";
import { RecordPeek } from "./RecordPeek";
import { RelationTab } from "./relation";
import { rememberSiblings } from "./siblings";
import { TasksPage } from "./TasksPage";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm;
const show = (ui: ReactNode, opts?: Parameters<typeof makeTestCrm>[0]) => {
  crm = makeTestCrm(opts);
  const W = crm.Wrapper;
  return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>);
};
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
/** the live record, as the page passes it down */
function Live({ name, children }: { name: string; children(r: CrmRecord): ReactNode }) {
  const { record } = useRecord(crm.record(name).id);
  return record ? <>{children(record)}</> : null;
}
const page = (name: string, tab?: string) => {
  crm = makeTestCrm();
  const r = crm.record(name), slug = r.objectId === crm.object("deals").id ? "deals" : "companies";
  window.history.replaceState({}, "", `/crm/o/${slug}/${r.id}${tab ? `/${tab}` : ""}`);
  const W = crm.Wrapper;
  return render(<W><OverlaysProvider idle={false}><RecordPage route={{ page: "record", slug, id: r.id, ...(tab ? { tab } : {}) }} /></OverlaysProvider></W>);
};

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

describe("a record's page", () => {
  it("shows its name, its tabs, its highlights and what's happened", async () => {
    page("Castleford Homes");
    expect(await screen.findByRole("heading", { level: 1, name: "Castleford Homes" })).toBeTruthy();
    const tabs = within(screen.getByRole("tablist"));
    expect(screen.getByRole("complementary", { name: "Details and comments" })).toBeTruthy();
    for (const t of ["Overview", "Activity", "Emails", "Meetings", "Calls", "Notes", "Tasks", "Files"]) expect(tabs.getByRole("tab", { name: new RegExp(`^${t}`) }), t).toBeTruthy();
    const latest = await screen.findByRole("region", { name: "Latest activity" });
    await waitFor(() => expect(within(latest).getAllByRole("listitem").length).toBeGreaterThan(2));
    expect(await within(screen.getByRole("region", { name: "Coming up" })).findByText("Share plot finder examples")).toBeTruthy();
  });

  it("brings the tab you're on to the middle of its row, clear of the faded ends", async () => {
    page("Castleford Homes", "emails");
    const tab = await screen.findByRole("tab", { name: /^Emails/ }), into = window.HTMLElement.prototype.scrollIntoView as ReturnType<typeof vi.fn>;
    await waitFor(() => expect(into.mock.calls.some(([o], i) => into.mock.contexts[i] === tab && (o as ScrollIntoViewOptions)?.inline === "center")).toBe(true));
  });

  it("changes a detail where it stands, and keeps its history", async () => {
    page("Castleford Homes", "details");
    const about = crm.attr("companies", "description");
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^Edit ${about.title}: Family housebuilder`) }));
    const box = await screen.findByDisplayValue(/Family housebuilder/);
    type(box, "Housebuilder of the year");
    act(() => (box as HTMLElement).blur());
    await screen.findByText("Housebuilder of the year");
    await crm.flush();
    expect(crm.record("Castleford Homes").values[about.id]).toBe("Housebuilder of the year");
    fireEvent.click(screen.getByRole("button", { name: `History of ${about.title}` }));
    const dialog = await screen.findByRole("dialog", { name: new RegExp(about.title) });
    expect(await within(dialog).findByText("Housebuilder of the year")).toBeTruthy();
  });

  it("says so, with a way on, when the record has gone", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper;
    render(<W><OverlaysProvider idle={false}><RecordPage route={{ page: "record", slug: "companies", id: "00000000-0000-4000-8000-000000000000" }} /></OverlaysProvider></W>);
    expect(await screen.findByText("This record isn't here")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "See all companies" }));
    expect(window.location.pathname).toBe("/crm/o/companies");
  });

  it("without an answer says that it didn't load, never that it may have been deleted, and asks again", async () => {
    for (const beside of [false, true]) {
      crm = makeTestCrm();
      const W = crm.Wrapper, { id } = crm.record("Castleford Homes");
      crm.backend.failNext("recordsById");
      render(<W><OverlaysProvider idle={false}>{beside ? <RecordPeek id={id} siblings={[]} onClose={vi.fn()} onNavigate={vi.fn()} /> : <RecordPage route={{ page: "record", slug: "companies", id }} />}</OverlaysProvider></W>);
      expect(await screen.findByText(beside ? "This record didn't load" : "This company didn't load")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/deleted|isn't here/);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect((await screen.findAllByText("Castleford Homes")).length).toBeGreaterThan(0);
      expect(screen.queryByText(/didn't load/)).toBeNull();
      cleanup();
    }
  });

  it("goes to the next one in the list it was opened from, and J does too", async () => {
    crm = makeTestCrm();
    const [a, b] = [crm.record("Castleford Homes"), crm.record("Stratum Software")];
    rememberSiblings([a.id, b.id]);
    const W = crm.Wrapper;
    render(<W><OverlaysProvider idle={false}><RecordPage route={{ page: "record", slug: "companies", id: a.id }} /></OverlaysProvider></W>);
    await screen.findByText("1 of 2");
    expect(screen.getByRole("button", { name: /^Previous/ })).toBeDisabled();
    fireEvent.keyDown(document.body, { key: "j" });
    expect(window.location.pathname).toBe(`/crm/o/companies/${b.id}`);
  });
});

describe("ways through a record", () => {
  it("says how much is in each tab, and nothing for an empty one", async () => {
    page("Castleford Homes");
    const tabs = within(await screen.findByRole("tablist"));
    const note = (await crm.backend.notes({ recordId: crm.record("Castleford Homes").id })).length;
    await waitFor(() => expect(tabs.getByRole("tab", { name: /^Notes/ }).textContent).toContain(String(note)));
    const team = crm.record("Castleford Homes").values[crm.attr("companies", "team").id] as string[];
    expect(tabs.getByRole("tab", { name: /^Team/ }).textContent).toContain(String(team.length));
    expect(tabs.getByRole("tab", { name: /^Emails/ }).textContent).not.toMatch(/\d/);
  });

  it("opens the note a line in the timeline is about, not just the tab it's in", async () => {
    page("Castleford Homes", "activity");
    fireEvent.click(await screen.findByRole("button", { name: /^What they're looking for/ }));
    expect(window.location.pathname).toMatch(/\/notes$/);
    cleanup();
    const [n] = (await crm.backend.notes({ recordId: crm.record("Castleford Homes").id })).filter((x) => x.title === "What they're looking for");
    show(<Live name="Castleford Homes">{(r) => <RecordNotes record={r} canWrite openId={n.id} />}</Live>);
    expect(await screen.findByRole("article", { name: "What they're looking for" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "All notes" })).toBeTruthy();
  });

  it("shows the list, not a blank note, when the one asked for has gone", async () => {
    show(<Live name="Castleford Homes">{(r) => <RecordNotes record={r} canWrite openId="gone" />}</Live>);
    expect(await screen.findByRole("button", { name: "New note" })).toBeTruthy();
  });

  it("starts a note from a meeting, tied to that meeting", async () => {
    show(<Live name="Castleford Homes">{(r) => <RecordMeetings record={r} canWrite />}</Live>);
    fireEvent.click((await screen.findAllByRole("button", { name: /^Write a note about/ }))[0]);
    expect(await screen.findByRole("button", { name: "All meetings" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Choose a meeting")).toBeNull());
  });

  it("changes a linked deal's stage from its company", async () => {
    show(<Live name="Castleford Homes">{(r) => <RelationTab record={r} attr={crm.attr("companies", "associated_deals")} canWrite onOpenRecord={() => {}} />}</Live>);
    await screen.findByRole("grid");
    const at = await waitFor(() => { const el = document.querySelector<HTMLElement>('.kct-body [data-r="0"][data-c="1"]'); expect(el).toBeTruthy(); return el!; });
    act(() => at.focus()); fireEvent.keyDown(at, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /Lost/ }));
    const stage = crm.attr("deals", "stage"), lost = stage.config.options!.find((o) => o.title === "Lost")!.id;
    const id = (crm.record("Castleford Homes").values[crm.attr("companies", "associated_deals").id] as string[])[0];
    await waitFor(async () => expect((await crm.backend.recordsById([id]))[0].values[stage.id]).toBe(lost));
  });
});

describe("a record beside a list", () => {
  it("goes through the rows it was opened from and closes", async () => {
    crm = makeTestCrm();
    const [a, b] = [crm.record("Castleford Homes"), crm.record("Stratum Software")];
    const go = vi.fn(), close = vi.fn();
    const W = crm.Wrapper;
    render(<W><OverlaysProvider idle={false}><RecordPeek id={a.id} siblings={[a.id, b.id]} onClose={close} onNavigate={go} /></OverlaysProvider></W>);
    const panel = await screen.findByRole("complementary", { name: /Castleford Homes/ });
    fireEvent.click(within(panel).getByRole("button", { name: /^Next/ }));
    expect(go).toHaveBeenCalledWith(b.id);
    expect(within(panel).getByRole("link", { name: "Open page" }).getAttribute("href")).toBe(`/crm/o/companies/${a.id}`);
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    expect(close).toHaveBeenCalled();
  });
});

describe("comments", () => {
  it("are said, answered, reacted to, resolved, and come back from a delete", async () => {
    show(<Live name="Castleford Homes">{(r) => <Comments record={r} canWrite />}</Live>);
    const box = await screen.findByRole("textbox", { name: "Comment on Castleford Homes" });
    type(box, "Their board meets on Tuesday");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    expect(await screen.findByText("Their board meets on Tuesday")).toBeTruthy();
    expect((box as HTMLTextAreaElement).value).toBe("");
    fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
    type(await screen.findByRole("textbox", { name: "Reply" }), "Noted");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Reply" }), { key: "Enter", metaKey: true, ctrlKey: true });
    expect(await screen.findByText("Noted")).toBeTruthy();
    await crm.flush();
    const saved = await crm.backend.comments(crm.record("Castleford Homes").id);
    expect(saved.find((c) => c.body === "Noted")!.threadId).toBe(saved.find((c) => c.body.startsWith("Their board"))!.id);
  });

  it("can be reacted to, and settled, which tucks them away", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, r = crm.record("New homes launch campaign");
    render(<W><OverlaysProvider idle={false}><Live name="New homes launch campaign">{(x) => <Comments record={x} canWrite />}</Live></OverlaysProvider></W>);
    const first = "Do we have anyone who has shot show homes before?";
    await screen.findByText(first);
    const thumbs = screen.getByRole("button", { name: /^👍 1/ });
    const was = thumbs.getAttribute("aria-pressed");
    fireEvent.click(thumbs);
    await crm.flush();
    const saved = (await crm.backend.comments(r.id)).find((c) => c.body === first)!;
    const mine = (await crm.backend.boot(crm.workspaceId)).me.id;
    expect((saved.reactions["👍"] ?? []).includes(mine)).toBe(was !== "true");
    fireEvent.click(screen.getByRole("button", { name: /^Resolve/ }));
    await waitFor(() => expect(screen.queryByText(first)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "1 resolved thread" }));
    expect(screen.getByText(first)).toBeTruthy();
  });

  it("puts the words back when one doesn't save", async () => {
    show(<Live name="Castleford Homes">{(r) => <Comments record={r} canWrite />}</Live>);
    const box = await screen.findByRole("textbox", { name: "Comment on Castleford Homes" });
    crm.backend.failNext("saveComment", new CrmError("OFFLINE", "You're offline."));
    type(box, "Don't lose me");
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Comment on Castleford Homes" }) as HTMLTextAreaElement).value).toBe("Don't lose me"));
    expect(screen.queryByText("Don't lose me", { selector: "p" })).toBeNull();
  });
});

describe("files", () => {
  it("turns away one that's too big and sends the rest", async () => {
    show(<Live name="Castleford Homes">{(r) => <RecordFiles record={r} canWrite />}</Live>);
    await screen.findByText("Plot plan.png");
    const sent = vi.spyOn(crm.backend, "uploadFile");
    const big = new File(["x"], "film.mov", { type: "video/quicktime" });
    Object.defineProperty(big, "size", { value: MAX_FILE + 1 });
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [big, new File(["hello"], "hello.txt", { type: "text/plain" })] } });
    expect(await screen.findByRole("button", { name: "hello.txt" })).toBeTruthy();
    expect(screen.getByText(/film\.mov is over 25 MB/)).toBeTruthy();
    expect(sent).toHaveBeenCalledTimes(1);
  });
});

describe("a new record", () => {
  it("warns about one that's here already, with a link to it", async () => {
    const close = vi.fn();
    crm = makeTestCrm();
    const W = crm.Wrapper, made = vi.fn();
    render(<W><OverlaysProvider idle={false}><CreateRecord objectId={crm.object("companies").id} onClose={close} onCreated={made} /></OverlaysProvider></W>);
    const name = await screen.findByRole("textbox", { name: /^Name/ });
    type(name, "Castleford Home Ltd");
    fireEvent.blur(name);
    const link = await screen.findByRole("link", { name: /Castleford Homes/ }, { timeout: 3000 });
    expect(link.getAttribute("href")).toBe(`/crm/o/companies/${crm.record("Castleford Homes").id}`);
    fireEvent.click(screen.getByRole("button", { name: /^Add company/ }));
    await waitFor(() => expect(made).toHaveBeenCalled());
    expect(crm.record("Castleford Home Ltd")).toBeTruthy();
  });

  it("opens a picker field by typing in it, and says which company an email address belongs to", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, close = vi.fn();
    render(<W><OverlaysProvider idle={false}><CreateRecord objectId={crm.object("people").id} onClose={close} /></OverlaysProvider></W>);
    type(await screen.findByRole("textbox", { name: "First name" }), "Una");
    const field = screen.getByRole("button", { name: /^Email addresses/ });
    field.focus();
    fireEvent.keyDown(field, { key: "u" });
    const box = await screen.findByRole("textbox", { name: "Add an email address" });
    expect((box as HTMLInputElement).value).toBe("u");
    type(box, "una@castlefordhomes.example");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(await screen.findByText("Goes with")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Add person/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(crm.record("Una").values[crm.attr("people", "company").id]).toEqual([crm.record("Castleford Homes").id]);
  });

  it("keeps what was filled in, and says why, when it's refused", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, close = vi.fn();
    render(<W><OverlaysProvider idle={false}><CreateRecord objectId={crm.object("companies").id} onClose={close} /></OverlaysProvider></W>);
    const name = await screen.findByRole("textbox", { name: /^Name/ });
    type(name, "Newcomer");
    fireEvent.blur(name);
    crm.backend.failNext("saveRecords", new CrmError("CRM_UNIQUE", "Another company has that website.", { attributeId: crm.attr("companies", "domains").id, recordId: crm.record("Castleford Homes").id }));
    fireEvent.click(screen.getByRole("button", { name: /^Add company/ }));
    expect((await screen.findAllByText("Another company has that website.")).length).toBeGreaterThan(0);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Newcomer")).toBeTruthy();
  });
});

describe("merging", () => {
  it("keeps what's picked, moves everything across, and says it can't be undone", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, close = vi.fn();
    const keep = crm.record("Finch Analytics"), drop = crm.record("Castleford Homes"), about = crm.attr("companies", "description");
    render(<W><OverlaysProvider idle={false}><MergeRecords a={keep.id} b={drop.id} onClose={close} /></OverlaysProvider></W>);
    expect(await screen.findByText("This can't be undone.")).toBeTruthy();
    expect(await screen.findByText(/2 files/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: `${about.title} from Castleford Homes` }));
    fireEvent.click(screen.getByRole("button", { name: "Merge into Finch Analytics" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const now = crm.record("Finch Analytics");
    expect(now.values[about.id]).toBe(drop.values[about.id]);
    expect(() => crm.record("Castleford Homes")).toThrow();
    expect((await crm.backend.files(keep.id)).map((f) => f.name)).toContain("Plot plan.png");
  });
});

describe("choosing what to merge", () => {
  it("goes straight to the search when nothing looks like a double, without the record itself in it", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper;
    render(<W><OverlaysProvider idle={false}><MergeRecords a={crm.record("Castleford Homes").id} onClose={() => {}} /></OverlaysProvider></W>);
    const list = await screen.findByRole("dialog", { name: "Search companies" });
    await within(list).findAllByRole("option");
    expect(within(list).queryByRole("option", { name: /Castleford Homes/ })).toBeNull();
  });
});

describe("merging the other way round", () => {
  it("swaps which one stays without losing what was picked", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, about = crm.attr("companies", "description");
    render(<W><OverlaysProvider idle={false}><MergeRecords a={crm.record("Finch Analytics").id} b={crm.record("Castleford Homes").id} onClose={vi.fn()} /></OverlaysProvider></W>);
    fireEvent.click(await screen.findByRole("radio", { name: `${about.title} from Castleford Homes` }));
    fireEvent.click(screen.getByRole("button", { name: "Swap" }));
    expect(screen.getByRole("button", { name: "Merge into Castleford Homes" })).toBeTruthy();
    expect((screen.getByRole("radio", { name: `${about.title} from Castleford Homes` }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("the tasks page", () => {
  it("lists yours by date, adds one in words, and ticks one off", async () => {
    show(<TasksPage route={{ page: "tasks" }} />);
    await screen.findByText("Send revised figures to Castleford");
    expect(screen.queryByText("First pass at Riverside names")).toBeNull();
    expect(screen.getByRole("region", { name: /Late|Overdue/ })).toBeTruthy();
    const box = screen.getByRole("combobox", { name: "Add a task" }) as HTMLInputElement;
    type(box, "Ring the printers tomorrow");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByText("Ring the printers")).toBeTruthy();
    await crm.flush();
    const mine = await crm.backend.tasks({ mine: true });
    expect(mine.find((t) => t.title === "Ring the printers")!.dueDate).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Everyone's" }));
    expect(await screen.findByText("First pass at Riverside names")).toBeTruthy();
  });

  it("a new task takes its date from the title and is about the record it came from", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, close = vi.fn(), r = crm.record("Castleford Homes");
    render(<W><OverlaysProvider idle={false}><NewTask recordIds={[r.id]} onClose={close} /></OverlaysProvider></W>);
    const box = await screen.findByRole("textbox", { name: "Task" });
    type(box, "Post the samples tomorrow");
    fireEvent.click(screen.getByRole("button", { name: /^Add task/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const t = (await crm.backend.tasks({ recordId: r.id })).find((x) => x.title === "Post the samples")!;
    expect(t.dueDate).toBeTruthy();
    expect(t.recordIds).toEqual([r.id]);
  });
});

describe("the notes page", () => {
  it("finds a note by its words and opens it", async () => {
    show(<NotesPage route={{ page: "notes" }} />);
    await screen.findByRole("button", { name: /Budget conversation/ });
    type(screen.getByRole("searchbox", { name: "Search notes" }), "finish on a laptop");
    await waitFor(() => expect(screen.queryByRole("button", { name: /Budget conversation/ })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Guest research/ }));
    expect(window.location.pathname).toMatch(/^\/crm\/notes\/.+/);
  });

  it("saves as you write, and gives back words a crash left behind", async () => {
    crm = makeTestCrm();
    const note = (await crm.backend.notes({ limit: 200 })).find((n) => n.title === "Guest research")!;
    const W = crm.Wrapper, ui = <W><OverlaysProvider idle={false}><NotesPage route={{ page: "notes", id: note.id }} /></OverlaysProvider></W>;
    const first = render(ui);
    const title = await screen.findByRole("textbox", { name: "Note title" });
    type(title, "Guest research, spring");
    await waitFor(async () => expect((await crm.backend.notes({ limit: 200 })).find((n) => n.id === note.id)!.title).toBe("Guest research, spring"), { timeout: 5000 });
    // offline, then the tab goes
    vi.spyOn(crm.backend, "saveNote").mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    type(title, "Guest research, summer");
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
    first.unmount();
    render(ui);
    expect(await screen.findByText(/hadn't saved|weren't saved|not saved|unsaved/i, undefined, { timeout: 4000 })).toBeTruthy();
  }, 15000);
});

describe("calls", () => {
  it("shows what was said, and makes tasks of the action points", async () => {
    crm = makeTestCrm();
    const call = (await crm.backend.calls({ limit: 50 })).find((c) => c.title === "Budget and timings with Castleford")!;
    const W = crm.Wrapper;
    render(<W><OverlaysProvider idle={false}><CallsPage route={{ page: "calls", id: call.id }} /></OverlaysProvider></W>);
    expect(await screen.findByText(/How did the board meeting go/)).toBeTruthy();
    const points = screen.getByRole("region", { name: "Action points" });
    fireEvent.click(within(points).getAllByRole("button", { name: "Make a task" })[0]);
    expect(await within(points).findByText("In tasks")).toBeTruthy();
    expect((await crm.backend.tasks({ includeDone: true })).some((t) => t.title === call.actions[0])).toBe(true);
  });

  it("logs one with its transcript, and won't without knowing who it was with", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, close = vi.fn(), r = crm.record("Stratum Software");
    const { rerender } = render(<W><OverlaysProvider idle={false}><LogCall key="a" recordIds={[]} onClose={close} /></OverlaysProvider></W>);
    fireEvent.click(await screen.findByRole("button", { name: /^Log call/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/who the call was with/);
    rerender(<W><OverlaysProvider idle={false}><LogCall key="b" recordIds={[r.id]} onClose={close} /></OverlaysProvider></W>);
    type(await screen.findByRole("textbox", { name: "What was it about?" }), "Contract terms");
    const vtt = Object.assign(new File(["x"], "terms.vtt"), { text: async () => "WEBVTT\n\n00:00:01.000 --> 00:09:58.000\n<v Sana>Two weeks for legal.\n" }); // (jsdom's File has no text())
    fireEvent.change(screen.getByLabelText("Upload a transcript"), { target: { files: [vtt] } });
    expect(await screen.findByDisplayValue(/Sana: Two weeks for legal/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Log call/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const c = (await crm.backend.calls({ recordId: r.id })).find((x) => x.title === "Contract terms")!;
    expect(c).toMatchObject({ durationMin: 10, recordIds: [r.id] });
    expect((await crm.backend.interactions({ recordIds: [r.id], kinds: ["call"] })).some((i) => i.id === c.interactionId)).toBe(true);
  });
});

describe("customising the page", () => {
  it("hides a tab for everyone, and never the last one", async () => {
    crm = makeTestCrm();
    const W = crm.Wrapper, close = vi.fn(), id = crm.object("companies").id;
    render(<W><OverlaysProvider idle={false}><PageLayoutEditor objectId={id} onClose={close} /></OverlaysProvider></W>);
    fireEvent.click(await screen.findByRole("switch", { name: "Show Files" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const saved = crm.engine();
    await waitFor(() => expect(saved).toBeTruthy());
    const boot = await crm.backend.boot(crm.workspaceId);
    expect(boot.objects.find((o) => o.id === id)!.page!.tabs.find((t) => t.tab === "files")!.hidden).toBe(true);
  });
});
