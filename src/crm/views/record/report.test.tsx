/* Report in the CRM (0064): on what others wrote, never on your own, and not at all until the update has run. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmRecord } from "../../../../supabase/functions/_shared/crm/types";
import { resetSafety, useSafetyAsk, type SafetyAsk } from "../../../lib/safety";
import { useRecord } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { OverlaysProvider } from "../../shell/overlays";
import { useReport } from "../../shell/useReport";
import { RecordCalls } from "./calls";
import { Comments } from "./comments";
import { RecordFiles } from "./files";
import { RecordNotes } from "./notes";
import { Guests } from "./activity";
import { AiSummary } from "./overview";
import { RecordPage } from "./RecordPage";
import { TimelineList } from "./timeline";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm, me = "", asked: SafetyAsk | null = null;
function Asked() { asked = useSafetyAsk(); return null; }
const target = () => (asked?.kind === "report" ? asked.target : null);
function Live({ name, children }: { name: string; children(r: CrmRecord): ReactNode }) {
  const { record } = useRecord(crm.record(name).id);
  return record ? <>{children(record)}</> : null;
}
const show = async (name: string, children: (r: CrmRecord) => ReactNode) => {
  crm = makeTestCrm();
  me = (await crm.backend.boot(crm.workspaceId)).me.id;
  const W = crm.Wrapper;
  return render(<W><OverlaysProvider idle={false}><Live name={name}>{children}</Live></OverlaysProvider><Asked /></W>);
};
const nameOf = async (id: string) => (await crm.backend.boot(crm.workspaceId)).members.find((m) => m.id === id)!.name;

beforeEach(() => { resetSafety(); asked = null; localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); resetSafety(); });

describe("comments", () => {
  const JOB = "New homes launch campaign";
  const more = async (id: string) => {
    await waitFor(() => expect(document.getElementById(`comment-${id}`)).not.toBeNull());
    fireEvent.click(within(document.getElementById(`comment-${id}`)!).getByRole("button", { name: "More" }));
    return (await screen.findAllByRole("menuitem")).map((m) => m.textContent);
  };
  it("somebody else's can be reported, with its words and whose it is", async () => {
    await show(JOB, (r) => <Comments record={r} canWrite />);
    const theirs = (await crm.backend.comments(crm.record(JOB).id)).find((c) => c.createdBy !== me)!;
    expect(await more(theirs.id)).toContain("Report");
    fireEvent.click(screen.getByRole("menuitem", { name: "Report" }));
    expect(target()).toEqual({ type: "crm_comment", id: theirs.id, text: theirs.body, workspaceId: crm.workspaceId, workspaceName: undefined, userId: theirs.createdBy, name: await nameOf(theirs.createdBy!) });
  });
  // (0067: their account is gone, and the comment stayed with the team)
  it("a former member's says so with a grey face, and reporting it names nobody", async () => {
    await show(JOB, (r) => <Comments record={r} canWrite />);
    const theirs = (await crm.backend.comments(crm.record(JOB).id)).find((c) => c.createdBy !== me && !c.threadId)!;
    const all = await crm.backend.comments(crm.record(JOB).id);
    cleanup();
    const W = crm.Wrapper; vi.spyOn(crm.backend, "comments").mockResolvedValue(all.map((c) => (c.id === theirs.id ? { ...c, createdBy: null } : c)));
    render(<W><OverlaysProvider idle={false}><Live name={JOB}>{(r) => <Comments record={r} canWrite />}</Live></OverlaysProvider><Asked /></W>);
    expect(await more(theirs.id)).toContain("Report");
    const head = document.querySelector(`#comment-${theirs.id} .kck-member`)!;
    expect(head).toHaveTextContent("Former member"); expect(head.querySelector('[data-face="gone"]')).toHaveTextContent("FM");
    fireEvent.click(screen.getByRole("menuitem", { name: "Report" }));
    expect(target()).toMatchObject({ id: theirs.id, userId: null, name: undefined });
  });
  it("nor is it Kanbo's in the record's history", async () => {
    await show(JOB, (r) => <Comments record={r} canWrite />);
    const c = (await crm.backend.comments(crm.record(JOB).id)).find((x) => !x.threadId)!, r = crm.record(JOB), W = crm.Wrapper;
    cleanup();
    const links = { comment: vi.fn(), tab: vi.fn() } as unknown as Parameters<typeof TimelineList>[0]["links"];
    render(<W><OverlaysProvider idle={false}><Live name={JOB}>{() => <TimelineList record={r} links={links} items={[{ id: "c:1", kind: "comment", at: c.createdAt, who: null, comment: { ...c, createdBy: null }, replies: 0 }]} />}</Live></OverlaysProvider></W>);
    expect(await screen.findByText(/commented/)).toHaveTextContent(/^Former member commented/);
  });
  it("nor somebody else on the team at a meeting, where what's left of them has no address", async () => {
    crm = makeTestCrm();
    const real = crm.backend.boot.bind(crm.backend), blank = "No Address";
    vi.spyOn(crm.backend, "boot").mockImplementation(async (ws) => { const b = await real(ws); return { ...b, members: b.members.map((m) => (m.id === b.me.id ? m : { ...m, name: blank, email: "" })) }; });
    const W = crm.Wrapper;
    render(<W><Guests i={{ recordIds: [], participants: [{ name: "Former member", email: "", role: "to" }, { name: "Ana Silva", email: "ana@acme.example", role: "to" }] }} /></W>);
    await act(async () => { await crm.engine().reloadModel(); });
    expect(await screen.findByText(/Ana Silva/)).toHaveTextContent("Former member, Ana Silva");
  });
  it("your own can't", async () => {
    await show(JOB, (r) => <Comments record={r} canWrite />);
    const box = await screen.findByRole("textbox", { name: `Comment on ${JOB}` });
    fireEvent.change(box, { target: { value: "One of mine" } });
    fireEvent.click(screen.getByRole("button", { name: /^Comment/ }));
    await screen.findByText("One of mine"); await crm.flush();
    const mine = (await crm.backend.comments(crm.record(JOB).id)).find((c) => c.body === "One of mine")!;
    expect(await more(mine.id)).not.toContain("Report");
  });
  it("nobody's can until 0064 has run", async () => {
    resetSafety({ on: false });
    await show(JOB, (r) => <Comments record={r} canWrite />);
    const theirs = (await crm.backend.comments(crm.record(JOB).id)).find((c) => c.createdBy !== me)!;
    expect(await more(theirs.id)).not.toContain("Report");
  });
  it("those of somebody you've blocked are folded away", async () => {
    crm = makeTestCrm();
    const all = await crm.backend.comments(crm.record(JOB).id), mine = (await crm.backend.boot(crm.workspaceId)).me.id, theirs = all.find((c) => c.createdBy !== mine)!;
    resetSafety({ blocked: new Set([theirs.createdBy!]) });
    await show(JOB, (r) => <Comments record={r} canWrite />);
    expect((await screen.findAllByText("Comment from someone you blocked")).length).toBeGreaterThan(0);
    expect(screen.queryByText(theirs.body)).toBeNull();
  });
  it("one with a slur in it isn't sent, and stays in the box", async () => {
    await show(JOB, (r) => <Comments record={r} canWrite />);
    const save = vi.spyOn(crm.backend, "saveComment");
    const box = await screen.findByRole("textbox", { name: `Comment on ${JOB}` }) as HTMLTextAreaElement, words = `What a ${"jrgonpx".replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97))}`;
    fireEvent.change(box, { target: { value: words } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Comment/ })); });
    expect(save).not.toHaveBeenCalled();
    expect(box.value).toBe(words);
    expect(await screen.findByText("There's a word in that we don't allow in Kanbo. Change it, then send it again.")).toBeInTheDocument();
  });
});

describe("notes", () => {
  it("somebody else's can be reported, also by who can only read it", async () => {
    crm = makeTestCrm(); me = (await crm.backend.boot(crm.workspaceId)).me.id;
    const names = new Map((await crm.backend.records(crm.object("companies").id)).map((r) => [r.id, r.name]));
    const all = (await crm.backend.notes({})).filter((n) => names.has(n.recordId ?? "")), theirs = all.find((n) => n.createdBy !== me)!, mine = all.find((n) => n.createdBy === me)!;
    const at = async (n: typeof theirs) => { const name = names.get(n.recordId!)!; return show(name, (x) => <RecordNotes record={x} canWrite={false} openId={n.id} />); };
    const { unmount } = await at(mine);
    await screen.findByRole("article", { name: mine.title });
    expect(screen.queryByRole("button", { name: "More for this note" })).toBeNull();      // (nothing in it for them)
    unmount();
    await at(theirs);
    fireEvent.click(await screen.findByRole("button", { name: "More for this note" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report note" }));
    expect(target()).toMatchObject({ type: "crm_note", id: theirs.id, workspaceId: crm.workspaceId, userId: theirs.createdBy });
    expect(target()?.text).toContain(theirs.title);
  });
});

describe("files", () => {
  it("somebody else's can be reported, by its name", async () => {
    await show("Castleford Homes", (r) => <RecordFiles record={r} canWrite />);
    await screen.findByText("Plot plan.png");
    const files = await crm.backend.files(crm.record("Castleford Homes").id), theirs = files.find((f) => f.createdBy !== me)!, mine = files.find((f) => f.createdBy === me)!;
    fireEvent.click(await screen.findByRole("button", { name: `More for ${theirs.name}` }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report" }));
    expect(target()).toMatchObject({ type: "crm_file", id: theirs.id, text: theirs.name, userId: theirs.createdBy });
    fireEvent.click(await screen.findByRole("button", { name: `More for ${mine.name}` }));
    expect(await screen.findByRole("menuitem", { name: /^Rename/ })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Report" })).toBeNull();
  });
});

describe("what the AI wrote", () => {
  it("a record's summary and a call's can be reported, each with its own words and to Kanbo only", async () => {
    const flag = () => screen.getByRole("button", { name: "Report what the AI wrote" });
    await show("Castleford Homes", (r) => <AiSummary record={r} />);
    const words = (await screen.findByText(/^Family housebuilder/, undefined, { timeout: 4000 })).textContent;
    fireEvent.click(flag());
    expect(target()).toEqual({ type: "ai_answer", text: words });
    cleanup();
    await show("Castleford Homes", (r) => <RecordCalls record={r} canWrite />);
    fireEvent.click(await screen.findByText("Budget and timings with Castleford"));
    const call = (await screen.findAllByText(/^The board is behind the plan/)).map((e) => e.textContent)[0];
    fireEvent.click(flag());
    expect(target()?.type).toBe("ai_answer");
    expect(target()?.text?.startsWith(call!)).toBe(true);
    // …and its action points with it: the AI wrote those too
    const points = (await crm.backend.calls({ recordId: crm.record("Castleford Homes").id })).find((c) => c.title === "Budget and timings with Castleford")!.actions;
    expect(points.length).toBeGreaterThan(0);
    for (const p of points) expect(target()?.text).toContain(p);
  });
  it("what was said in a call can be reported too, by its title; not before 0064", async () => {
    await show("Castleford Homes", (r) => <RecordCalls record={r} canWrite />);
    fireEvent.click(await screen.findByText("Budget and timings with Castleford"));
    const open = async () => { fireEvent.click((await screen.findAllByRole("button", { name: /^More/ })).pop()!); return (await screen.findAllByRole("menuitem")).map((m) => m.textContent); };
    expect(await open()).toContain("Report call");
    fireEvent.click(screen.getByRole("menuitem", { name: "Report call" }));
    expect(target()).toMatchObject({ type: "other", workspaceId: crm.workspaceId, text: "A call: Budget and timings with Castleford" });
    act(() => resetSafety({ on: false }));
    expect(await open()).not.toContain("Report call");
  });
});

describe("something of your own that others write in too", () => {
  it("is about nobody else when it's reported", async () => {
    crm = makeTestCrm(); me = (await crm.backend.boot(crm.workspaceId)).me.id;
    const { result } = renderHook(() => useReport(), { wrapper: crm.Wrapper });
    render(<Asked />);
    act(() => result.current!("crm_record", "r1", { by: me, text: "Castleford Homes" }));
    expect(target()).toMatchObject({ type: "crm_record", id: "r1", userId: null, name: undefined });
    act(() => result.current!("crm_record", "r1", { by: "somebody", text: "Castleford Homes" }));
    expect(target()).toMatchObject({ userId: "somebody" });
  });
});

describe("a record", () => {
  it("can be reported from its menu", async () => {
    crm = makeTestCrm();
    const r = crm.record("Castleford Homes"), W = crm.Wrapper;
    window.history.replaceState({}, "", `/crm/o/companies/${r.id}`);
    render(<W><OverlaysProvider idle={false}><RecordPage route={{ page: "record", slug: "companies", id: r.id }} /></OverlaysProvider><Asked /></W>);
    await screen.findByRole("heading", { level: 1, name: "Castleford Homes" });
    fireEvent.click(screen.getAllByRole("button", { name: /^More/ })[0]!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Report company" }));
    expect(target()).toMatchObject({ type: "crm_record", id: r.id, text: "Castleford Homes", workspaceId: crm.workspaceId });
  });
});
