/* The hooks: what re-renders, and what doesn't. */
import { memo } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Id, Row } from "../../../supabase/functions/_shared/crm/types";
import { ToastProvider } from "../../components/Toast";
import type { Crm } from "../contracts";
import { CrmError } from "./backend";
import type { Closing } from "./closing";
import { createDemoBackend } from "./demoBackend";
import { CrmProvider, useCrm, useEntriesOf, useRecord, useRecordNames, useRow, useRows, useSide, useWrong } from "./store";
import { makeTestCrm } from "./testkit";

const tick = (ms = 0) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

describe("useRows", () => {
  it("re-renders one row when one cell changes, not the table's other rows", async () => {
    const t = makeTestCrm(), a = t.attr("companies", "description"), count = new Map<Id, number>();
    const Line = memo(({ row }: { row: Row }) => { count.set(row.record.id, (count.get(row.record.id) ?? 0) + 1); return <li>{row.record.name}: {String(row.record.values[a.id] ?? "")}</li>; });
    const Table = () => { const { rows } = useRows({ objectId: t.object("companies").id }); return <ul>{rows.map((r) => <Line key={r.record.id} row={r} />)}</ul>; };
    render(<Table />, { wrapper: t.Wrapper });
    await screen.findByText(/^Castleford Homes/);
    const c = t.record("Castleford Homes"), before = new Map(count);
    await act(async () => { await t.engine().act.setValue({ record: c, entry: null }, a.id, "Edited"); });
    await tick(5);
    expect(screen.getByText("Castleford Homes: Edited")).toBeTruthy();
    const again = [...count].filter(([id, n]) => n !== before.get(id)).map(([id]) => id);
    expect(again).toEqual([c.id]);
    expect(count.get(c.id)! - before.get(c.id)!).toBeLessThanOrEqual(2); // the change, then the server's own version of it
  });

  it("says when rows couldn't load, and retry() loads them", async () => {
    const t = makeTestCrm();
    t.backend.failNext("records");
    const Table = () => { const { rows, state, retry } = useRows({ objectId: t.object("companies").id }); return <button onClick={retry}>{state} {rows.length}</button>; };
    render(<Table />, { wrapper: t.Wrapper });
    await screen.findByText("error 0");
    fireEvent.click(screen.getByRole("button"));
    await screen.findByText("ready 60");
  });
});

describe("useRow and useRecord", () => {
  it("re-render for their own record only", async () => {
    const t = makeTestCrm(), a = t.attr("companies", "description"), c = t.record("Castleford Homes"), other = [...t.backend.space.records.values()].find((r) => r.objectId === c.objectId && r.id !== c.id)!;
    let rows = 0, recs = 0;
    const One = () => { rows++; const r = useRow({ objectId: c.objectId }, c.id); return <p>row {String(r?.record.values[a.id] ?? "")}</p>; };
    const Rec = () => { recs++; const { record } = useRecord(c.id); return <p>record {String(record?.values[a.id] ?? "")}</p>; };
    render(<><One /><Rec /></>, { wrapper: t.Wrapper });
    await waitFor(() => expect(t.engine().peek(c.id)).toBeDefined());
    await tick(5);
    const was = [rows, recs];
    await act(async () => { await t.engine().act.saveRecords(c.objectId, [{ id: other.id, values: { [a.id]: "Neighbour" } }]); });
    expect([rows, recs]).toEqual(was);
    await act(async () => { await t.engine().act.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: "Here" } }]); });
    expect(screen.getByText("row Here") && screen.getByText("record Here")).toBeTruthy();
  });

  it("a record that isn't there is an error, not an endless wait", async () => {
    const t = makeTestCrm();
    const Rec = () => <p>{useRecord("00000000-0000-4000-a000-000000000000").state}</p>;
    render(<Rec />, { wrapper: t.Wrapper });
    await screen.findByText("error");
  });
});

