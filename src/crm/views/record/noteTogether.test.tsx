/* Two people in one note, and a note whose record goes while it's being written: nobody's words are ever lost (noteMerge has the
   merging itself). "Somebody else" saves straight to the backend, as another browser would. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CrmNote, Id } from "../../../../supabase/functions/_shared/crm/types";
import type { DocBlock } from "../../../data/types";
import { getSelectionOffsets, setSelectionOffsets } from "../../../components/docs/docDom";
import { docSig, hashText } from "../../../lib/presence";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrmRoute } from "../../router";
import { OverlaysProvider } from "../../shell/overlays";
import { NotePane, RecordNotes } from "./notes";
import { noteSent } from "./noteDrafts";
import { NotesPage } from "./NotesPage";
import RecordPage from "./RecordPage";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm;
const put = (ui: ReactNode) => { const W = crm.Wrapper; return render(<W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>); };
const p = (id: string, text: string): DocBlock => ({ id, type: "p", spans: text ? [{ text }] : [] });
const textOf = (l: DocBlock[]) => l.map((b) => (b.spans ?? []).map((s) => s.text).join("")).join("\n");
const lines = () => screen.getAllByRole("textbox").filter((x) => x.classList.contains("kdoc-text")) as HTMLElement[];
const says = () => lines().map((l) => l.textContent);
/** what a browser does: the words go in the line, the caret after them, then it says so */
const write = (el: HTMLElement, text: string, at = text.length) => {
  act(() => el.focus());
  el.textContent = text; setSelectionOffsets(el, at);
  fireEvent.input(el, { data: text.slice(-1), inputType: "insertText" });
};
const leave = (el: HTMLElement) => act(async () => { fireEvent.blur(el); });
const kept = async (id: Id) => (await crm.backend.notes({ limit: 500 })).find((n) => n.id === id)!;
const body = async (id: Id) => ((await kept(id)).body as DocBlock[]);
/** another browser's save, on the copy that's kept now */
const other = async (id: Id, change: (n: CrmNote) => { title?: string; body?: DocBlock[] }) => {
  const n = await kept(id), c = change(n), b = c.body ?? (n.body as DocBlock[]);
  return act(async () => { await crm.backend.saveNote({ id, title: c.title ?? n.title, body: b, text: textOf(b), basedOn: n.updatedAt }); });
};
const line = (n: CrmNote, id: string, text: string) => (n.body as DocBlock[]).map((b) => (b.id === id ? p(id, text) : b));
const note = async (...body: DocBlock[]) => {
  crm = makeTestCrm();
  const r = crm.record("Castleford Homes"), n = await crm.backend.saveNote({ title: "Site visit", recordId: r.id, body, text: textOf(body) });
  return { r, n };
};

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

