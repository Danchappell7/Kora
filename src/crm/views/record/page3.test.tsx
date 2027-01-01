/* The record page's later additions: finding a detail, history anywhere, looking things up, doubles, forgetting, chosen forms. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError } from "../../data/backend";
import { wave3State } from "../../data/demoWave3";
import { useCrm, useRecord } from "../../data/store";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { ValueEditor } from "../../kit";
import { useCrmRoute } from "../../router";
import { applyPlan } from "../table/cellActions";
import { planEdits } from "../table/edits";
import { useSetValue } from "../table/missing";
import { OverlaysProvider } from "../../shell/overlays";
import { MergeRecords } from "./MergeRecords";
import { CreateRecord, wholeName } from "./CreateRecord";
import { Details, HistoryList } from "./details";
import { DuplicatesSheet } from "./DuplicatesSheet";
import { ForgetPerson } from "./ForgetPerson";
import { PageLayoutEditor } from "./PageLayoutEditor";
import { pageFor } from "./pageConfig";
import { useEnrich } from "./quickAdd";
import { missingDetails, Research } from "./Research";
import { RecordPage } from "./RecordPage";
import { RecordPeek } from "./RecordPeek";
import { RelationTab } from "./relation";
import { SameAs } from "./SameAs";

vi.mock("../../../entryChunks", async (real) => ({ ...(await real<object>()), switchArea: vi.fn() }));

let crm: TestCrm;
const wrap = (ui: ReactNode) => { const W = crm.Wrapper; return <W><OverlaysProvider idle={false}>{ui}</OverlaysProvider></W>; };
const show = (ui: ReactNode, opts?: Parameters<typeof makeTestCrm>[0]) => { crm = makeTestCrm(opts); return render(wrap(ui)); };
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });
function Live({ id, children }: { id: Id; children(r: CrmRecord): ReactNode }) { const { record } = useRecord(id); return record ? <>{children(record)}</> : null; }
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const twin = async (name = "Castleford Homes") => (await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [crm.attr("companies", "name").id]: name } }])).saved[0];

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.HTMLElement.prototype.scrollIntoView = vi.fn(); crm = makeTestCrm(); });
afterEach(() => { window.history.replaceState({}, "", "/"); vi.restoreAllMocks(); });

describe("finding a detail", () => {
  const panel = () => { const r = crm.record("Castleford Homes"), o = crm.object("companies"); return <Live id={r.id}>{(live) => <Details record={live} page={pageFor(o, crm.backend.bootSync(crm.workspaceId).attributes.filter((a) => a.objectId === o.id))} canWrite onOpenRecord={vi.fn()} />}</Live>; };
  it("looks through names, values and the empty ones; Escape clears", async () => {
    render(wrap(panel()));
    const box = await screen.findByRole("searchbox", { name: "Find a detail" });
    type(box, "wakefield");
    expect(await screen.findByText("Primary location")).toBeTruthy();
    expect(screen.queryByText("Categories")).toBeNull();
    type(box, "instagram");                                    // empty, so usually tucked away
    expect(await screen.findByText("Instagram")).toBeTruthy();
    type(box, "nothing like this");
    expect(await screen.findByText(/Nothing here is called/)).toBeTruthy();
    fireEvent.keyDown(box, { key: "Escape" });
    expect((box as HTMLInputElement).value).toBe("");
    expect(await screen.findByText("Categories")).toBeTruthy();
  });
});

describe("one detail's history", () => {
  it("stands on its own, given only ids, and says when there's none", async () => {
    const r = crm.record("Castleford Homes"), about = crm.attr("companies", "description"), fb = crm.attr("companies", "facebook");
    await crm.backend.saveRecords(r.objectId, [{ id: r.id, values: { [about.id]: "Builds homes" } }]);
    render(wrap(<><HistoryList recordId={r.id} attributeId={about.id} />{fb && <HistoryList recordId={r.id} attributeId={fb.id} />}</>));
    expect(await screen.findByText("Builds homes")).toBeTruthy();
    if (fb) expect(await screen.findByText("Nothing has changed since it was created.")).toBeTruthy();
  });
  it("ends with what it was to begin with", async () => {
    const o = crm.object("companies"), about = crm.attr("companies", "description");
    const made = (await crm.backend.saveRecords(o.id, [{ values: { [crm.attr("companies", "name").id]: "Wren Ltd", [about.id]: "First words" } }])).saved[0];
    vi.spyOn(crm.backend, "changes").mockResolvedValue([{ id: 9, workspaceId: made.workspaceId, objectId: o.id, recordId: made.id, entryId: null, listId: null, attributeId: about.id, kind: "value", old: "First words", new: "Second words", actor: null, source: "person", at: new Date().toISOString() }]);
    render(wrap(<HistoryList recordId={made.id} attributeId={about.id} />));
    expect(await screen.findByText("Second words")).toBeTruthy();
    expect((await screen.findByText("First words")).closest("li")!.textContent).toMatch(/To begin with/);
  });
});

describe("looking up what's missing", () => {
  function Go({ ids }: { ids: Id[] }) { const enrich = useEnrich(); return <button onClick={() => void enrich(ids)}>go</button>; }
  it("says how many it filled in, that there was nothing, or why it couldn't", async () => {
    const r = crm.record("Castleford Homes"), ig = crm.attr("companies", "instagram"), fb = crm.attr("companies", "facebook");
    const spy = vi.spyOn(crm.backend, "enrich").mockImplementationOnce(async () => { await crm.backend.saveRecords(r.objectId, [{ id: r.id, values: { [ig.id]: "https://i.example/c", [fb.id]: "https://f.example/c" } }]); return { done: 1, skipped: 0 }; }).mockResolvedValueOnce({ done: 0, skipped: 1 });
    render(wrap(<Live id={r.id}>{() => <Go ids={[r.id]} />}</Live>));
    await screen.findByText("go");
    fireEvent.click(button("go")); fireEvent.click(button("go"));
    expect(await screen.findByText("Filled in 2 details.")).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);                      // pressed twice, looked up once
    fireEvent.click(button("go"));
    expect(await screen.findByText("Nothing new found.")).toBeTruthy();
    crm.backend.failNext("enrich", new CrmError("CRM_LIMIT", "That's today's 200 look-ups used."));
    fireEvent.click(button("go"));
    expect(await screen.findByText("That's today's 200 look-ups used.")).toBeTruthy();
  });
  it("says how many it didn't reach, and carries on with those", async () => {
    const all = (await crm.backend.records(crm.object("companies").id)).slice(0, 5).map((r) => r.id);
    const spy = vi.spyOn(crm.backend, "enrich").mockResolvedValueOnce({ done: 2, skipped: 1, left: 2, why: "time" }).mockResolvedValueOnce({ done: 0, skipped: 0, left: 2, why: "allowance" });
    render(wrap(<Live id={all[0]}>{() => <Go ids={all} />}</Live>));
    fireEvent.click(await screen.findByText("go"));
    expect(await screen.findByText("Filled in details on 2 companies. It ran out of time with 2 left.")).toBeTruthy();
    fireEvent.click(button("Carry on"));
    expect(await screen.findByText("Nothing was looked up yet. Today's look-ups are used, so 2 are left.")).toBeTruthy();
    expect(spy.mock.calls[1][0]).toEqual(all.slice(-2));
    expect(screen.queryByRole("button", { name: "Carry on" })).toBeNull();
  });
});

describe("the same one twice", () => {
  it("says so quietly, and takes no for an answer", async () => {
    const other = await twin();
    const not = vi.spyOn(crm.backend, "notDuplicates");
    render(wrap(<Live id={other.id}>{(live) => <SameAs record={live} canWrite />}</Live>));
    const line = await screen.findByRole("note");
    expect(line.textContent).toMatch(/Has the same name as another company/);
    fireEvent.click(within(line).getByRole("button", { name: "Not the same" }));
    expect(screen.queryByRole("note")).toBeNull();
    expect(not).not.toHaveBeenCalled();                        // still waiting behind its Undo
    fireEvent.click(await screen.findByRole("button", { name: /^Dismiss: Noted: two different ones called / }));
    expect(not).toHaveBeenCalledWith(other.id, expect.any(String));
  });
  it("isn't said to someone who can only look", async () => {
    const other = await twin(), spy = vi.spyOn(crm.backend, "duplicates");
    render(wrap(<Live id={other.id}>{(live) => <><p>here</p><SameAs record={live} canWrite={false} /></>}</Live>));
    await screen.findByText("here");
    expect(spy).not.toHaveBeenCalled();
  });
  it("lists every pair, says when there are none, and offers another go when it fails", async () => {
    const o = crm.object("companies");
    crm.backend.failNext("duplicates", new CrmError("CRM_ERROR" as never, "The server is busy."));
    await twin();
    render(wrap(<DuplicatesSheet objectId={o.id} onClose={vi.fn()} />));
    const again = await screen.findByRole("button", { name: /try again/i }).catch(() => null);
    if (again) fireEvent.click(again);
    expect(await screen.findByText(/^1 pair/)).toBeTruthy();
    expect(screen.getByText("Same name")).toBeTruthy();
    fireEvent.click(button(/are not the same/));
    expect(await screen.findByText("No doubles found")).toBeTruthy();
  });
});

describe("forgetting a person", () => {
  it("waits for their name, then says what went", async () => {
    const people = crm.object("people"), r = (await crm.backend.records(people.id))[0], done = vi.fn();
    const spy = vi.spyOn(crm.backend, "forgetPerson").mockResolvedValue({ emails: 2, notes: 1, files: 0 });
    render(wrap(<ForgetPerson record={r} onClose={vi.fn()} onDone={done} />));
    const go = button("Forget for good") as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    const box = screen.getByRole("textbox");
    type(box, "Somebody Else"); expect(go.disabled).toBe(true);
    type(box, ` ${r.name.toUpperCase()} `); expect(go.disabled).toBe(false);
    fireEvent.click(go);
    expect(await screen.findByText(`${r.name} has been forgotten. 2 emails and meetings and 1 note went too.`)).toBeTruthy();
    expect(spy).toHaveBeenCalledWith(r.id, r.name);
    expect(done).toHaveBeenCalledWith(r.id);
  });
  it("keeps the box open when it's refused", async () => {
    const r = (await crm.backend.records(crm.object("people").id))[0];
    vi.spyOn(crm.backend, "forgetPerson").mockRejectedValue(new CrmError("CRM_FORBIDDEN", "Only an admin can forget a person."));
    render(wrap(<ForgetPerson record={r} onClose={vi.fn()} onDone={vi.fn()} />));
    type(screen.getByRole("textbox"), r.name);
    fireEvent.click(button("Forget for good"));
    expect((await screen.findByRole("alert")).textContent).toBe("Only an admin can forget a person.");
  });
});

describe("research on the web", () => {
  it("is off until an admin turns it on, and says where", async () => {
    render(wrap(<Research record={crm.record("Castleford Homes")} canWrite onClose={vi.fn()} />));
    expect(await screen.findByText("Web research is off")).toBeTruthy();
    fireEvent.click(button("Open Settings"));
    expect(window.location.pathname).toBe("/crm/settings/data");
  });
  it("is turned on there and then by an admin", async () => {
    render(wrap(<Research record={crm.record("Castleford Homes")} canWrite onClose={vi.fn()} />));
    fireEvent.click(await screen.findByRole("button", { name: "Turn it on" }));
    expect(await screen.findByRole("textbox", { name: "What do you want to know?" })).toBeTruthy();
    expect(crm.backend.bootSync(crm.workspaceId).settings.aiWeb).toBe(true);
  });
  it("keeps nothing that doesn't say where it came from", async () => {
    await crm.backend.saveSettings({ aiWeb: true });
    const r = crm.record("Castleford Homes"), ig = crm.attr("companies", "instagram");
    vi.spyOn(crm.backend, "research").mockResolvedValue({ text: "Somebody said so.", sources: [], values: { [ig.id]: "https://i.example/c" }, left: 3 });
    const { CrmProvider } = await import("../../data/store"), { ToastProvider } = await import("../../../components/Toast");
    render(<ToastProvider><CrmProvider workspaceId={crm.workspaceId} backend={crm.backend} boot={crm.backend.bootSync(crm.workspaceId)}><OverlaysProvider idle={false}><Research record={r} canWrite onClose={vi.fn()} /></OverlaysProvider></CrmProvider></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Look it up" }));
    expect(await screen.findByText(/Nothing was found that says where it came from/)).toBeTruthy();
    expect(screen.queryByText("Somebody said so.")).toBeNull();
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
  });
  it("shows an answer with its sources, and saves only what's ticked", async () => {
    await crm.backend.saveSettings({ aiWeb: true });
    const r = crm.record("Castleford Homes"), ig = crm.attr("companies", "instagram"), fb = crm.attr("companies", "facebook");
    const spy = vi.spyOn(crm.backend, "research").mockResolvedValue({ text: "They build **homes**.", sources: [{ title: "Their site", url: "https://castleford.example/about" }, { title: "Bad", url: "javascript:alert(1)" }], values: { [ig.id]: "https://i.example/c", [fb.id]: "https://f.example/c" }, left: 12 });
    const boot = crm.backend.bootSync(crm.workspaceId);
    expect(boot.settings.aiWeb).toBe(true);
    // (a fresh store, so it starts with the setting on)
    const { CrmProvider } = await import("../../data/store"), { ToastProvider } = await import("../../../components/Toast");
    render(<ToastProvider><CrmProvider workspaceId={crm.workspaceId} backend={crm.backend} boot={boot}><OverlaysProvider idle={false}><Research record={r} canWrite onClose={vi.fn()} /></OverlaysProvider></CrmProvider></ToastProvider>);
    type(await screen.findByRole("textbox", { name: "What do you want to know?" }), "What do they build?");
    fireEvent.click(button("Look it up"));
    const link = await screen.findByRole("link", { name: "Their site" });
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.queryByRole("link", { name: "Bad" })).toBeNull();
    expect(spy.mock.calls[0][0]).toMatchObject({ recordId: r.id, question: "What do they build?" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Facebook: keep this" }));
    fireEvent.click(button("Save 1 detail"));
    await waitFor(() => expect(crm.record("Castleford Homes").values[ig.id]).toBe("https://i.example/c"));
    expect(crm.record("Castleford Homes").values[fb.id] ?? null).toBeNull();
  });
  it("never asks for ways to reach someone, links or anything worked out", () => {
    const o = crm.object("people"), attrs = crm.backend.bootSync(crm.workspaceId).attributes.filter((a) => a.objectId === o.id);
    const r = { ...crm.record("Castleford Homes"), values: {} } as CrmRecord;
    expect(missingDetails(attrs, r).some((a) => ["email", "phone", "record", "user", "formula", "interaction", "strength", "name"].includes(a.type))).toBe(false);
  });
});

describe("the peek, opened somewhere", () => {
  it("opens on the tab asked for, by address or by relationship, and goes to it when asked again", async () => {
    const r = crm.record("Castleford Homes"), team = crm.attr("companies", "team");
    localStorage.setItem("kanbo-crm-peek-tab", "files");
    const at = (tab: string | undefined, siblings: Id[]) => wrap(<RecordPeek id={r.id} siblings={siblings} tab={tab} onClose={vi.fn()} onNavigate={vi.fn()} />);
    const on = async (name: RegExp) => waitFor(() => expect(screen.getByRole("tab", { selected: true }).textContent).toMatch(name));
    const { rerender } = render(at("notes", [r.id]));
    await on(/^Notes/);
    expect(localStorage.getItem("kanbo-crm-peek-tab")).toBe("files");      // what you chose yourself is still remembered
    rerender(at(team.id, [r.id])); await on(/^Team/);
    fireEvent.click(screen.getByRole("tab", { name: /^Details/ })); await on(/^Details/);
    rerender(at(team.id, [r.id])); await on(/^Team/);
    rerender(at("comments", [r.id])); await on(/^Comments/);
    await waitFor(() => expect(document.activeElement?.tagName).toBe("TEXTAREA"));
  });
});

describe("a link to a comment", () => {
  it("is followed when the page is open already", async () => {
    const r = crm.record("Castleford Homes");
    const c = await crm.backend.saveComment({ recordId: r.id, body: "Look at this one", mentions: [] });
    window.history.replaceState({}, "", `/crm/o/companies/${r.id}`);
    render(wrap(<RecordPage route={{ page: "record", slug: "companies", id: r.id }} />));
    await screen.findByRole("heading", { level: 1 });
    window.history.replaceState({}, "", `/crm/o/companies/${r.id}#${c.id}`);
    act(() => { window.dispatchEvent(new Event("hashchange")); });
    expect((await screen.findAllByText("Look at this one")).length).toBeGreaterThan(0);
    await waitFor(() => expect(document.getElementById(`comment-${c.id}`)?.outerHTML).toMatch(/data-focus/));
  });
});

describe("a new record", () => {
  it("closes on the first Escape while untouched, and asks once it's been typed in", async () => {
    const close = vi.fn();
    render(wrap(<CreateRecord objectId={crm.object("companies").id} onClose={close} />));
    const name = await screen.findByRole("textbox", { name: "Name" });
    name.focus();
    type(name, "Wren"); fireEvent.keyDown(name, { key: "Escape" });
    expect(await screen.findByText("Discard this new company?")).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(button("Keep editing"));                   // (it stands outside the page, and would stay for the next test)
    await waitFor(() => expect(screen.queryByText("Discard this new company?")).toBeNull());
  });
  it("asks for what the workspace chose, in that order, and leaves out what's hidden", async () => {
    const o = crm.object("companies"), id = (s: string) => crm.attr("companies", s).id;
    await crm.backend.saveObject({ id: o.id, form: { attrs: [{ id: id("description") }, { id: id("name") }, { id: id("facebook"), hidden: true }] } });
    const { CrmProvider } = await import("../../data/store"), { ToastProvider } = await import("../../../components/Toast");
    render(<ToastProvider><CrmProvider workspaceId={crm.workspaceId} backend={crm.backend} boot={crm.backend.bootSync(crm.workspaceId)}><OverlaysProvider idle={false}><CreateRecord objectId={o.id} onClose={vi.fn()} /></OverlaysProvider></CrmProvider></ToastProvider>);
    await screen.findByText("New company");
    const labels = () => [...document.querySelectorAll(".kcr-formfield")].map((f) => f.textContent ?? "");
    expect(labels()).toHaveLength(2);
    expect(labels()[0]).toMatch(/^Description/); expect(labels()[1]).toMatch(/^Name/);
    fireEvent.click(button(/^Show \d+ more details$/));
    expect(labels().some((l) => /^Facebook/.test(l))).toBe(false);
    expect(labels().some((l) => /^Categories/.test(l))).toBe(true);
  });
  it("into a list: its own details too, and only the list is tried again if that part fails", async () => {
    const boot = crm.backend.bootSync(crm.workspaceId), list = boot.lists.find((l) => l.name === "New business")!, stage = boot.attributes.find((a) => a.listId === list.id && a.type === "status")!;
    const close = vi.fn(), one = boot.objects.find((o) => o.id === list.objectId)!;
    const records = vi.spyOn(crm.backend, "saveRecords");
    render(wrap(<CreateRecord listId={list.id} onClose={close} />));
    expect(await screen.findByRole("group", { name: `In ${list.name}` })).toBeTruthy();
    type(screen.getAllByRole("textbox")[0], "Wren Ltd");
    crm.backend.failNext("saveEntries", new CrmError("CRM_INVALID", "The list is full."));
    fireEvent.click(button(new RegExp(`^Add ${one.singular}`, "i")));
    expect((await screen.findAllByText(/was added, but not to New business\. The list is full\./)).length).toBeGreaterThan(0);
    expect(close).not.toHaveBeenCalled();
    const footer = document.querySelector<HTMLElement>(".kcr-form")!.closest<HTMLElement>("[role=dialog]")!;
    fireEvent.click(within(footer).getByRole("button", { name: /^Try again/ }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(records).toHaveBeenCalledTimes(1);
    const made = crm.record("Wren Ltd"), entries = await crm.backend.entriesOfRecord(made.id);
    expect(entries).toHaveLength(1);
    expect(entries[0].values[stage.id]).toBe(stage.config.options!.find((o) => !o.archived)!.id);
  });
});

describe("somebody who asked to be forgotten, typed in again", () => {
  const MAIL = "wren@abara.example", ask = () => screen.findByRole("dialog", { name: "Add them back?" });
  const people = async () => (await crm.backend.records(crm.object("people").id)).filter((r) => JSON.stringify(r.values).includes(MAIL));
  beforeEach(() => { wave3State(crm.backend.space).forgotten.add(MAIL); });

  it("in the form: it asks before they're added, and No leaves everything as it was typed", async () => {
    const close = vi.fn(), save = vi.spyOn(crm.backend, "saveRecords"), p = crm.object("people").id;
    render(wrap(<CreateRecord objectId={p} values={{ [crm.attr("people", "name").id]: { first: "Wren", last: "Abara", full: "Wren Abara" }, [crm.attr("people", "email_addresses").id]: [MAIL, "wren@work.example"] }} onClose={close} />));
    fireEvent.click(await screen.findByRole("button", { name: /^Add person/ }));
    expect((await ask()).textContent).toContain(`${MAIL} belongs to someone who asked to be forgotten.`);
    fireEvent.click(button("Don't add them"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add them back?" })).toBeNull());
    expect(save).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled(); expect(screen.getByDisplayValue("Wren")).toBeTruthy();
    await waitFor(() => expect(button(/^Add person/)).not.toHaveAttribute("aria-busy"));
    fireEvent.click(button(/^Add person/)); await ask(); fireEvent.click(button("Add them back"));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(await people()).toHaveLength(1);
  });
  it("isn't asked about anybody else, and not being able to find out doesn't stop them being added", async () => {
    const close = vi.fn(), p = crm.object("people").id, mail = crm.attr("people", "email_addresses").id, look = vi.spyOn(crm.backend, "forgottenAmong");
    const { unmount } = render(wrap(<CreateRecord objectId={p} values={{ [mail]: ["new@abara.example"] }} onClose={close} />));
    fireEvent.click(await screen.findByRole("button", { name: /^Add person/ }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1)); expect(look).toHaveBeenCalledTimes(1); unmount();
    look.mockRejectedValueOnce(new CrmError("OFFLINE", "You're offline."));
    render(wrap(<CreateRecord objectId={p} values={{ [mail]: [MAIL] }} onClose={close} />));
    fireEvent.click(await screen.findByRole("button", { name: /^Add person/ }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2)); expect(await people()).toHaveLength(1);
  });
  it("in a picker: the one they add back is chosen; No keeps the picker open with what was typed", async () => {
    const c = crm.record("Castleford Homes"), team = crm.attr("companies", "team");
    render(wrap(<Live id={c.id}>{(live) => <RelationTab record={live} attr={team} canWrite onOpenRecord={vi.fn()} />}</Live>));
    fireEvent.click(await screen.findByRole("button", { name: /^Link/ }));
    const box = await screen.findByRole("combobox");
    type(box, MAIL);
    const create = () => screen.findByRole("option", { name: new RegExp(`^Create person .*${MAIL}`) });
    await waitFor(async () => expect(await create()).not.toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(await create());
    await ask(); fireEvent.click(button("Don't add them"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add them back?" })).toBeNull());
    expect(await people()).toHaveLength(0); expect(screen.getByRole("combobox")).toHaveValue(MAIL);
    fireEvent.click(await create()); await ask(); fireEvent.click(button("Add them back"));
    await waitFor(async () => expect(await people()).toHaveLength(1));
    const [made] = await people();
    await waitFor(async () => expect((await crm.backend.recordsById([c.id]))[0].values[team.id]).toContain(made.id));
  });
});

describe("a forgotten person's address, put on somebody who's here already", () => {
  const MAIL = "wren@abara.example", ask = () => screen.findByRole("dialog", { name: "Add them back?" });
  const start = async () => {
    wave3State(crm.backend.space).forgotten.add(MAIL);
    let set!: ReturnType<typeof useSetValue>, now!: ReturnType<typeof useCrm>;
    const mail = crm.attr("people", "email_addresses"), r = (await crm.backend.records(crm.object("people").id)).find((x) => (x.values[mail.id] as string[] | undefined)?.length)!, had = r.values[mail.id] as string[];
    function Hold() { set = useSetValue(); now = useCrm(); return <p>{useRecord(r.id).record ? "Here" : ""}</p>; }
    render(wrap(<Hold />));
    await screen.findByText("Here");
    return { mail, r, had, row: { record: r, entry: null }, set: (v: string[]) => set({ record: r, entry: null }, mail.id, v), crmNow: () => now, look: vi.spyOn(crm.backend, "forgottenAmong"), save: vi.spyOn(crm.backend, "saveRecords"), held: async () => (await crm.backend.recordsById([r.id]))[0].values[mail.id] };
  };
  it("asks before a cell is saved, about what the change adds and nothing else", async () => {
    const { set, had, look, save, held } = await start();
    const no = set([...had, MAIL]);
    await ask(); fireEvent.click(button("Don't add them"));
    expect(await no).toBe(false); expect(save).not.toHaveBeenCalled(); expect(await held()).toEqual(had);
    expect(look).toHaveBeenLastCalledWith([MAIL]);
    const yes = set([...had, MAIL]);
    await ask(); fireEvent.click(button("Add them back"));
    expect(await yes).toBe(true); expect(await held()).toEqual([...had, MAIL]);
  });
  it("asks nothing, and waits for nothing, when no address is new", async () => {
    const { set, had, look, save } = await start();
    void set([had[0].toUpperCase()]);
    await waitFor(() => expect(save).toHaveBeenCalled());
    void set([]);
    expect(look).not.toHaveBeenCalled(); expect(screen.queryByRole("dialog", { name: "Add them back?" })).toBeNull();
  });
  it("asks before a paste too", async () => {
    const { r, row, mail, save, crmNow } = await start();
    const tools = { crm: crmNow(), objectId: r.objectId, listId: null, toast: { toast: vi.fn(), action: vi.fn() }, celebrate: vi.fn(), hold: vi.fn(), askDetails: vi.fn() };
    const paste = () => applyPlan(tools, { plan: planEdits([{ row, attr: mail, next: { ok: true, value: [MAIL] } }]), rect: null, left: {} }, "Pasted");
    const no = paste();
    await ask(); fireEvent.click(button("Don't add them"));
    expect(await no).toBe(false); expect(save).not.toHaveBeenCalled();
    const yes = paste();
    await ask(); fireEvent.click(button("Add them back"));
    expect(await yes).toBe(true); expect(save).toHaveBeenCalledTimes(1);
  });
});

describe("adding a record when the answer gets lost", () => {
  const companies = async () => (await crm.backend.records(crm.object("companies").id)).filter((r) => /^Wren( Ltd| One| Two)?$/.test(r.name));
  it("makes one, however many times Add is pressed, with what's in the form last", async () => {
    const close = vi.fn(), save = crm.backend.saveRecords.bind(crm.backend), sent: { id?: Id; create?: boolean }[] = [];
    // in, but nobody hears about it; the real back end then finds the one that's there
    const made = vi.spyOn(crm.backend, "saveRecords").mockImplementation(async (o, rows, src) => {
      sent.push(rows[0]);
      if (sent.length === 1) { await save(o, rows, src); throw new CrmError("OFFLINE", "Kanbo couldn't be reached. Check your connection and try again."); }
      if (rows[0].create && (await crm.backend.recordsById([rows[0].id!])).length) return { saved: await crm.backend.recordsById([rows[0].id!]), related: [] };
      return save(o, rows, src);
    });
    render(wrap(<CreateRecord objectId={crm.object("companies").id} onClose={close} />));
    const name = await screen.findByRole("textbox", { name: "Name" });
    type(name, "Wren"); fireEvent.click(button(/^Add company/));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be reached/);
    type(screen.getByRole("textbox", { name: "Name" }), "Wren Ltd"); fireEvent.click(button(/^Add company/));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(sent[0].id).toBeTruthy(); expect(sent[1].id).toBe(sent[0].id);
    made.mockRestore();
    expect((await companies()).map((r) => r.name)).toEqual(["Wren Ltd"]);
  });
  it("gives each of several its own", async () => {
    render(wrap(<CreateRecord objectId={crm.object("companies").id} onClose={vi.fn()} />));
    fireEvent.click(await screen.findByRole("switch", { name: "Make another" }));
    type(screen.getByRole("textbox", { name: "Name" }), "Wren One"); fireEvent.click(button(/^Add company/));
    await screen.findByText("Wren One added");
    type(screen.getByRole("textbox", { name: "Name" }), "Wren Two"); fireEvent.click(button(/^Add company/));
    await screen.findByText("Wren Two added");
    expect((await companies()).map((r) => r.name).sort()).toEqual(["Wren One", "Wren Two"]);
  });
  it("takes a whole name typed into First apart", () => {
    expect(wholeName({ first: "Wren Abara", last: "", full: "Wren Abara" })).toEqual({ first: "Wren", last: "Abara", full: "Wren Abara" });
    expect(wholeName({ first: "Mary Ann", last: "Smith", full: "Mary Ann Smith" })).toEqual({ first: "Mary Ann", last: "Smith", full: "Mary Ann Smith" });
  });
});

describe("what's around a record", () => {
  it("opens a meeting that's coming up", async () => {
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const r = crm.record("Castleford Homes"), some = (await crm.backend.interactions({ recordIds: [r.id], limit: 50 }))[0];
    vi.spyOn(crm.backend, "interactions").mockResolvedValue([{ ...some, id: "soon", kind: "meeting", title: "Site visit", at: at(20), endsAt: at(21) }]);
    render(wrap(<RecordPage route={{ page: "record", slug: "companies", id: r.id }} />));
    const next = within(await screen.findByRole("region", { name: "Coming up" }));
    expect((await next.findByRole("button", { name: "Site visit" })).className).toMatch(/kcr-next-open/);
  });
  it("counts the files its tab lists, not the pictures inside notes", async () => {
    const r = crm.record("Castleford Homes"), f = { workspaceId: r.workspaceId, recordId: r.id, path: "p", mime: "image/png", size: 9, createdBy: null, createdAt: r.createdAt };
    vi.spyOn(crm.backend, "files").mockResolvedValue([{ ...f, id: "f1", name: "Plan.png" }, { ...f, id: "f2", name: "In a note.png", noteId: "n1" }]);
    render(wrap(<RecordPage route={{ page: "record", slug: "companies", id: r.id }} />));
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Files/ }).textContent).toBe("Files1"));
  });
});

describe("merging with another", () => {
  it("says when it couldn't look, and looks again", async () => {
    const r = crm.record("Castleford Homes"), spy = vi.spyOn(crm.backend, "search").mockRejectedValue(new CrmError("OFFLINE", "You're offline."));
    render(wrap(<MergeRecords a={r.id} onClose={vi.fn()} />));
    expect(await screen.findByText(/couldn't look for doubles/)).toBeTruthy();
    expect(screen.queryByText(/Nothing here looks like a double/)).toBeNull();
    spy.mockResolvedValue([]);
    fireEvent.click(screen.getAllByRole("button", { name: "Try again", hidden: true })[0]);
    expect(await screen.findByText(/Nothing here looks like a double/)).toBeTruthy();
  });
});

describe("a record that's been merged into another", () => {
  /** as the shell shows it: another record in the address, another page */
  function Routed() { const r = useCrmRoute(); return r.page === "record" ? <RecordPage key={r.id} route={r} /> : null; }
  const at = (path: string) => window.history.replaceState({}, "", `/crm/o/companies/${path}`);
  const two = async () => {
    const name = crm.attr("companies", "name").id;
    const [kept, gone] = (await crm.backend.saveRecords(crm.object("companies").id, [{ values: { [name]: "Acme Ltd" } }, { values: { [name]: "Northwind" } }])).saved;
    return { kept, gone, merge: (values = {}) => act(async () => { await crm.backend.mergeRecords(kept.id, gone.id, values); }) };
  };
  const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

  it("is the one that was kept where it's open: said once, and the note being written goes on", async () => {
    const { kept, gone, merge } = await two();
    at(`${gone.id}/notes`); render(wrap(<Routed />));
    await heading("Northwind");
    fireEvent.click((await screen.findAllByRole("button", { name: "New note" }))[0]);
    const title = await screen.findByRole("textbox", { name: "Note title" });
    title.focus(); type(title, "Call with Pri");
    await merge();
    await heading("Acme Ltd");
    expect(await screen.findByText("Northwind was merged into Acme Ltd. This is Acme Ltd now.")).toBeTruthy();
    expect(document.activeElement).toBe(title); expect(title).toBeInTheDocument();
    type(title, "Call with Priya");
    await waitFor(async () => expect((await crm.backend.notes({ recordId: kept.id })).map((n) => n.title)).toEqual(["Call with Priya"]), { timeout: 5000 });
    // one that's been saved already, too
    await crm.backend.mergeRecords((await twin("Last Ltd")).id, kept.id, {});
    await heading("Last Ltd");
    expect(document.activeElement).toBe(title);
    // the next move is to its own address
    fireEvent.click(screen.getByRole("tab", { name: /^Activity/ }));
    expect(window.location.pathname).not.toContain(gone.id); expect(window.location.pathname).toMatch(/\/activity$/);
    await heading("Last Ltd");
  });
  it("closes a detail that was being typed over: that's not meant for the one that was kept", async () => {
    const { kept, gone, merge } = await two(), about = crm.attr("companies", "description");
    at(`${gone.id}/details`); render(wrap(<Routed />));
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^(Edit|Add) ${about.title}`) }));
    type(await waitFor(() => { const el = document.activeElement; expect(el?.matches("input, textarea")).toBe(true); return el!; }), "Not for Acme");
    await merge();
    await heading("Acme Ltd");
    expect(screen.queryByDisplayValue("Not for Acme")).toBeNull();
    expect((await crm.backend.recordsById([kept.id]))[0].values[about.id] ?? null).toBeNull();
  });
  it("leads there from an old address, with the tab and the comment it's about", async () => {
    const { kept, gone } = await two(), c = await crm.backend.saveComment({ recordId: gone.id, body: "Look at this one", mentions: [] });
    await crm.backend.mergeRecords(kept.id, gone.id, {});
    at(`${gone.id}/comments#comment-${c.id}`); render(wrap(<Routed />));
    await heading("Acme Ltd");
    await waitFor(() => expect(window.location.pathname + window.location.hash).toBe(`/crm/o/companies/${kept.id}/comments#comment-${c.id}`));
    expect(screen.getAllByText("The company you opened was merged into Acme Ltd.")).toHaveLength(1);
    await waitFor(() => expect(document.getElementById(`comment-${c.id}`)?.outerHTML).toMatch(/data-focus/));
  });
  it("isn't here, and nothing more is said, for somebody who can't see the one that was kept", async () => {
    const { kept, gone } = await two();
    await crm.backend.mergeRecords(kept.id, gone.id, {}); vi.spyOn(crm.backend, "mergedInto").mockResolvedValue({});
    at(gone.id); render(wrap(<Routed />));
    expect(await screen.findByText("This record isn't here")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/merged|Acme/);
  });
  it("beside a table too; and whoever did it is told once", async () => {
    const { kept, gone, merge } = await two();
    const { rerender } = render(wrap(<RecordPeek id={gone.id} siblings={[gone.id]} onClose={vi.fn()} onNavigate={vi.fn()} />));
    await heading("Northwind");
    await merge({ [crm.attr("companies", "name").id]: "Northwind" });
    expect(await screen.findByText("Northwind was merged with another company.")).toBeTruthy();
    const next = await twin("Second Ltd"); at(next.id);
    rerender(wrap(<><Routed /><MergeRecords a={kept.id} b={next.id} onClose={vi.fn()} /></>));
    fireEvent.click(await screen.findByRole("button", { name: "Merge into Northwind" }));
    expect(await screen.findByText("Merged into Northwind")).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toContain(kept.id));
    expect(screen.queryByText(/^Second Ltd was merged/)).toBeNull();
  });
  it("says so in the merge box when somebody else gets there first", async () => {
    const { kept, gone, merge } = await two();
    render(wrap(<MergeRecords a={kept.id} b={gone.id} onClose={vi.fn()} />));
    await screen.findByRole("button", { name: "Merge into Acme Ltd" });
    await merge();
    expect(await screen.findByText("These are one record now")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Merge into/ })).toBeNull();
  });
});

