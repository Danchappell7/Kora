/* A draft: it saves by itself, loses nothing, never writes over a colleague, and says what's still to do. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as checks from "../../../../supabase/functions/_shared/campaigns/checks";
import type { Content } from "../../../../supabase/functions/_shared/campaigns/types";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { user } from "../email/testUser";
import { everybody, openPage, wait, type TestPage } from "./testPage";

// (the designer has its own tests: here it's a button that changes the email, with the checklist beside it)
vi.mock("./Designer", () => ({
  Designer: ({ content, onChange, aside, undo, undoLabel, focusBlock }: { content: Content; onChange(c: Content, what: string, tag?: string): void; aside?: React.ReactNode; undo(): void; undoLabel: string | null; focusBlock?: string | null }) => (
    <div data-testid="designer" data-focus={focusBlock ?? ""}>
      <button onClick={() => onChange({ ...content, design: { ...content.design, blocks: (content.design?.blocks ?? []).slice(1) } as Content["design"] }, "deleting a block")}>Delete a block</button>
      <button onClick={undo}>Designer’s undo {undoLabel}</button>{aside}
    </div>
  ),
}));
vi.mock("./Preview", async (real) => ({ ...(await real<object>()), EmailThumb: () => null, EmailPreview: () => <i data-testid="preview" />, PreviewSheet: ({ onClose }: { onClose(): void }) => <div role="dialog" aria-label="Preview"><button onClick={onClose}>Close the preview</button></div> }));

let N = 0;      // who gets it, as the sample has it
beforeAll(async () => { await loadAllChunks(); N = await everybody(); }, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });
const at = () => window.location.pathname;
const row = (id: string) => document.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
const said = () => document.querySelector(".kcm-saved")!.textContent!.trim();
const ready = async () => { await screen.findByTestId("designer"); };
const openRow = async (id: string) => { if (row(id).getAttribute("aria-expanded") !== "true") await user.click(row(id)); };
const subject = async (words: string) => { await openRow("subject"); fireEvent.change(screen.getByRole("textbox", { name: "Subject" }), { target: { value: words } }); };
const saved = (words = "Saved") => waitFor(() => expect(said()).toContain(words), { timeout: 3000 });
/** a colleague saves it elsewhere: nothing tells this page */
const colleague = async (p: TestPage, id: number, change: Parameters<TestPage["t"]["backend"]["mktSaveCampaign"]>[1]) => { const { updatedAt } = p.one(id).c; await p.t.backend.mktSaveCampaign(id, change, updatedAt); };