describe("useRecordNames", () => {
  it("fetches what's missing in one go", async () => {
    const t = makeTestCrm(), ids = [...t.backend.space.records.values()].slice(0, 40).map((r) => r.id), spy = vi.spyOn(t.backend, "recordsById");
    const Names = ({ of }: { of: Id[] }) => { const m = useRecordNames(of); return <p>{of.filter((id) => m.has(id)).length} of {of.length}</p>; };
    render(<><Names of={ids.slice(0, 25)} /><Names of={ids.slice(20)} /></>, { wrapper: t.Wrapper });
    await screen.findByText("25 of 25");
    await screen.findByText("20 of 20");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("useEntriesOf", () => {
  it("follows a record in and out of lists", async () => {
    const t = makeTestCrm(), l = [...t.backend.space.lists.values()][0]!, inside = new Set([...t.backend.space.entries.values()].filter((e) => e.listId === l.id).map((e) => e.recordId));
    const r = [...t.backend.space.records.values()].find((x) => x.objectId === l.objectId && !inside.has(x.id) && ![...t.backend.space.entries.values()].some((e) => e.recordId === x.id))!;
    const In = () => { const { entries, state } = useEntriesOf(r.id); return <p>{state} {entries.length}</p>; };
    render(<In />, { wrapper: t.Wrapper });
    await screen.findByText("ready 0");
    await act(async () => { await t.engine().act.saveEntries(l.id, [{ recordId: r.id }]); });
    await screen.findByText("ready 1");
  });
});

describe("useSide", () => {
  it("shares one load between everyone using a key, and set() shows at once", async () => {
    const t = makeTestCrm(), c = t.record("Castleford Homes"), load = vi.fn((b: typeof t.backend) => b.comments(c.id));
    const Side = ({ n }: { n: number }) => {
      const { data, set } = useSide(`comments:${c.id}`, load as never, { recordId: c.id, what: "comments" }) as { data: unknown[] | undefined; set(fn: (d: unknown[] | undefined) => unknown[]): void };
      return <button onClick={() => set((d) => [...(d ?? []), {}])}>{n}: {data ? data.length : "…"}</button>;
    };
    render(<><Side n={1} /><Side n={2} /></>, { wrapper: t.Wrapper });
    const start = (await t.backend.comments(c.id)).length;
    await screen.findByText(`1: ${start}`);
    expect(load).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(`1: ${start}`));
    expect(screen.getByText(`2: ${start + 1}`)).toBeTruthy();
  });
  it("isn't asked again because what it read itself was new here: only a change does that", async () => {
    const t = makeTestCrm(), c = t.record("Castleford Homes"), load = vi.fn((b: typeof t.backend) => b.search("", { objectIds: [c.objectId], limit: 10 }));
    const Side = () => <p>{(useSide("latest", load as never, { what: "changes" }) as { data: unknown[] | undefined }).data?.length ?? "…"}</p>;
    render(<Side />, { wrapper: t.Wrapper });
    await screen.findByText("10");
    await tick(200);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => { await t.engine().act.saveRecords(c.objectId, [{ id: c.id, values: { [t.attr("companies", "description").id]: "Edited" } }], { quiet: true }); });
    await tick(200);
    expect(load.mock.calls.length).toBeGreaterThan(1);
  });
});

describe("useWrong: what went wrong, for as long as it's so", () => {
  const SAID = "Northwind Studio doesn’t have the CRM any more.";
  /** a page with one of each shape the CRM's forms keep, and the moment the team is open again */
  function page(start: unknown, instead?: string) {
    let open = (_: string) => {}, now: unknown, set = (_: unknown) => {}; const backend = createDemoBackend({ quiet: true });
    const closing = { shut: () => null, refused: async (e: CrmError) => e, empty: async () => null, stays: async () => false, closed: async () => false, lost: () => {}, reopened: (f: (said: string) => void) => { const was = open; open = (s) => { was(s); f(s); }; return () => {}; } } satisfies Closing;
    const P = () => { const [w, s] = useWrong<unknown>(null, instead); now = w; set = s; return null; };
    render(<ToastProvider><CrmProvider workspaceId="ws-foundrise" backend={backend} boot={backend.bootSync("ws-foundrise")} closing={closing}><P /></CrmProvider></ToastProvider>); act(() => set(start)); act(() => open(SAID)); return now;
  }
  it("goes once the team is open again, and whatever else was said stays", () => {
    const pages = [{ n: 1 }, { n: 2 }];
    for (const [was, then] of [[SAID, null], ["Give it a name.", "Give it a name."], [`Nell was added, but not to Buyers. ${SAID}`, "Nell was added, but not to Buyers."], [{ a: SAID, b: "Needs a number." }, { b: "Needs a number." }],
      [{ text: SAID, recordId: "r" }, null], [{ text: `Nell was added, but not to Buyers. ${SAID}`, recordId: "r" }, { text: "Nell was added, but not to Buyers.", recordId: "r" }], [null, null]] as const) { expect(page(was)).toEqual(then); cleanup(); }
    const kept = { key: "x", items: pages, error: null }; expect(page(kept)).toBe(kept);
  });
  it("…and where something didn't load it says that instead, or it would seem to be on its way", () => {
    expect(page(SAID, "That didn’t load. Try again.")).toBe("That didn’t load. Try again."); cleanup();
    expect(page({ state: "error", items: [{ error: SAID }], error: SAID }, "That didn’t load. Try again.")).toEqual({ state: "error", items: [{ error: "That didn’t load. Try again." }], error: "That didn’t load. Try again." });
  });
  it("outside the CRM it's an ordinary state", () => { const P = () => { const [w, s] = useWrong(); return <button onClick={() => s("No")}>{w ?? "Fine"}</button>; }; render(<P />); fireEvent.click(screen.getByText("Fine")); expect(screen.getByText("No")).toBeInTheDocument(); });
});

describe("CrmProvider", () => {
  it("shows the workspace once it has loaded", async () => {
    const backend = createDemoBackend({ quiet: true }), Name = () => <p>{useCrm().objects.length} objects</p>;
    render(<ToastProvider><CrmProvider workspaceId="ws-foundrise" backend={backend} loading={<p>Hold on</p>}><Name /></CrmProvider></ToastProvider>);
    expect(screen.getByText("Hold on")).toBeTruthy();
    await screen.findByText("5 objects");
  });

  it("says why it couldn't, and tries again", async () => {
    const backend = createDemoBackend({ quiet: true });
    backend.failNext("boot", new CrmError("NOT_READY", "The database update needs to be run first."));
    render(<ToastProvider><CrmProvider workspaceId="ws-foundrise" backend={backend}><p>In</p></CrmProvider></ToastProvider>);
    await screen.findByText("The database update needs to be run first.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("In");
  });

  it("a delete still behind its Undo gets there when the tab closes, though the toast hears of it first", async () => {
    // as in the app: the toasts are there from the start, the CRM once it has loaded
    const { backend, object, workspaceId } = makeTestCrm(), boot = backend.bootSync(workspaceId), sent = vi.fn();
    backend.deleteOnLeave = sent;
    let crm: Crm | null = null;
    function Probe() { crm = useCrm(); return null; }
    const App = ({ ready }: { ready: boolean }) => <ToastProvider>{ready && <CrmProvider workspaceId={workspaceId} backend={backend} boot={boot}><Probe /></CrmProvider>}</ToastProvider>;
    const page = render(<App ready={false} />);
    page.rerender(<App ready />);
    const c = (await backend.records(object("companies").id))[0]!, gate = backend.hold("deleteRecords");
    await act(async () => { await crm!.act.deleteRecords([c.id]); });
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(sent).toHaveBeenCalledWith("record", null, [c.id]);
    expect(localStorage.getItem(`kanbo-crm-deletes:${workspaceId}:${boot.me.id}`)).toContain(c.id);
    gate.release();
    page.unmount();
    localStorage.clear();
  });
  it("deletes with an Undo toast people can press", async () => {
    const t = makeTestCrm(), c = t.record("Castleford Homes");
    const Rec = () => { const crm = useCrm(), { record } = useRecord(c.id); return <button onClick={() => void crm.act.deleteRecords([c.id])}>{record?.name ?? "gone"}</button>; };
    render(<Rec />, { wrapper: t.Wrapper });
    fireEvent.click(await screen.findByRole("button", { name: "Castleford Homes" }));
    await screen.findByText("gone");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("button", { name: "Castleford Homes" });
    await t.flush();
    expect(t.record("Castleford Homes").id).toBe(c.id);
  });
});