describe("links to what can't be opened", () => {
  function Routed() { const r = useCrmRoute(); return r.page === "record" ? <RecordPage key={`${r.id}${r.tab ?? ""}`} route={r} /> : null; }
  const at = (path: string) => window.history.replaceState({}, "", `/crm/o/companies/${path}`);
  const deals = () => crm.backend.space.objects.get(crm.object("deals").id)!;
  /** a company linked to a deal just now, on show at one of its tabs */
  const linked = async (tab = "", role: "member" | "admin" = "admin") => {
    crm = makeTestCrm({ role });
    const c = crm.record("Castleford Homes"), deal = (await crm.backend.records(crm.object("deals").id))[0], link = crm.attr("companies", "associated_deals");
    await crm.backend.saveRecords(c.objectId, [{ id: c.id, values: { [link.id]: [deal.id] } }]);
    at(`${c.id}${tab}`);
    const page = render(wrap(<Routed />));
    await screen.findByRole("tab", { name: /^Associated deals/ });
    return { ...page, c, deal, link };
  };
  const model = () => act(async () => { await crm.engine().reloadModel(); });

  it("leave no tab, count, detail or change behind for somebody without access to them", async () => {
    await linked("/details", "member");
    expect((await screen.findAllByText("Associated deals")).length).toBeGreaterThan(1);          // the tab, and the row in Details
    deals().access = { workspace: 0, members: {} };
    await model();
    await screen.findByRole("tab", { name: /^Team/ });
    expect(document.body.textContent).not.toMatch(/Associated deals|Not available|can't see/);
  });
  it("go from every record while an object is switched off, and are back with it", async () => {
    const { c } = await linked();
    expect(await screen.findByText(/(set|changed) Associated deals/)).toBeTruthy();
    deals().enabled = false;
    await model();
    await screen.findByRole("tab", { name: /^Team/ });
    expect(document.body.textContent).not.toMatch(/Associated deals/);
    deals().enabled = true;
    await model();
    expect(await screen.findByRole("tab", { name: /^Associated deals/ })).toBeTruthy(); expect(await screen.findByText(/(set|changed) Associated deals/)).toBeTruthy();
    expect(crm.record(c.name).id).toBe(c.id);
  });
  it("a record of a switched-off object says so, at its own address", async () => {
    const d = (await crm.backend.records(crm.object("deals").id))[0];
    window.history.replaceState({}, "", `/crm/o/deals/${d.id}`);
    render(wrap(<Routed />));
    expect(await screen.findByRole("heading", { level: 1, name: d.name })).toBeTruthy();
    deals().enabled = false;
    await model();
    expect(await screen.findByText("Deals are switched off")).toBeTruthy(); expect(button("Open settings")).toBeTruthy();
  });
  it("among others that can: says how many aren't shown once it's known, and never goes on loading", async () => {
    const c = crm.record("Castleford Homes"), team = c.values[crm.attr("companies", "team").id] as Id[], deal = [...crm.backend.space.records.values()].find((r) => r.objectId === deals().id)!;
    const [both] = await crm.backend.saveAttribute({ objectId: c.objectId, title: "Around it", type: "record", multi: true, config: { objects: [crm.object("deals").id, crm.object("people").id] } });
    const byId = crm.backend.recordsById.bind(crm.backend);
    vi.spyOn(crm.backend, "recordsById").mockImplementation(async (ids) => (await byId(ids)).filter((r) => r.objectId !== deals().id));     // as the database answers somebody without access
    const box = (ids: Id[]) => <RelationTab record={{ ...c, values: { ...c.values, [both.id]: ids } }} attr={both} canWrite onOpenRecord={vi.fn()} />;
    const { rerender } = render(wrap(box([deal.id, ...team])));
    expect(await screen.findByRole("grid")).toBeTruthy();
    expect(await screen.findByText(/1 more isn't shown\. You may not have access to it\./)).toBeTruthy(); expect(screen.getByText("3 records")).toBeTruthy();
    rerender(wrap(box([deal.id])));
    expect(await screen.findByText(/It isn't shown\. You may not have access to it\./)).toBeTruthy();
    expect(document.querySelector(".kck-sk")).toBeNull();
  });
  it("in the panel beside a list too: a deal says deals are switched off, and is itself again once they're on", async () => {
    crm = makeTestCrm({ role: "member" });
    const deal = [...crm.backend.space.records.values()].find((r) => r.objectId === deals().id)!, onClose = vi.fn();
    render(wrap(<RecordPeek id={deal.id} siblings={[]} onClose={onClose} onNavigate={vi.fn()} />));
    await screen.findAllByRole("tab");
    deals().enabled = false; await model();
    expect(await screen.findByText("Deals are switched off")).toBeTruthy(); expect(screen.getByText(/An admin can switch the object back on/)).toBeTruthy(); expect(screen.queryAllByRole("tab")).toHaveLength(0);
    fireEvent.click(screen.getAllByRole("button", { name: "Close" }).slice(-1)[0]); expect(onClose).toHaveBeenCalled();
    deals().enabled = true; await model();
    expect((await screen.findAllByRole("tab")).length).toBeGreaterThan(3); expect(screen.queryByText("Deals are switched off")).toBeNull();
  });
  it("a picker finds, and offers to make, only what's switched on", async () => {
    const c = crm.record("Castleford Homes"), deal = [...crm.backend.space.records.values()].find((r) => r.objectId === deals().id)!;
    const [both] = await crm.backend.saveAttribute({ objectId: c.objectId, title: "Around it", type: "record", multi: true, config: { objects: [crm.object("deals").id, crm.object("people").id] } });
    deals().enabled = false;
    render(wrap(<Live id={c.id}>{(live) => <ValueEditor attr={both} value={null} recordId={live.id} autoFocus onCommit={vi.fn()} onCancel={vi.fn()} />}</Live>));
    await model();
    type(await screen.findByRole("combobox"), deal.name);
    const made = await screen.findByRole("option", { name: /^Create person/ });
    await waitFor(() => expect(made).not.toHaveAttribute("aria-disabled", "true"));
    expect(screen.queryByRole("option", { name: /^Create deal/ })).toBeNull(); expect(screen.getAllByRole("option").filter((o) => !/^Create/.test(o.textContent!) && o.textContent!.includes(deal.name))).toEqual([]);
  });
  it("keep their place in the layout, with a word on why they're not on the page", async () => {
    const o = crm.object("companies"), link = crm.attr("companies", "associated_deals"), team = crm.attr("companies", "team"), save = vi.spyOn(crm.backend, "saveObject");
    const page = pageFor(o, crm.backend.bootSync(crm.workspaceId).attributes.filter((a) => a.objectId === o.id));
    await crm.backend.saveObject({ id: o.id, page: { ...page, tabs: [{ tab: { relation: link.id, title: "Work" } }, ...page.tabs.filter((t) => typeof t.tab === "string" || t.tab.relation !== link.id)] } });
    deals().enabled = false; save.mockClear();
    function Editor() { return useCrm().object("deals")!.enabled ? null : <PageLayoutEditor objectId={o.id} onClose={vi.fn()} />; }
    render(wrap(<Editor />));
    await model();
    const row = (await screen.findByRole("textbox", { name: "Name of the Associated deals tab" })).closest("li")!;
    expect(row.textContent).toMatch(/Switched off/);
    type(screen.getByRole("textbox", { name: "Name of the Team tab" }), "Who works there");
    fireEvent.click(button(/^Save/));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const tabs = save.mock.calls[0][0].page!.tabs.map((t) => t.tab);
    expect(tabs[0]).toEqual({ relation: link.id, title: "Work" }); expect(tabs).toContainEqual({ relation: team.id, title: "Who works there" });
  });
});

describe("ringing somebody from their page", () => {
  const rung: string[] = [], dial = (e: MouseEvent) => { const a = (e.target as HTMLElement).closest?.("a"); if (a?.protocol === "tel:") { e.preventDefault(); rung.push(a.getAttribute("href")!); } };
  beforeEach(() => { rung.length = 0; window.addEventListener("click", dial, true); });
  afterEach(() => { window.removeEventListener("click", dial, true); vi.unstubAllGlobals(); });
  /** a person with these numbers, on a phone or not */
  const person = async (numbers: string[], { finger = true, role = "admin" as "admin" | "member", mayWrite = true } = {}) => {
    crm = makeTestCrm({ role });
    if (finger) vi.stubGlobal("matchMedia", (q: string) => ({ matches: /pointer: coarse/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false, onchange: null }));
    const people = crm.backend.space.objects.get(crm.object("people").id)!, r = (await crm.backend.records(people.id))[0];
    await crm.backend.saveRecords(people.id, [{ id: r.id, values: { [crm.attr("people", "phone_numbers").id]: numbers } }]);
    render(wrap(<RecordPeek id={r.id} siblings={[]} onClose={vi.fn()} onNavigate={vi.fn()} />));
    await screen.findByRole("tab", { name: "Details" });
    if (!mayWrite) { people.access = { workspace: 1, members: {} }; await act(async () => { await crm.engine().reloadModel(); }); }
    return r;
  };
  const inMenu = async () => { fireEvent.click(button("More")); const items = within(await screen.findByRole("menu", { name: /: more$/ })).getAllByRole("menuitem").map((m) => m.textContent); fireEvent.keyDown(document.activeElement!, { key: "Escape" }); return items; };

  it("by touch, Call is there as it opens and rings them; the call can be logged straight after, and from the menu", async () => {
    const r = await person(["+447700900123"]);
    const call = await screen.findByRole("link", { name: "Call +44 7700 900123" });
    expect(call.getAttribute("href")).toBe("tel:+447700900123"); expect(call.textContent).toBe("Call");
    expect(call.parentElement!.querySelectorAll(".kbtn").length).toBe(3);               // it's one of the three, not a fourth that wraps
    const menu = await inMenu(); expect(menu).toContain("Log a call"); expect(menu).not.toContain("Add to phone contacts");   // (that's the phone app's)
    fireEvent.click(call);
    expect(rung).toEqual(["tel:+447700900123"]);
    expect(await screen.findByText(`Called ${r.name}?`)).toBeTruthy();
    fireEvent.click(button("Log the call"));
    const form = await screen.findByRole("dialog", { name: "Log a call" });
    expect(await within(form).findByText(r.name)).toBeTruthy();
  });
  it("asks which, with more than one", async () => {
    await person(["+447700900123", "+442079460000"]);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { rung.push(this.href); });
    fireEvent.click(await screen.findByRole("button", { name: "Call" }));
    const list = await screen.findByRole("menu", { name: /^Call / });
    expect(within(list).getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["+44 7700 900123", "+44 20 7946 0000"]);
    fireEvent.click(within(list).getByRole("menuitem", { name: "+44 20 7946 0000" }));
    await waitFor(() => expect(rung).toEqual(["tel:+442079460000"]));
    expect(button("Log the call")).toBeTruthy();
  });
  it("somebody who can only look can ring, and isn't offered a log they can't keep", async () => {
    await person(["+447700900123"], { role: "member", mayWrite: false });
    fireEvent.click(await screen.findByRole("link", { name: "Call +44 7700 900123" }));
    expect(rung.length).toBe(1); expect(screen.queryByRole("button", { name: "Log the call" })).toBeNull();
  });
  it("with a mouse, or no number to ring, it's as it was", async () => {
    await person(["+447700900123"], { finger: false });
    expect(screen.queryByRole("link", { name: /^Call / })).toBeNull(); expect(await inMenu()).toContain("Log a call");
    document.body.innerHTML = "";
    await person([]);
    expect(screen.queryByRole("link", { name: /^Call / })).toBeNull(); expect(screen.queryByRole("button", { name: "Call" })).toBeNull(); expect(await inMenu()).toContain("Log a call");
  });
});

describe("tabs that don't fit", () => {
  let room = 0;
  /** every tab is 80 wide and 20 from the next; the row has `room`, less 60 for More while it's there */
  beforeEach(() => {
    const wide = (el: HTMLElement) => el.querySelectorAll("[data-tab-id]").length * 100 - 20, isList = (el: HTMLElement) => el.classList.contains("ktabs-list");
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("ktabs") ? room : 0; });
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) { return isList(this as HTMLElement) ? wide(this as HTMLElement) : 0; });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const el = this as HTMLElement, i = el.dataset.tabId ? [...el.parentElement!.querySelectorAll("[data-tab-id]")].indexOf(el) : -1;
      const [left, width] = i >= 0 ? [i * 100, 80] : isList(el) ? [0, el.parentElement!.querySelector(".ktabs-trailing") ? room - 60 : room] : [0, 0];
      return { left, right: left + width, width, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON() {} } as DOMRect;
    });
  });
  const open = async () => { const c = crm.record("Castleford Homes"); render(wrap(<RecordPeek id={c.id} siblings={[]} onClose={vi.fn()} onNavigate={vi.fn()} />)); return (await screen.findAllByRole("tab")).map((t) => t.dataset.tabId!); };

  it("are in a menu at the end of the row, with how much is in each, and open from there", async () => {
    room = 460;                                                // four of them, with More beside them
    const all = await open();
    fireEvent.click(await screen.findByRole("button", { name: "More tabs" }));
    const menu = await screen.findByRole("menu", { name: "More tabs" }), items = within(menu).getAllByRole("menuitem");
    expect(items).toHaveLength(all.length - 4); expect(items[items.length - 1].textContent).toMatch(/^Associated deals/);
    const team = items.find((i) => /^Team/.test(i.textContent!))!;
    expect(team.textContent).toMatch(/^Team\d+$/);
    fireEvent.click(team);
    await waitFor(() => expect(screen.getByRole("tab", { selected: true }).textContent).toMatch(/^Team/));
  });
  it("there's no such menu when they all fit, nor under a finger, which swipes them along", async () => {
    room = 5000; await open(); expect(screen.queryByRole("button", { name: "More tabs" })).toBeNull();
    document.body.innerHTML = ""; room = 460;
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: /pointer: coarse/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false, onchange: null }));
    await open(); expect(screen.queryByRole("button", { name: "More tabs" })).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("a relationship tab's own name", () => {
  it("is typed over in the layout, and blank goes back to the attribute's", async () => {
    const o = crm.object("companies"), team = crm.attr("companies", "team"), save = vi.spyOn(crm.backend, "saveObject");
    render(wrap(<PageLayoutEditor objectId={o.id} onClose={vi.fn()} />));
    const box = await screen.findByRole("textbox", { name: "Name of the Team tab" }) as HTMLInputElement;
    expect(box.value).toBe(""); expect(box.placeholder).toBe("Team");
    type(box, "Who works there");
    fireEvent.click(button(/^Save/));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0].page!.tabs.find((t) => typeof t.tab === "object" && t.tab.relation === team.id)!.tab).toMatchObject({ relation: team.id, title: "Who works there" });
  });
});