describe("saving", () => {
  it("by itself, a moment after the last key: once, and only what changed", async () => {
    const p = openPage("/campaigns/8"), save = vi.spyOn(p.t.backend, "mktSaveCampaign"); await ready();
    const was = p.one(8).c.updatedAt;
    await subject("The new"); await subject("The new timetable");
    expect(said()).toBe("Saving…"); expect(save).not.toHaveBeenCalled();
    await saved();
    expect(save.mock.calls).toEqual([[8, { subject: "The new timetable" }, was]]);
    expect(p.one(8).c.subject).toBe("The new timetable");
    // and the one after is made over the version that gave
    const then = p.one(8).c.updatedAt;
    await subject("Another"); await saved();
    expect(save.mock.calls[1]).toEqual([8, { subject: "Another" }, then]);
  });
  it("its name: on Enter or on leaving the box; never empty; Escape puts it back", async () => {
    const p = openPage("/campaigns/8"); await ready();
    const name = screen.getByRole("textbox", { name: "Campaign name" });
    act(() => name.focus()); fireEvent.change(name, { target: { value: "Spring timetable" } }); fireEvent.keyDown(name, { key: "Enter" });
    await saved(); expect(p.one(8).c.name).toBe("Spring timetable");
    act(() => name.focus()); fireEvent.change(name, { target: { value: "  " } }); act(() => name.blur());
    expect(name).toHaveValue("Spring timetable");
    act(() => name.focus()); fireEvent.change(name, { target: { value: "Oops" } }); fireEvent.keyDown(name, { key: "Escape" });
    expect(name).toHaveValue("Spring timetable"); await wait(20); expect(p.one(8).c.name).toBe("Spring timetable");
  });
  it("what's written while a save is on its way goes in the next one, over the new version", async () => {
    const p = openPage("/campaigns/8"), save = vi.spyOn(p.t.backend, "mktSaveCampaign"); await ready();
    const held = p.t.backend.hold("mktSaveCampaign");
    await subject("First"); await act(async () => { await held.reached; });
    await subject("Second"); await act(async () => { held.release(); }); await saved();
    await waitFor(() => expect(p.one(8).c.subject).toBe("Second"), { timeout: 3000 });
    expect(save.mock.calls.map((c) => c[1])).toEqual([{ subject: "First" }, { subject: "Second" }]);
    expect(screen.queryByText(/Somebody else/)).toBeNull();
  });
  it("one that fails says why, keeps everything, and goes again when it can", async () => {
    const p = openPage("/campaigns/8"); await ready();
    p.t.backend.failNext("mktSaveCampaign", new CrmError("OFFLINE", "You’re offline."));
    await subject("Kept"); await saved("Not saved");
    expect(screen.getByText(/You’re offline\. Your changes are safe on this page\./)).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem(`kanbo.crm.campaign-draft.${p.me}.8`)!)).toEqual({ subject: "Kept" });
    expect(p.one(8).c.subject).not.toBe("Kept");
    act(() => { window.dispatchEvent(new Event("online")); });
    await saved(); expect(p.one(8).c.subject).toBe("Kept");
    expect(sessionStorage).toHaveLength(0);
    expect(screen.queryByText(/Your changes are safe/)).toBeNull();
  });
  it("the browser is asked to wait only while something isn't saved", async () => {
    openPage("/campaigns/8"); await ready();
    const leave = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(leave()).toBe(false);
    await subject("Not yet"); let asked = false; act(() => { asked = leave(); }); expect(asked).toBe(true);
    await saved(); expect(leave()).toBe(false);
  });
  it("leaving the page saves what's there", async () => {
    const p = openPage("/campaigns/8"); await ready();
    await subject("On my way out"); cleanup();
    await waitFor(() => expect(p.one(8).c.subject).toBe("On my way out"), { timeout: 400 });      // (at once, not when the moment's up)
  });
  it("one that gets no answer at all isn't waited for: it goes again, and if the first turns up later it changes nothing", async () => {
    const p = openPage("/campaigns/8"), real = p.t.backend.mktSaveCampaign.bind(p.t.backend), asked: Parameters<typeof real>[] = []; await ready(); const timers = vi.spyOn(window, "setTimeout"), of = (time: number) => timers.mock.calls.filter(([, ms]) => ms === time).slice(-1)[0]?.[0] as (() => void) | undefined;
    vi.spyOn(p.t.backend, "mktSaveCampaign").mockImplementation((...a) => { asked.push(a); return asked.length === 1 ? new Promise(() => { /* never */ }) : real(...a); }); await subject("Held up"); await waitFor(() => expect(asked).toHaveLength(1), { timeout: 3000 });
    await act(async () => { of(60_000)!(); }); await waitFor(() => expect(of(15_000)).toBeDefined()); await act(async () => { of(15_000)!(); }); await saved(); expect(p.one(8).c.subject).toBe("Held up");
    await subject("Written since"); await saved(); await expect(real(...asked[0]!)).rejects.toMatchObject({ code: "CRM_CONFLICT" }); expect(p.one(8).c.subject).toBe("Written since");
  });
  it("one that failed goes again by itself", async () => {
    const p = openPage("/campaigns/8"), timers = vi.spyOn(window, "setTimeout"); await ready();
    p.t.backend.failNext("mktSaveCampaign", new CrmError("OFFLINE", "You’re offline.")); await subject("In the end"); await saved("Not saved"); expect(p.one(8).c.subject).not.toBe("In the end");
    const again = timers.mock.calls.filter(([, ms]) => ms === 15_000); expect(again).toHaveLength(1);
    await act(async () => { (again[0]![0] as () => void)(); }); await saved("Saved"); expect(p.one(8).c.subject).toBe("In the end"); expect(screen.queryByText(/safe on this page/)).toBeNull();
  });
  it("⌘S saves at once, and the browser doesn't offer its own", async () => {
    const p = openPage("/campaigns/8"); await ready();
    await subject("Now"); const box = screen.getByRole("textbox", { name: "Subject" });
    let went = true; await act(async () => { went = fireEvent.keyDown(box, { key: "s", metaKey: true }); });
    expect(went).toBe(false); await waitFor(() => expect(p.one(8).c.subject).toBe("Now"), { timeout: 400 });
  });
});