describe("two people in one note", () => {
  const open = async (...b: DocBlock[]) => {
    const { r, n } = await note(...b);
    put(<RecordNotes record={r} canWrite openId={n.id} />);
    await screen.findByRole("textbox", { name: "Note title" });
    return n;
  };

  it("keeps what both of them wrote in different lines, and shows a teammate's as soon as it's saved", async () => {
    const n = await open(p("a", "Wants a quote."), p("b", "Next steps"));
    write(lines()[0], "Wants a quote. Budget is 40k.");
    await other(n.id, (x) => ({ body: line(x, "b", "Next steps: call Tom") }));
    await waitFor(() => expect(says()).toEqual(["Wants a quote. Budget is 40k.", "Next steps: call Tom"]));
    // the caret is where it was, in the line being written
    expect(document.activeElement).toBe(lines()[0]);
    expect(getSelectionOffsets(lines()[0])).toMatchObject({ start: 29, end: 29 });
    await leave(lines()[0]);
    await waitFor(async () => expect(textOf(await body(n.id))).toBe("Wants a quote. Budget is 40k.\nNext steps: call Tom"));
    expect(await screen.findByText("Saved")).toBeTruthy();
    // nothing to tell them apart: nobody was in the same line
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("keeps both people's words in one line, says so, and undo only takes back mine", async () => {
    const n = await open(p("a", "Wants a quote."));
    write(lines()[0], "Wants a quote. Budget is 40k.");
    await other(n.id, (x) => ({ body: line(x, "a", "Wants a quote. Decision by Friday, ask for Tom.") }));
    await waitFor(() => expect(says()).toEqual(["Wants a quote. Decision by Friday, ask for Tom.", "Budget is 40k."]));
    expect(screen.getByRole("note").textContent).toContain("Someone else was writing in the same line. Theirs is above, yours is here.");
    // the caret went along with the words
    expect(document.activeElement).toBe(lines()[1]);
    expect(getSelectionOffsets(lines()[1])).toMatchObject({ start: 14, end: 14 });
    await leave(lines()[1]);
    await waitFor(async () => expect(textOf(await body(n.id))).toBe("Wants a quote. Decision by Friday, ask for Tom.\nBudget is 40k."));
    expect((await kept(n.id)).text).toBe("Wants a quote. Decision by Friday, ask for Tom.\nBudget is 40k.");
    fireEvent.click(within(screen.getByRole("note")).getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.keyDown(lines()[1], { key: "z", ctrlKey: true, metaKey: true });
    expect(says()).toEqual(["Wants a quote. Decision by Friday, ask for Tom."]);
  });

  it("says it was you when it was, in another tab, and somebody else as soon as one save in between was theirs", async () => {
    const n = await open(p("a", "Wants a quote."), p("b", "Next steps"));
    const me = (await crm.backend.boot(crm.workspaceId)).me.id;
    /** as another tab of this browser does it */
    const tab = async (change: (x: CrmNote) => DocBlock[]) => { const now = await kept(n.id), b = change(now); noteSent(me, { base: now.updatedAt, sig: hashText(docSig(now.title, b)) }); await other(n.id, () => ({ body: b })); };
    write(lines()[0], "Wants a quote. Budget is 40k.");
    await tab((x) => line(x, "a", "Wants a quote. Decision by Friday, ask for Tom."));
    await waitFor(() => expect(screen.getByRole("note").textContent).toContain("You were writing in the same line in another tab. Those words are above, these are here."));
    expect(document.body.textContent).not.toMatch(/Someone else/);
    fireEvent.click(within(screen.getByRole("note")).getByRole("button", { name: "OK" }));
    write(lines()[2], "Next steps: ring on Monday");
    await other(n.id, (x) => ({ body: line(x, "b", "Next steps: send the plans over") }));
    await waitFor(() => expect(screen.getByRole("note").textContent).toContain("Someone else was writing in the same line."));
  });
  it("asks again with both when a teammate's save got there first, however often", async () => {
    const n = await open(p("a", "One"), p("b", "Two"), p("c", "Three"));
    const save = crm.backend.saveNote.bind(crm.backend);
    // each time ours is on its way, another of theirs gets in before it: three times running
    let left = 3;
    vi.spyOn(crm.backend, "saveNote").mockImplementation(async (x) => {
      if (left && x.basedOn) { left--; const now = await kept(n.id), b = line(now, left % 2 ? "b" : "c", `Theirs ${left}`); await save({ id: n.id, title: now.title, body: b, text: textOf(b), basedOn: now.updatedAt }); }
      return save(x);
    });
    write(lines()[0], "One, mine");
    await leave(lines()[0]);
    await waitFor(async () => expect(textOf(await body(n.id))).toBe("One, mine\nTheirs 1\nTheirs 0"));
    await waitFor(() => expect(says()).toEqual(["One, mine", "Theirs 1", "Theirs 0"]));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("puts words together that were typed offline with what was saved meanwhile", async () => {
    const n = await open(p("a", "Wants a quote."), p("b", ""));
    const down = vi.spyOn(crm.backend, "saveNote").mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    write(lines()[1], "Budget is 40k.");
    await leave(lines()[1]);
    expect(await screen.findByText(/^Offline\. Kept on this device/)).toBeTruthy();
    down.mockRestore();
    await other(n.id, (x) => ({ title: "Site visit, Leeds", body: line(x, "a", "Wants a quote by Friday.") }));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await waitFor(async () => expect(textOf(await body(n.id))).toBe("Wants a quote by Friday.\nBudget is 40k."), { timeout: 4000 });
    expect((await kept(n.id)).title).toBe("Site visit, Leeds");
    await waitFor(() => expect((screen.getByRole("textbox", { name: "Note title" }) as HTMLTextAreaElement).value).toBe("Site visit, Leeds"));
  }, 10000);

  it("puts words a crash left behind on top of the newer copy, and can take them out again", async () => {
    const { r, n } = await note(p("a", "Wants a quote."), p("b", "Next steps"));
    const ui = <NotePane note={n} recordId={r.id} />, first = put(ui);
    await screen.findByRole("textbox", { name: "Note title" });
    const down = vi.spyOn(crm.backend, "saveNote").mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    write(lines()[0], "Wants a quote. Budget is 40k.");
    await act(async () => { await new Promise((x) => setTimeout(x, 400)); });
    first.unmount();
    await act(async () => { await new Promise((x) => setTimeout(x, 50)); });
    down.mockRestore();
    await other(n.id, (x) => ({ body: line(x, "b", "Next steps: call Tom") }));
    put(<NotePane note={await kept(n.id)} recordId={r.id} />);
    expect(await screen.findByText(/^We put back words you typed/)).toBeTruthy();
    expect(says()).toEqual(["Wants a quote. Budget is 40k.", "Next steps: call Tom"]);
    fireEvent.click(screen.getByRole("button", { name: "Discard them" }));
    expect(says()).toEqual(["Wants a quote.", "Next steps: call Tom"]);
    await leave(lines()[0]);
    await waitFor(async () => expect(textOf(await body(n.id))).toBe("Wants a quote.\nNext steps: call Tom"));
  });
});

describe("a new note begun straight after another", () => {
  const begin = async (slow: number) => {
    crm = makeTestCrm();
    const had = new Set((await crm.backend.notes({ limit: 500 })).map((n) => n.id)), save = crm.backend.saveNote.bind(crm.backend);
    const put1 = vi.spyOn(crm.backend, "saveNote").mockImplementation(async (x) => { await new Promise((r) => setTimeout(r, slow)); return save(x); });
    put(<NotesPage route={{ page: "notes" }} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "New note" }))[0]);
    fireEvent.change(await screen.findByRole("textbox", { name: "Note title" }), { target: { value: "Call with Tom" } });
    write(lines()[0], "Budget is 40k.");
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); }); // (kept on this device by now, not saved yet)
    return { put1, made: async () => (await crm.backend.notes({ limit: 500 })).filter((n) => !had.has(n.id)).map((n) => [n.title, n.text]) };
  };
  it("starts empty, and the words of the first are in one note only", async () => {
    const { made } = await begin(400);
    fireEvent.click(screen.getAllByRole("button", { name: "New note" })[0]);
    // at once, so nothing typed meanwhile goes astray
    expect((screen.getByRole("textbox", { name: "Note title" }) as HTMLTextAreaElement).value).toBe("");
    expect(says()).toEqual([""]);
    write(lines()[0], "Ring Ann.");
    await waitFor(async () => expect(await made()).toEqual([["Call with Tom", "Budget is 40k."]]));
    await leave(lines()[0]);
    await waitFor(async () => expect((await made()).sort()).toEqual([["", "Ring Ann."], ["Call with Tom", "Budget is 40k."]]), { timeout: 3000 });
    expect(says()).toEqual(["Ring Ann."]);
    await waitFor(() => expect(Object.keys(localStorage).filter((k) => k.startsWith("kanbo-crm-note:"))).toEqual([]));
  }, 10000);
  it("doesn't bring anyone back who has gone to another page by the time it's saved", async () => {
    const { made } = await begin(200);
    cleanup();
    window.history.replaceState({}, "", "/crm/tasks");
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(await made()).toEqual([["Call with Tom", "Budget is 40k."]]);
    expect(window.location.pathname).toBe("/crm/tasks");
  });
  it("is given the words back when they couldn't be saved", async () => {
    const { put1 } = await begin(0);
    put1.mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    await leave(lines()[0]);
    expect(await screen.findByText(/^Offline\. Kept on this device/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "New note" })[0]);
    expect(await screen.findByText(/^We put back words you typed/)).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Note title" }) as HTMLTextAreaElement).value).toBe("Call with Tom");
    expect(says()).toEqual(["Budget is 40k."]);
  });
});