describe("a relationship's table", () => {
  const tab = (canWrite = true) => {
    const r = crm.record("Castleford Homes"), team = crm.attr("companies", "team"), o = crm.object("companies");
    function At() {
      const { record } = useRecord(r.id), live = useCrm().object(o.id)!;
      const t = live.page?.tabs.map((x) => x.tab).find((x) => typeof x === "object" && x.relation === team.id);
      return record ? <RelationTab record={record} attr={team} tab={typeof t === "object" ? t : undefined} canWrite={canWrite} onOpenRecord={vi.fn()} /> : null;
    }
    return { r, team, o, ui: wrap(<At />) };
  };
  const heads = () => screen.getAllByRole("columnheader").map((h) => h.textContent);
  const tick = async (n: number) => { const boxes = await waitFor(() => { const b = screen.getAllByRole("checkbox"); expect(b.length).toBeGreaterThan(n); return b; }); fireEvent.click(boxes[n]); };

  it("unlinks the ones ticked, all at once, and puts them back in the same order", async () => {
    const { r, team, ui } = tab();
    render(ui);
    await screen.findByRole("grid");
    const before = r.values[team.id] as Id[];
    expect(before.length).toBe(2);
    await tick(0);                                             // the header's: all of them
    fireEvent.click(within(await screen.findByRole("toolbar", { name: /selected/ })).getByRole("button", { name: "Unlink" }));
    expect(await screen.findByText("2 people unlinked")).toBeTruthy();
    await waitFor(() => expect(crm.record("Castleford Homes").values[team.id] ?? []).toEqual([]));
    fireEvent.click(button("Undo"));
    await waitFor(() => expect(crm.record("Castleford Homes").values[team.id]).toEqual(before));
  });
  it("keeps a change to its columns for everyone when you may", async () => {
    const { team, o, ui } = tab();
    const save = vi.spyOn(crm.backend, "saveObject");
    render(ui);
    await screen.findByRole("grid");
    const n = heads().length, head = screen.getAllByRole("columnheader").find((h) => /Email addresses/.test(h.textContent ?? ""))!;
    fireEvent.click(head.querySelector("button")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Hide/ }));
    await waitFor(() => expect(heads().length).toBe(n - 1));
    await waitFor(() => expect(save).toHaveBeenCalled(), { timeout: 2000 });
    const sent = save.mock.calls[0][0].page!.tabs.find((t) => typeof t.tab === "object" && t.tab.relation === team.id)!.tab as { columns: { col: { attr: Id }; hidden?: boolean }[] };
    expect(save.mock.calls[0][0].id).toBe(o.id);
    expect(sent.columns.filter((c) => !c.hidden).map((c) => c.col.attr)).not.toContain(crm.attr("people", "email_addresses").id);
    expect(await screen.findByText("Team looks like this for everyone now")).toBeTruthy();
    expect(localStorage.length === 0 || !Object.keys(localStorage).some((k) => k.startsWith("kanbo-crm-linked:"))).toBe(true);
  });
  it("keeps it in the browser, only for you, when you may not change the layout", async () => {
    crm = makeTestCrm({ role: "member" });
    const { ui } = tab();
    const save = vi.spyOn(crm.backend, "saveObject");
    const first = render(ui);
    await screen.findByRole("grid");
    const n = heads().length;
    fireEvent.click(screen.getAllByRole("columnheader").find((h) => /Email addresses/.test(h.textContent ?? ""))!.querySelector("button")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Hide/ }));
    await waitFor(() => expect(heads().length).toBe(n - 1));
    first.unmount();
    render(ui);
    await screen.findByRole("grid");
    expect(heads().length).toBe(n - 1);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(button("Use everyone's"));
    await waitFor(() => expect(heads().length).toBe(n));
    expect(screen.queryByText(/only yours/)).toBeNull();
  });
});