describe("last time's changes that didn't save", () => {
  const key = (who: string) => `kanbo.crm.campaign-draft.${who}.8`;
  it("are offered to whoever made them, and come back as one step", async () => {
    const p = openPage("/campaigns/8", {}, (_, t) => sessionStorage.setItem(key(t.backend.space.me.id), JSON.stringify({ subject: "From last time" }))); await ready();
    expect(screen.getByText("Some changes from last time didn’t save. Bring them back?")).toBeInTheDocument();
    expect(p.one(8).c.subject).not.toBe("From last time");
    await user.click(screen.getByRole("button", { name: "Bring them back" }));
    await waitFor(() => expect(p.one(8).c.subject).toBe("From last time"), { timeout: 3000 });
    expect(screen.queryByText(/Bring them back\?/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Undo getting your changes back" }));
    await waitFor(() => expect(p.one(8).c.subject).not.toBe("From last time"), { timeout: 3000 });
  });
  it("can be left, and are never shown to somebody else or when they're there already", async () => {
    let p = openPage("/campaigns/8", {}, (_, t) => sessionStorage.setItem(key(t.backend.space.me.id), JSON.stringify({ subject: "From last time" }))); await ready();
    await user.click(screen.getByRole("button", { name: "Leave them" }));
    expect(screen.queryByText(/Bring them back\?/)).toBeNull(); expect(sessionStorage).toHaveLength(0);
    cleanup(); sessionStorage.setItem(key("somebody-else"), JSON.stringify({ subject: "Theirs" }));
    p = openPage("/campaigns/8"); await ready(); expect(screen.queryByText(/Bring them back\?/)).toBeNull();
    cleanup(); sessionStorage.setItem(key(p.me), JSON.stringify({ subject: p.one(8).c.subject }));
    openPage("/campaigns/8"); await ready(); expect(screen.queryByText(/Bring them back\?/)).toBeNull();
  });
  it("stay until they're answered, whatever else is written meanwhile", async () => {
    const p = openPage("/campaigns/8", {}, (_, t) => sessionStorage.setItem(key(t.backend.space.me.id), JSON.stringify({ preview: "From last time" }))); await ready();
    await subject("Something new"); await saved(); expect(p.one(8).c.subject).toBe("Something new");
    expect(JSON.parse(sessionStorage.getItem(key(p.me))!)).toMatchObject({ preview: "From last time" });
    await user.click(screen.getByRole("button", { name: "Bring them back" }));
    await waitFor(() => expect(p.one(8).c).toMatchObject({ subject: "Something new", preview: "From last time" }), { timeout: 3000 });
  });
});

describe("two people in one campaign", () => {
  it("who changed different things keep both, and it's said", async () => {
    const p = openPage("/campaigns/8"); await ready();
    await colleague(p, 8, { preview: "Maya’s preview" });
    await subject("My subject"); await saved();
    expect(p.one(8).c).toMatchObject({ subject: "My subject", preview: "Maya’s preview" });
    expect(screen.getByText("Somebody else changed the preview text. You’re seeing the latest.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Preview text" })).toHaveValue("Maya’s preview");
  });
  it("who changed the same thing are asked, and nothing is saved over it until then", async () => {
    const p = openPage("/campaigns/8"); await ready();
    await colleague(p, 8, { subject: "Maya’s subject", preview: "Maya’s preview" });
    await subject("My subject");
    expect(await screen.findByText(/Somebody else changed the subject while you were changing it too/, {}, { timeout: 3000 })).toBeInTheDocument();
    await subject("My better subject"); await wait(900);
    expect(p.one(8).c.subject).toBe("Maya’s subject");
    // "mine" is only what we both changed: her preview text is still hers
    await user.click(screen.getByRole("button", { name: "Keep mine" })); await saved();
    expect(p.one(8).c).toMatchObject({ subject: "My better subject", preview: "Maya’s preview" });
    expect(screen.queryByRole("button", { name: "Use theirs" })).toBeNull();
  });
  it("taking theirs can be undone", async () => {
    const p = openPage("/campaigns/8"); await ready();
    await colleague(p, 8, { subject: "Maya’s subject" });
    await subject("My subject");
    await user.click(await screen.findByRole("button", { name: "Use theirs" }, { timeout: 3000 })); await saved();
    expect(screen.getByRole("textbox", { name: "Subject" })).toHaveValue("Maya’s subject"); expect(p.one(8).c.subject).toBe("Maya’s subject");
    await user.click(screen.getByRole("button", { name: "Undo taking their changes" }));
    await waitFor(() => expect(p.one(8).c.subject).toBe("My subject"), { timeout: 3000 });
  });
  it("two emails can't be mixed: a block of mine and a block of theirs is a choice", async () => {
    const p = openPage("/campaigns/8"), mine = p.one(8).c.design!; await ready();
    await colleague(p, 8, { design: { ...mine, blocks: mine.blocks.slice(0, 3) } });
    await user.click(screen.getByRole("button", { name: "Delete a block" }));
    expect(await screen.findByText(/Somebody else changed the email while you were changing it too/, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(p.one(8).c.design!.blocks).toHaveLength(3);
  });
  it("a colleague's change is seen when they come back to the window, without a word from them", async () => {
    const p = openPage("/campaigns/8", {}, (_, t) => Object.defineProperty(t.backend, "kind", { value: "supabase" })); await ready(); await openRow("subject");
    await colleague(p, 8, { subject: "Maya’s subject" });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Subject" })).toHaveValue("Maya’s subject"));
  });
  it("an answer that got lost isn't taken for somebody else's change", async () => {
    const p = openPage("/campaigns/8"); await ready();
    const real = p.t.backend.mktSaveCampaign.bind(p.t.backend); let once = true;
    vi.spyOn(p.t.backend, "mktSaveCampaign").mockImplementation(async (...a) => { const got = await real(...a); if (once) { once = false; throw new CrmError("OFFLINE", "You’re offline."); } return got; });
    await subject("Got there"); await saved("Not saved"); expect(p.one(8).c.subject).toBe("Got there");
    await subject("Got there too"); await saved();
    expect(p.one(8).c.subject).toBe("Got there too"); expect(screen.queryByText(/Somebody else/)).toBeNull();
  });
  it("somebody deleted it: what's here can be made again", async () => {
    const p = openPage("/campaigns/8"); await ready();
    p.st.campaigns.delete(8); await subject("Still mine");
    expect(await screen.findByText(/Somebody deleted this while it was open/, {}, { timeout: 3000 })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Send…" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Make it again" }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    expect(p.one(9).c).toMatchObject({ subject: "Still mine", name: "New timetable", status: "draft" });
  });
  it("somebody has sent it: the page says who, and that these changes aren't in it", async () => {
    const p = openPage("/campaigns/8"); await ready();
    const maya = p.t.backend.space.members.find((m) => m.name === "Maya Lin")!;
    Object.assign(p.one(8).c, { status: "scheduled", sendAt: new Date(Date.now() + 86_400_000).toISOString(), stopAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), expected: 330, scheduledBy: maya.id, updatedAt: new Date().toISOString() });
    await subject("Too late");
    expect(await screen.findByText("Maya Lin sent or scheduled this while it was open here, so it can’t be changed now. Your last changes aren’t in it.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^It goes out tomorrow at/ })).toBeInTheDocument();
    expect(p.one(8).c.subject).not.toBe("Too late");
  });
});

describe("undo", () => {
  it("is one list over the whole campaign: its words, its people, the email", async () => {
    const p = openPage("/campaigns/8"), was = structuredClone(p.one(8).c); await ready();
    expect(screen.getByRole("button", { name: "Nothing to undo" })).toBeDisabled();
    await subject("One"); await user.click(screen.getByRole("button", { name: "Delete a block" }));
    await user.click(screen.getByRole("button", { name: "Undo deleting a block" }));
    await user.click(screen.getByRole("button", { name: "Undo changing the subject" }));
    expect(screen.getByRole("button", { name: "Nothing to undo" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Redo changing the subject" }));
    await saved(); expect(p.one(8).c).toMatchObject({ subject: "One", design: was.design });
  });
  it("⌘Z is this page's, and doesn't reach the CRM's own undo; in a box it's the box's", async () => {
    openPage("/campaigns/8"); await ready();
    const crms = vi.fn(); window.addEventListener("keydown", crms);
    await user.click(screen.getByRole("button", { name: "Delete a block" }));
    act(() => (document.activeElement as HTMLElement).blur());
    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    expect(screen.getByRole("button", { name: "Redo deleting a block" })).toBeEnabled(); expect(crms).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "z", metaKey: true, shiftKey: true });
    expect(screen.getByRole("button", { name: "Undo deleting a block" })).toBeEnabled();
    await openRow("subject"); fireEvent.keyDown(screen.getByRole("textbox", { name: "Subject" }), { key: "z", metaKey: true });
    expect(screen.getByRole("button", { name: "Undo deleting a block" })).toBeEnabled();
    window.removeEventListener("keydown", crms);
  });
});

describe("the checklist", () => {
  const state = (id: string) => row(id).closest("section")!.dataset.state;
  it("an empty draft says what's still to do, one line for each", async () => {
    openPage("/campaigns/7"); await ready();
    await waitFor(() => expect(["from", "to", "subject", "design", "when"].map(state)).toEqual(["todo", "todo", "todo", "todo", "done"]));
    expect(row("to")).toHaveTextContent("Choose who gets it"); expect(row("to")).toHaveAccessibleName(/still to do/);
    expect(row("when")).toHaveTextContent("As soon as you press Send");
  });
  it("one that can't be looked through isn't called ready", async () => {
    vi.spyOn(checks, "checkCampaign").mockImplementation(() => { throw new RangeError("Invalid string length"); }); const said = vi.spyOn(console, "error").mockImplementation(() => {});
    openPage("/campaigns/8"); await ready(); expect(row("design")).toHaveTextContent("Kanbo can’t look through this campaign"); expect(said).toHaveBeenCalled();
  });
  it("a finished one is ticked, with how many get it, and 'at most' is taken into account", async () => {
    const p = openPage("/campaigns/8"); await ready();
    await waitFor(() => expect(row("to")).toHaveTextContent(new RegExp(`${N} people$`)));
    expect(["from", "to", "subject", "design", "when"].map(state)).toEqual(["done", "done", "done", "done", "done"]);
    cleanup(); p.one(8).c.most = 200; p.again(); await ready();
    await waitFor(() => expect(row("to")).toHaveTextContent(/200 people$/));
  });
  it("counts once for the same question, and never sends a rule that isn't finished", async () => {
    const p = openPage("/campaigns/8"), count = vi.spyOn(p.t.backend, "mktCount"); await ready();
    await waitFor(() => expect(row("to")).toHaveTextContent(new RegExp(`${N} people$`)));
    await subject("Another subject"); await saved(); await wait(400);
    expect(count).toHaveBeenCalledTimes(1);
    cleanup(); Object.assign(p.one(8).c, { audience: { include: [{ rules: { join: "and", items: [{ field: "city", op: "is" }] } }], exclude: [] } }); count.mockClear();
    p.again(); await ready(); await wait(500);
    expect(count).not.toHaveBeenCalled(); expect(state("to")).toBe("todo");
  });
  it("for other people the old number isn't left standing while they're counted", async () => {
    const p = openPage("/campaigns/8"); await ready(); await waitFor(() => expect(row("to")).toHaveTextContent(new RegExp(`${N} people$`)));
    const real = p.t.backend.mktCount.bind(p.t.backend); let go!: () => void; const held = new Promise<void>((r) => { go = r; }); vi.spyOn(p.t.backend, "mktCount").mockImplementation(async (...a) => { await held; return { ...(await real(...a)), get: 12 }; });
    await openRow("from"); fireEvent.click(screen.getByRole("radio", { name: /Northwind Clay/ })); expect(row("to")).not.toHaveTextContent(/\d+ people/);
    await act(async () => { await wait(400); go(); }); await waitFor(() => expect(row("to")).toHaveTextContent(/12 people$/));
  });
  it("a count that fails says so, and can be asked for again", async () => {
    openPage("/campaigns/8", {}, (_, t) => t.backend.failNext("mktCount", new CrmError("OFFLINE", "You’re offline."))); await ready();
    await waitFor(() => expect(row("to")).toHaveTextContent(/You’re offline\./), { timeout: 3000 });
    await user.click(screen.getByRole("button", { name: "Count them again" }));
    await waitFor(() => expect(row("to")).toHaveTextContent(new RegExp(`${N} people$`))); expect(screen.queryByRole("button", { name: "Count them again" })).toBeNull();
  });
  it("a line opens to where it's changed, one at a time", async () => {
    openPage("/campaigns/8"); await ready();
    await openRow("subject"); expect(screen.getByRole("region", { name: /Subject/ })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /^In an inbox: from Northwind Studio/ })).toBeInTheDocument();
    await openRow("from"); expect(screen.queryByRole("textbox", { name: "Subject" })).toBeNull();
    expect(screen.getByRole("radio", { name: /Northwind Studio/ })).toBeChecked();
    // what's wrong with another is said before anybody picks it
    expect(screen.getByRole("radio", { name: /Northwind Clay.*Its domain isn’t ready to send from yet/ })).not.toBeChecked();
  });
  it("open, what's wrong is listed under it; what isn't there yet is the question itself, and isn't said twice", async () => {
    openPage("/campaigns/7"); await ready(); await openRow("subject"); expect(row("subject").closest("section")!.querySelector(".kcm-row-why")).toBeNull();
    await openRow("from"); expect(row("from").closest("section")!.querySelector(".kcm-row-why")).toHaveTextContent(/isn’t ready to send from yet/);
  });
  it("a subject is one line, however it was pasted", async () => {
    const p = openPage("/campaigns/8"); await ready(); await subject("Spring classes\t\tare back"); await saved(); expect(p.one(8).c.subject).toBe("Spring classes are back");
  });
  it("a brand that has been archived since is said, and another can be chosen", async () => {
    const p = openPage("/campaigns/8", {}, (st) => { st.brands.get(1)!.archivedAt = new Date().toISOString(); }); await ready(); expect(state("from")).toBe("todo"); await openRow("from");
    const old = screen.getByRole("radio", { name: /Northwind Studio/ }); expect(old).toBeChecked(); expect(old).toBeDisabled(); fireEvent.click(screen.getByRole("radio", { name: /Northwind Clay/ })); await saved(); expect(p.one(8).c.brandId).toBe(2); expect(screen.queryByRole("radio", { name: /Northwind Studio/ })).toBeNull();
  });
  it("another brand changes who it's from", async () => {
    const p = openPage("/campaigns/8"); await ready(); await openRow("from");
    fireEvent.click(screen.getByRole("radio", { name: /Northwind Clay/ })); await saved();
    expect(p.one(8).c.brandId).toBe(2);
    expect(screen.getByRole("radio", { name: /Northwind Clay/ })).toBeChecked();
    expect(state("from")).toBe("todo");      // its domain isn't ready
  });
  it("the time is this person's, on this computer, and one that has gone is taken back", async () => {
    const p = openPage("/campaigns/8"); await ready(); await openRow("when");
    fireEvent.click(screen.getByRole("radio", { name: "At a time you choose" }));
    const kept = JSON.parse(localStorage.getItem(`kanbo.crm.campaign-when.${p.me}.8`)!) as string;
    expect(Date.parse(kept)).toBeGreaterThan(Date.now());
    p.again(); await ready(); expect(row("when")).not.toHaveTextContent("As soon as you press Send");
    localStorage.setItem(`kanbo.crm.campaign-when.${p.me}.8`, JSON.stringify("2020-01-01T09:00:00.000Z"));
    p.again(); await ready(); expect(row("when")).toHaveTextContent("As soon as you press Send");
  });
  it("an email that came in whole is called what its design is, and says where its words are changed", async () => {
    for (const [note, called, hint] of [["canva DAFexample01 1 2026-12-20T09:00:00.000Z Spring%20news", "“Spring news”, made in Canva", "Its words are changed where it was made. Then bring it in again, beside this."], ["file Spring%20news", "“Spring news”, from a file", "Its words are changed where it was made. Then bring it in again, beside this."], [null, "HTML that was pasted in", "Change it in the code, beside this."]] as const) {
      openPage("/campaigns/8", {}, (st) => { Object.assign(st.campaigns.get(8)!.c, { design: null, html: `${note ? `<!-- kanbo-from ${note} -->\n` : ""}<p>Come in, the kettle’s on.</p>` }); }); await ready(); expect(row("design")).toHaveTextContent(called); await openRow("design"); expect(await screen.findByText(hint)).toBeInTheDocument(); cleanup();
    }
  });
});

describe("who may send", () => {
  it("a writer sees the button with the reason it's off, and can still send a test", async () => {
    openPage("/campaigns/8", { campaigns: "write" }); await ready();
    const send = screen.getByRole("button", { name: "Send…" });
    expect(send).toBeDisabled(); expect(send).toHaveAccessibleDescription(/You can write it and send tests\. .*Maya Lin.* can send it/);
    expect(screen.getByRole("button", { name: "Send a test" })).toBeEnabled();
  });
});

describe("a template", () => {
  it("has no 'To' or 'When' and can't be sent; it's used", async () => {
    const p = openPage("/campaigns/3"); await ready();
    expect([...document.querySelectorAll<HTMLElement>("[data-row]")].map((x) => x.dataset.row)).toEqual(["from", "subject", "design"]);
    expect(screen.queryByRole("button", { name: "Send…" })).toBeNull(); expect(screen.queryByRole("button", { name: "Send a test" })).toBeNull();
    await subject("Changed for next month"); await user.click(screen.getByRole("button", { name: "Use this template" }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/9"));
    // saved first, so that the draft has it too
    expect(p.one(9).c).toMatchObject({ kind: "once", subject: "Changed for next month" }); expect(p.one(3).c).toMatchObject({ kind: "template", subject: "Changed for next month" });
  });
});

describe("a test", () => {
  const box = () => within(screen.getByRole("dialog", { name: "Send a test" }));
  it("saves first, goes to whoever asks, and says so", async () => {
    const p = openPage("/campaigns/8"), test = vi.spyOn(p.t.backend, "mktTest"); await ready();
    await subject("Fresh"); await user.click(screen.getByRole("button", { name: "Send a test" }));
    let there = ""; test.mockImplementation(async (id, to) => { there = p.one(id).c.subject; return { sent: to, refused: [] }; });
    await user.click(box().getByRole("button", { name: "Send the test" }));
    expect(await box().findByText(/^Sent to .+@.+\. It’s usually there within a minute/)).toBeInTheDocument();
    expect(there).toBe("Fresh"); expect(test).toHaveBeenCalledTimes(1);
    await user.click(box().getByRole("button", { name: "Done" })); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("has somebody's name in it, as the preview does: the first who can get it, or whoever's chosen", async () => {
    const p = openPage("/campaigns/8"), test = vi.spyOn(p.t.backend, "mktTest"), who = (await p.t.backend.mktContacts({ show: "can_get", brandId: 1, limit: 20 })).rows, held = p.t.backend.hold("mktContacts"); await ready();
    // pressed before there's anybody to show it as: it waits for them, and goes once
    await user.click(screen.getByRole("button", { name: "Send a test" })); expect(box().getByText("Finding somebody to show it to…")).toBeInTheDocument(); const b = box().getByRole("button", { name: "Send the test" }); fireEvent.click(b); fireEvent.click(b); await wait(30); expect(test).not.toHaveBeenCalled();
    await act(async () => { held.release(); }); await box().findByText(/^Sent to/); expect(test.mock.calls.map((x) => x[2])).toEqual([who[0]!.id]);
    await user.click(box().getByRole("button", { name: "The next person" })); await user.click(box().getByRole("button", { name: "Send it again" })); await waitFor(() => expect(test.mock.calls.map((x) => x[2])).toEqual([who[0]!.id, who[1]!.id]));
  });
  it("with nothing of theirs in it doesn't ask whose", async () => {
    const p = openPage("/campaigns/8", {}, (st) => { const c = st.campaigns.get(8)!.c; c.design = structuredClone(c.design); c.design!.blocks = c.design!.blocks.filter((b) => !JSON.stringify(b).includes("{{")); }), find = vi.spyOn(p.t.backend, "mktContacts"), test = vi.spyOn(p.t.backend, "mktTest"); await ready();
    await user.click(screen.getByRole("button", { name: "Send a test" })); expect(box().queryByText(/Shown as|Finding somebody/)).toBeNull(); await user.click(box().getByRole("button", { name: "Send the test" })); await box().findByText(/^Sent to/); expect(find).not.toHaveBeenCalled(); expect(test.mock.calls[0]![2]).toBeNull();
  });
  it("says who it didn't go to, and why", async () => {
    const p = openPage("/campaigns/8"); await ready();
    vi.spyOn(p.t.backend, "mktTest").mockResolvedValue({ sent: [], refused: [{ to: "ada@acme.example", why: "has asked not to be emailed." }] });
    await user.click(screen.getByRole("button", { name: "Send a test" })); await user.click(box().getByRole("button", { name: "Send the test" }));
    expect(await box().findByText("ada@acme.example")).toBeInTheDocument(); expect(box().getByText(/has asked not to be emailed/)).toBeInTheDocument();
    expect(box().queryByText(/^Sent to/)).toBeNull();
    // and it isn't a test that somebody has seen
    await user.click(box().getByRole("button", { name: "Cancel" })); await user.click(screen.getByRole("button", { name: "Send…" })); expect(await screen.findByText("You haven’t sent a test of it as it is now.")).toBeInTheDocument();
  });
  it("goes to ten at most: with more it says how many to take out, and can't be sent", async () => {
    const p = openPage("/campaigns/8"), test = vi.spyOn(p.t.backend, "mktTest"); await ready(); await user.click(screen.getByRole("button", { name: "Send a test" }));
    const to = box().getByRole("combobox"); fireEvent.change(to, { target: { value: Array.from({ length: 11 }, (_, i) => `p${i}@acme.example`).join(", ") } }); fireEvent.blur(to);
    expect(await box().findByText("Ten people at most. Take 2 out.")).toBeInTheDocument(); const b = box().getByRole("button", { name: "Send the test" }); expect(b).toBeDisabled(); fireEvent.click(b); expect(test).not.toHaveBeenCalled();
  });
  it("isn't sent when the last changes didn't save, or from a brand that can't send", async () => {
    const p = openPage("/campaigns/8"), test = vi.spyOn(p.t.backend, "mktTest"); await ready();
    await subject("Not there"); p.t.backend.failNext("mktSaveCampaign", new CrmError("OFFLINE", "You’re offline."));
    await user.click(screen.getByRole("button", { name: "Send a test" })); await user.click(box().getByRole("button", { name: "Send the test" }));
    expect(await box().findByText("Your last changes didn’t save, so no test was sent. Try again.")).toBeInTheDocument(); expect(test).not.toHaveBeenCalled();
    // (before setup is finished it's the answer that says so: the CRM's other function not answering is no reason)
    cleanup(); openPage("/campaigns/8", { functions: false }); await ready(); await user.click(screen.getByRole("button", { name: "Send a test" })); expect(box().getByRole("button", { name: "Send the test" })).toBeEnabled(); await user.click(box().getByRole("button", { name: "Send the test" })); expect(await box().findByText(/^Sending isn’t switched on yet\. Kanbo is still finishing its setup\./)).toBeInTheDocument();
    cleanup(); openPage("/campaigns/7"); await ready(); await user.click(screen.getByRole("button", { name: "Send a test" }));
    expect(box().getByText(/Northwind Clay’s domain isn’t ready to send from yet/)).toBeInTheDocument(); expect(box().getByRole("button", { name: "Send the test" })).toBeDisabled();
  });
});

describe("on a phone", () => {
  const real = window.matchMedia;
  beforeEach(() => { window.matchMedia = ((q: string) => ({ matches: q.includes("max-width: 859px"), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia; });
  afterEach(() => { window.matchMedia = real; });
  it("the list comes first, and the email is a page of its own with a way back", async () => {
    openPage("/campaigns/8");
    await waitFor(() => expect(row("design")).toBeInTheDocument());
    expect(screen.queryByTestId("designer")).toBeNull();
    await openRow("design"); await user.click(screen.getByRole("button", { name: "Open the email" }));
    expect(at()).toBe("/crm/campaigns/8/design"); await ready(); expect(document.querySelector("[data-row]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Delete a block" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(at()).toBe("/crm/campaigns/8"));
    await user.click(screen.getByRole("button", { name: "More" }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getAllByRole("menuitem").map((x) => x.textContent)).toEqual(["Preview", "Send a test", "Undo deleting a block", "Redo", "Duplicate", "Keep as a template", "Copy its link", "Delete"]);
  });
  it("a block with something wrong is opened by “Show me”, and not by itself the next time", async () => {
    let block!: { id: string };
    openPage("/campaigns/8", {}, (st) => { const c = st.campaigns.get(8)!.c; c.design = structuredClone(c.design); block = Object.assign(c.design!.blocks.find((b) => b.type === "button")!, { url: "" }); });
    await user.click(await screen.findByRole("button", { name: "Send…" })); await user.click(await screen.findByRole("button", { name: /^Show me: The button/ }));
    await waitFor(() => expect(screen.getByTestId("designer")).toHaveAttribute("data-focus", block.id)); expect(at()).toBe("/crm/campaigns/8/design");
    await user.click(screen.getByRole("button", { name: "Done" })); await waitFor(() => expect(at()).toBe("/crm/campaigns/8"));
    await openRow("design"); await user.click(screen.getByRole("button", { name: "Open the email" })); await ready(); await wait(60); expect(screen.getByTestId("designer")).toHaveAttribute("data-focus", "");
  });
  it("an address straight to the email goes back to the list, not out of the campaign", async () => {
    openPage("/campaigns/8/design"); await ready();
    await user.click(screen.getByRole("button", { name: "Done" })); await waitFor(() => expect(at()).toBe("/crm/campaigns/8")); expect(row("design")).toBeInTheDocument();
  });
});