describe("a note whose place goes while it's being written", () => {
  it("is offered as a new note when somebody deletes it, with every word", async () => {
    const { r, n } = await note(p("a", "Wants a quote."));
    put(<RecordNotes record={r} canWrite openId={n.id} />);
    await screen.findByRole("textbox", { name: "Note title" });
    write(lines()[0], "Wants a quote. Budget is 40k.");
    await act(async () => { await crm.backend.deleteNote(n.id); });
    await leave(lines()[0]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Not saved. This note has been deleted, or you can't open it any more. Your words are kept on this device.");
    expect(says()).toEqual(["Wants a quote. Budget is 40k."]);
    fireEvent.click(within(alert).getByRole("button", { name: "Save it as a new note" }));
    await waitFor(async () => expect((await crm.backend.notes({ recordId: r.id })).map((x) => [x.title, x.text])).toContainEqual(["Site visit", "Wants a quote. Budget is 40k."]));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect((await crm.backend.notes({ recordId: r.id })).some((x) => x.id === n.id)).toBe(false);
  });

  it("stays open on the notes page, words and all, when somebody deletes it", async () => {
    const { n } = await note(p("a", "Wants a quote."));
    put(<NotesPage route={{ page: "notes", id: n.id }} />);
    await screen.findByRole("textbox", { name: "Note title" });
    write(lines()[0], "Wants a quote. Budget is 40k.");
    await act(async () => { await crm.backend.deleteNote(n.id); });
    await act(async () => { await new Promise((x) => setTimeout(x, 300)); });
    expect(says()).toEqual(["Wants a quote. Budget is 40k."]);
  });

  it("is saved without a record that was deleted, once that's been said", async () => {
    crm = makeTestCrm();
    const name = crm.attr("companies", "name").id, home = crm.record("Castleford Homes");
    const [gone] = (await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [name]: "Northwind" } }])).saved;
    put(<NotePane note={null} recordId={gone.id} linkedIds={[home.id]} />);
    await screen.findByRole("textbox", { name: "Note title" });
    write(lines()[0], "Budget is 40k.");
    await act(async () => { await crm.backend.deleteRecords([gone.id]); });
    await leave(lines()[0]);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("A record this note is about has been deleted, or you can't open it any more.");
    fireEvent.click(within(alert).getByRole("button", { name: "Save it anyway" }));
    await waitFor(async () => expect((await crm.backend.notes({ recordId: home.id })).filter((x) => x.text === "Budget is 40k.").map((x) => x.recordId)).toEqual([home.id]));
    expect(says()).toEqual(["Budget is 40k."]);
  });

  it("is saved on the kept record when its own was merged away before the page heard", async () => {
    crm = makeTestCrm();
    const name = crm.attr("companies", "name").id;
    const [into, gone] = (await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [name]: "Acme Ltd" } }, { values: { [name]: "Northwind" } }])).saved;
    await crm.backend.mergeRecords(into.id, gone.id, {});
    put(<NotePane note={null} recordId={gone.id} />);
    await screen.findByRole("textbox", { name: "Note title" });
    write(lines()[0], "Budget is 40k.");
    await leave(lines()[0]);
    await waitFor(async () => expect((await crm.backend.notes({ recordId: into.id })).map((x) => x.text)).toEqual(["Budget is 40k."]));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("what somebody was writing on a record when it goes", () => {
  function Routed() { const r = useCrmRoute(); return r.page === "record" ? <RecordPage key={r.id} route={r} /> : null; }
  const company = async (...names: string[]) => {
    crm = makeTestCrm();
    const name = crm.attr("companies", "name").id;
    return (await crm.backend.saveRecords(crm.object("companies").id, names.map((n) => ({ values: { [name]: n } })))).saved;
  };
  const at = (id: Id, tab: string) => { window.history.replaceState({}, "", `/crm/o/companies/${id}/${tab}`); put(<Routed />); };
  const box = (name: RegExp | string) => screen.findByRole("textbox", { name });

  it("still shows a half-written comment, to copy, when the record is deleted", async () => {
    const [r] = await company("Northwind");
    at(r.id, "comments");
    fireEvent.change(await box("Comment on Northwind"), { target: { value: "Half a comment about the menu" } });
    await act(async () => { await crm.backend.deleteRecords([r.id]); });
    await screen.findByText("This record isn't here");
    const left = screen.getByRole("region", { name: "What you were writing" });
    expect(left.textContent).toContain("Your comment wasn't sent");
    expect(within(left).getByText("Half a comment about the menu")).toBeTruthy();
    const copied = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText: copied } }));
    fireEvent.click(within(left).getByRole("button", { name: "Copy the words" }));
    await waitFor(() => expect(copied).toHaveBeenCalledWith("Half a comment about the menu"));
    vi.unstubAllGlobals();
  });

  it("keeps a note too, to carry on with", async () => {
    const [r] = await company("Northwind");
    at(r.id, "notes");
    fireEvent.click((await screen.findAllByRole("button", { name: "New note" }))[0]);
    fireEvent.change(await box("Note title"), { target: { value: "Call with Northwind" } });
    write(lines()[0], "Budget is 40k.");
    await act(async () => { await crm.backend.deleteRecords([r.id]); });
    await screen.findByText("This record isn't here");
    const left = await screen.findByRole("region", { name: "What you were writing" });
    await waitFor(() => expect(left.textContent).toContain("Call with Northwind\nBudget is 40k."));
    await act(async () => { await new Promise((x) => setTimeout(x, 100)); });
    fireEvent.click(within(left).getByRole("button", { name: "Carry on with it" }));
    expect(((await box("Note title")) as HTMLTextAreaElement).value).toBe("Call with Northwind");
    expect(says()).toEqual(["Budget is 40k."]);
    await waitFor(async () => expect((await crm.backend.notes({ limit: 500 })).filter((x) => x.title === "Call with Northwind").map((x) => [x.recordId, x.text])).toEqual([[null, "Budget is 40k."]]), { timeout: 5000 });
  }, 10000);

  it("says nothing about words when there were none", async () => {
    const [r] = await company("Northwind");
    at(r.id, "comments");
    await box("Comment on Northwind");
    await act(async () => { await crm.backend.deleteRecords([r.id]); });
    await screen.findByText("This record isn't here");
    expect(screen.queryByRole("region", { name: "What you were writing" })).toBeNull();
  });

  it("takes a half-written comment along when the record is merged into another", async () => {
    const [kept, gone] = await company("Acme Ltd", "Northwind");
    at(gone.id, "comments");
    fireEvent.change(await box("Comment on Northwind"), { target: { value: "Half a comment" } });
    await act(async () => { await crm.backend.mergeRecords(kept.id, gone.id, {}); });
    const now = await box("Comment on Acme Ltd") as HTMLTextAreaElement;
    expect(now.value).toBe("Half a comment");
    // and after a reload, at the kept record's own address
    document.body.innerHTML = "";
    at(kept.id, "comments");
    expect(((await box("Comment on Acme Ltd")) as HTMLTextAreaElement).value).toBe("Half a comment");
  });
});
