import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CrmNotice, CrmRecord, Source } from "../../../../supabase/functions/_shared/crm/types";
import { makeTestCrm, type TestCrm, type TestCrmOptions } from "../../data/testkit";
import { resetSafety } from "../../../lib/safety";
import { CrmError } from "../../data/backend";
import { noteRecent } from "../../shell/prefs";
import { HomePage } from "./HomePage";
import { NotificationsPage } from "./NotificationsPage";
import { placeOf, safeLink } from "./notices";

const ov = vi.hoisted(() => ({ createRecord: vi.fn(), newTask: vi.fn(), newNote: vi.fn(), celebrate: vi.fn(), openShortcuts: vi.fn(), openMeeting: vi.fn() }));
vi.mock("../../shell/overlays", () => ({ useOverlays: () => ov }));

let crm: TestCrm;
function show(page: "home" | "notifications", opts?: TestCrmOptions, before?: (c: TestCrm) => void) {
  window.history.replaceState({}, "", page === "home" ? "/crm" : "/crm/notifications");
  crm = makeTestCrm(opts);
  before?.(crm);
  return render(page === "home" ? <HomePage route={{ page }} /> : <NotificationsPage route={{ page }} />, { wrapper: crm.Wrapper });
}
/** the task a tick is on */
const titleOf = (tick: HTMLElement) => tick.closest("li")!.querySelector(".kcr-task-t")!.textContent!;
const tickOf = (title: string) => screen.getAllByRole("checkbox").find((x) => titleOf(x) === title);
const part = (name: RegExp) => screen.findByRole("region", { name });

beforeEach(() => { localStorage.clear(); Object.values(ov).forEach((f) => f.mockReset()); });
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe("Home", () => {
  it("has what's due, who's next and which deals want a look", async () => {
    show("home");
    const tasks = await part(/^Tasks due/);
    const ticks = await within(tasks).findAllByRole("checkbox");
    expect(ticks.length).toBeGreaterThan(0);
    const meetings = await part(/^Next meetings/);
    await waitFor(() => expect(within(meetings).getAllByRole("listitem").length).toBeGreaterThan(0));
    const deals = await part(/^Deals that need a look/);
    await waitFor(() => expect(deals.textContent).toMatch(/for \d+ days, target \d+|Quiet for \d+ days/));
  });

  it("greets by name, and somebody who hasn't said theirs yet without their address", async () => {
    const { unmount } = show("home");
    expect(await screen.findByRole("heading", { name: /^Good \w+, \w+$/ })).toBeInTheDocument(); unmount();
    show("home", undefined, (c) => { const real = c.backend.boot.bind(c.backend); vi.spyOn(c.backend, "boot").mockImplementation(async (w) => { const b = await real(w); return { ...b, me: { ...b.me, name: "nia@solbergstudio.co" } }; }); });
    await crm.engine().reloadModel();
    expect(await screen.findByRole("heading", { name: /^Good \w+$/ })).toBeInTheDocument();
  });

  it("ticks a task off at once, saves it, and Undo brings it back", async () => {
    show("home");
    const save = vi.spyOn(crm.backend, "saveTask");
    const [tick] = await within(await part(/^Tasks due/)).findAllByRole("checkbox"), task = titleOf(tick);
    fireEvent.click(tick);
    expect(tickOf(task)).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ done: true })));
    fireEvent.click(await screen.findByRole("button", { name: /^Undo/ }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ done: false })));
    await waitFor(() => expect(tickOf(task)).toHaveAttribute("aria-checked", "false"));
  });

  it("puts the tick back when it couldn't be saved", async () => {
    show("home");
    const [tick] = await within(await part(/^Tasks due/)).findAllByRole("checkbox"), task = titleOf(tick);
    vi.spyOn(crm.backend, "saveTask").mockRejectedValue(new CrmError("UNKNOWN", "That didn't save."));
    fireEvent.click(tick);
    await screen.findByText("That didn't save.");
    await waitFor(() => expect(tickOf(task)).toHaveAttribute("aria-checked", "false"));
  });

  it("a task can be renamed where it is", async () => {
    show("home");
    const save = vi.spyOn(crm.backend, "saveTask"), tasks = await part(/^Tasks due/);
    const task = titleOf((await within(tasks).findAllByRole("checkbox"))[0]);
    fireEvent.click(within(tasks).getByRole("button", { name: task }));
    const box = within(tasks).getByRole("textbox", { name: "Task" });
    fireEvent.change(box, { target: { value: "Ring them instead" } });
    fireEvent.blur(box);
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "Ring them instead" })));
  });

  it("offers Retry for the part that didn't load, and leaves the rest alone", async () => {
    let fail = true;
    show("home", undefined, (c) => {
      const real = c.backend.tasks.bind(c.backend);
      vi.spyOn(c.backend, "tasks").mockImplementation((q) => (fail ? Promise.reject(new CrmError("UNKNOWN", "no")) : real(q)));
    });
    const tasks = await part(/^Tasks due/);
    const again = await within(tasks).findByRole("button", { name: "Try again" });
    fail = false;
    fireEvent.click(again);
    expect((await within(tasks).findAllByRole("checkbox")).length).toBeGreaterThan(0);
  });

  it("shows the most pressing tasks and counts the rest, saying how many of those are overdue", async () => {
    show("home", undefined, (c) => {
      const real = c.backend.tasks.bind(c.backend), day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
      vi.spyOn(c.backend, "tasks").mockImplementation(async (q) => {
        const [one] = await real({});
        return q?.mine ? Array.from({ length: 20 }, (_, i) => ({ ...one, id: `t${i}`, title: `Task ${i}`, done: false, dueDate: i < 10 ? day(-3) : day(3) })) : real(q);
      });
    });
    const tasks = await part(/^Tasks due/);
    expect(await within(tasks).findAllByRole("checkbox")).toHaveLength(8);
    expect(within(tasks).getByRole("link", { name: "12 more, 2 overdue" })).toBeInTheDocument();
  });

  it("says nothing about how long a deal has been in its stage until that's known", async () => {
    let release!: () => void, asked = false;
    const held = new Promise<void>((ok) => { release = ok; });
    show("home", undefined, (c) => {
      const real = c.backend.changes.bind(c.backend);
      vi.spyOn(c.backend, "changes").mockImplementation(async (q) => { if (q.attributeId) { asked = true; await held; } return real(q); });
    });
    const deals = await part(/^Deals that need a look/);
    await waitFor(() => expect(asked).toBe(true));
    expect(within(deals).getByRole("status", { name: "Loading deals" })).toBeInTheDocument();
    expect(deals.textContent).not.toMatch(/\d+ days|is moving/);
    release();
    // the right number, from its history: not the days since the deal was made
    const stage = crm.attr("deals", "stage"), changes = await crm.backend.changes({ objectId: crm.object("deals").id, attributeId: stage.id, limit: 1000 });
    const deal = crm.record("New homes launch campaign"), at = changes.filter((x) => x.recordId === deal.id).map((x) => x.at).sort().pop()!;
    const days = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
    expect(days(at)).not.toBe(days(deal.createdAt));
    await waitFor(() => expect(deals.textContent).toContain(`In progress for ${days(at)} days`));
  });

  it("shows the meetings they're going to, whoever's calendar those came from, and everyone's on request", async () => {
    show("home", undefined, (c) => {
      const real = c.backend.interactions.bind(c.backend), me = c.backend.bootSync(c.workspaceId).members.find((m) => m.role !== "guest")!;
      vi.spyOn(c.backend, "interactions").mockImplementation(async (q) => {
        const [one] = await real({ kinds: ["meeting"], limit: 1 }), soon = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
        const meeting = (id: string, hours: number, title: string | null, participants: { email: string; name: string }[]) => ({ ...one, id, at: soon(hours), endsAt: soon(hours + 1), title, userId: "someone-else", participants, recordIds: [] });
        return q.kinds?.includes("meeting") ? [
          meeting("m2", 3, "Theirs only", [{ email: "guest@out.example", name: "Gail Guest" }]),
          meeting("m1", 2, null, [{ email: me.email.toUpperCase(), name: me.name }, { email: "ann@out.example", name: "Ann Other" }]),
        ] : real(q);
      });
    });
    const box = await part(/^Next meetings/);
    await within(box).findByText("Ann Other");
    expect(within(box).getByText("Meeting")).toBeInTheDocument();        // theirs: only its title isn't shared
    expect(within(box).queryByText("Theirs only")).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "Everyone's" }));
    expect(within(box).getAllByRole("listitem").map((x) => x.textContent)).toEqual([expect.stringContaining("Ann Other"), expect.stringContaining("Theirs only")]);
  });

  it("lists what they opened last", async () => {
    show("home");
    const company = (await crm.backend.records(crm.object("companies").id))[0];
    noteRecent(crm.workspaceId, crm.engine().crm().me.id, company.id);
    const link = await within(await part(/^Recently viewed/)).findByRole("link", { name: new RegExp(company.name) });
    expect(link).toHaveAttribute("href", `/crm/o/companies/${company.id}`);
  });

  it("on day one, says what to do first; hidden for good when put away", async () => {
    const { unmount } = show("home", { data: "empty" });
    const steps = await part(/^Get started/);
    fireEvent.click(within(steps).getByRole("button", { name: "Add a company" }));
    expect(ov.createRecord).toHaveBeenCalledWith({ objectId: crm.object("companies").id });
    expect(within(steps).getByRole("button", { name: "Import a file" })).toBeInTheDocument();
    fireEvent.click(within(steps).getByRole("button", { name: "Hide these steps" }));
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
    unmount();
    show("home", { data: "empty" });
    await part(/^Tasks due/);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
  });

  it("the first steps come back with Undo, and each ticks itself as its thing happens, whoever does it", async () => {
    show("home", { data: "empty" });
    fireEvent.click(within(await part(/^Get started/)).getByRole("button", { name: "Hide these steps" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Undo/ }));
    const steps = await part(/^Get started/);
    expect(within(steps).queryByText(/^Add a company, done|Add a company$/, { selector: "b" })?.textContent).toBe("Add a company");
    // not by Home's own button: as someone else's would arrive
    const o = crm.object("companies"), name = crm.attr("companies", "name");
    const { saved } = await crm.backend.saveRecords(o.id, [{ values: { [name.id]: "Acme Ltd" } }]);
    crm.backend.emitLive({ type: "records", objectId: o.id, upserted: saved, deleted: [] });
    await waitFor(() => expect(within(steps).getByText("Add a company", { selector: "b" }).textContent).toBe("Add a company, done"));
    expect(within(steps).queryByRole("button", { name: "Add a company" })).toBeNull();
  });

  it("a person typed in by hand isn't their contacts: importing them stays on offer until they've come in from somewhere, or there are ten", async () => {
    const title = async () => within(await part(/^Get started/)).getByText(/^Bring in your contacts/, { selector: "b" }).textContent;
    const person = (c: TestCrm, i: number, createdSource: Source): CrmRecord => ({ id: `p${i}`, workspaceId: c.workspaceId, objectId: c.object("people").id, name: `Ann ${i}`, values: {}, comms: null, logoUrl: null, createdAt: new Date().toISOString(), createdBy: null, createdSource, updatedAt: new Date().toISOString() });
    const put = (rs: (c: TestCrm) => CrmRecord[]) => (c: TestCrm) => { for (const r of rs(c)) c.backend.space.records.set(r.id, r); };
    show("home", { data: "empty" });
    expect(await title()).toBe("Bring in your contacts");
    // it follows what happens: the first one, typed, then one from a file
    const arrives = (r: CrmRecord) => { put(() => [r])(crm); crm.backend.emitLive({ type: "records", objectId: r.objectId, upserted: [r], deleted: [] }); };
    arrives(person(crm, 1, "person"));
    await part(/^Deals that need a look/);                               // no longer day one
    expect(await title()).toBe("Bring in your contacts");
    expect(screen.getByRole("button", { name: "Import a file" })).toBeInTheDocument();
    arrives(person(crm, 2, "import"));
    await waitFor(async () => expect(await title()).toBe("Bring in your contacts, done"));
    // …and it's the same when they come back to it
    for (const [n, source, done] of [[3, "person", false], [10, "person", true], [1, "email", true]] as [number, Source, boolean][]) {
      cleanup();
      show("home", { data: "empty" }, put((c) => Array.from({ length: n }, (_, i) => person(c, i, source))));
      expect(await title()).toBe(`Bring in your contacts${done ? ", done" : ""}`);
    }
  });

  it("a first deal only needs its name: it starts at the first stage, and is theirs", async () => {
    show("home", { data: "empty" });
    fireEvent.click(within(await part(/^Get started/)).getByRole("button", { name: "Add a deal" }));
    const stage = crm.attr("deals", "stage"), owner = crm.attr("deals", "owner");
    const { objectId, values } = ov.createRecord.mock.lastCall![0] as { objectId: string; values: Record<string, unknown> };
    expect(objectId).toBe(crm.object("deals").id);
    // (what the workspace starts new deals with is left to the form)
    expect(values[stage.id] ?? stage.defaultValue).toBe(stage.config.options![0].id);
    expect(values[owner.id] ?? owner.defaultValue).toEqual(owner.defaultValue ?? crm.engine().crm().me.id);
  });

  it("a part can be hidden, stays hidden, and comes back", async () => {
    const { unmount } = show("home");
    await part(/^Tasks due/);
    const pick = async (name: string) => { fireEvent.click(screen.getByRole("button", { name: "What's on Home" })); fireEvent.click(await screen.findByRole("menuitemcheckbox", { name })); };
    await pick("Tasks due");
    expect(screen.queryByRole("region", { name: /^Tasks due/ })).toBeNull();
    unmount();
    show("home");
    await part(/^Next meetings/);
    expect(screen.queryByRole("region", { name: /^Tasks due/ })).toBeNull();
    await pick("Tasks due");
    expect(await part(/^Tasks due/)).toBeInTheDocument();
  });

  it("the latest activity goes further back when asked, and can be only theirs", async () => {
    show("home");
    const box = await part(/^Latest activity/);
    await waitFor(() => expect(within(box).getAllByRole("listitem")).toHaveLength(8));
    fireEvent.click(within(box).getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(within(box).getAllByRole("listitem").length).toBeGreaterThan(8));
    expect(within(box).getByText("To Naomi Greaves")).toBeInTheDocument();       // Maya's email
    fireEvent.click(within(box).getByRole("button", { name: "Mine" }));
    await waitFor(() => expect(within(box).queryByText("To Naomi Greaves")).toBeNull());
    expect(within(box).getAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("says who an email was with as the CRM has them, whichever of its records they are; else the name on it, else the address", async () => {
    show("home", undefined, (c) => {
      const real = c.backend.interactions.bind(c.backend), people = [...c.backend.space.records.values()].filter((r) => r.objectId === c.object("people").id && (r.values[c.attr("people", "email_addresses").id] as string[] | undefined)?.length);
      const company = [...c.backend.space.records.values()].find((r) => r.objectId === c.object("companies").id)!, address = (r: CrmRecord) => (r.values[c.attr("people", "email_addresses").id] as string[])[0];
      vi.spyOn(c.backend, "interactions").mockImplementation(async (q) => {
        if (q.kinds) return real(q);
        const [one] = (await real({ kinds: ["email"], limit: 1 })), sent = (id: string, name: string, email: string, recordIds: string[]) => ({ ...one, id, threadId: id, at: new Date(Date.now() - 60_000).toISOString(), title: `About ${id}`, direction: "out" as const, userId: c.backend.space.me.id, participants: [{ email: c.backend.space.me.email, name: "" }, { email, name }], recordIds });
        return [sent("one", "", address(people[0]).toUpperCase(), [company.id, people[0].id]), sent("two", "Bob Unknown", "bob@out.example", [company.id]), sent("three", "", "nobody@out.example", [company.id]), sent("four", "An old name", address(people[1]), [people[1].id])];
      });
    });
    const box = await part(/^Latest activity/), names = [...crm.backend.space.records.values()].filter((r) => r.objectId === crm.object("people").id && (r.values[crm.attr("people", "email_addresses").id] as string[] | undefined)?.length).map((r) => r.name);
    const line = (id: string) => within(box).getByText(`About ${id}`).closest("li")!.textContent;
    await within(box).findByText("About one");
    await waitFor(() => expect(line("one")).toContain(`To ${names[0]}`));
    expect([line("two"), line("three")]).toEqual([expect.stringContaining("To Bob Unknown"), expect.stringContaining("To nobody@out.example")]);
    await waitFor(() => expect(line("four")).toContain(`To ${names[1]}`));
  });

  it("nobody well under way sees the first steps", async () => {
    show("home");
    await part(/^Latest activity/);
    await within(await part(/^Tasks due/)).findAllByRole("checkbox");
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
  });

  it("says when Google wants a mailbox signing in to again, with the way to do it: in the first steps, and once they've gone", async () => {
    const lost = "Kanbo lost its connection to this mailbox. Connect it again in Mail, then carry on.";
    const cut = (c: TestCrm) => {
      const real = c.backend.boot.bind(c.backend), mine = makeTestCrm().backend.bootSync(c.workspaceId).mailboxes.find((m) => m.userId === c.backend.space.me.id && m.enabled)!;
      vi.spyOn(c.backend, "boot").mockImplementation(async (w) => ({ ...(await real(w)), mailboxes: [{ ...mine, error: lost }] }));
      vi.spyOn(c.backend, "syncMailbox").mockRejectedValue(new CrmError("UNKNOWN", lost));
    };
    const again = () => screen.findAllByRole("button", { name: "Connect again" }), words = /^Kanbo lost its connection to daniel@foundrise\.example, so no new email is coming in from it\.$/;
    const { unmount } = show("home", { data: "empty" }, cut); await act(() => crm.engine().reloadModel());
    const steps = await part(/^Get started/);
    expect(await within(steps).findByRole("button", { name: "Connect again" })).toBeInTheDocument(); expect(await again()).toHaveLength(1); expect(screen.queryByText(words)).toBeNull();
    fireEvent.click(within(steps).getByRole("button", { name: "Hide these steps" }));
    expect(await screen.findByText(words)).toBeInTheDocument(); expect(await again()).toHaveLength(1); unmount();
    // well under way, when there are no first steps at all: all of them done, and never put away. (Not before that's known: it'd move into the steps)
    let known!: () => void; const wait = new Promise<void>((r) => { known = r; }); localStorage.clear();
    show("home", undefined, (c) => { cut(c); const real = c.backend.changes.bind(c.backend); vi.spyOn(c.backend, "changes").mockImplementation(async (q) => { await wait; return real(q); }); }); await act(() => crm.engine().reloadModel());
    await part(/^Next meetings/); expect(screen.queryByText(words)).toBeNull(); known();
    expect(await screen.findByText(words)).toBeInTheDocument(); expect(await again()).toHaveLength(1);
  });

  it("a meeting opens itself, and notes for it are kept with it and whoever it's with", async () => {
    show("home");
    const box = await part(/^Next meetings/);
    const [take] = await within(box).findAllByRole("button", { name: /^Take notes for/ });
    const title = take.getAttribute("aria-label")!.replace("Take notes for ", "");
    fireEvent.click(within(box).getAllByRole("button", { name: title })[0]);
    const [[id]] = ov.openMeeting.mock.calls;
    const meeting = crm.backend.space.interactions.get(id)!;
    expect(meeting).toMatchObject({ kind: "meeting", title });
    fireEvent.click(take);
    const { interactionId, recordId, linkedIds, title: named } = ov.newNote.mock.lastCall![0] as { interactionId: string; recordId: string; linkedIds: string[]; title: string };
    expect(interactionId).toBe(id);
    // named after the meeting, as "Write a note" in the meeting names it, so the first words go in the note
    expect(named).toBe(title);
    expect([recordId, ...linkedIds].sort()).toEqual([...meeting.recordIds].sort());
  });

  it("one about to start has its video link at hand, and only a safe one", async () => {
    show("home", undefined, (c) => {
      const real = c.backend.interactions.bind(c.backend), me = c.backend.space.me;
      vi.spyOn(c.backend, "interactions").mockImplementation(async (q) => {
        const [one] = await real({ kinds: ["meeting"], limit: 1 });
        const m = (id: string, mins: number, joinUrl: string | null) => ({ ...one, id, title: id, at: new Date(Date.now() + mins * 60_000).toISOString(), endsAt: new Date(Date.now() + (mins + 30) * 60_000).toISOString(), userId: me.id, recordIds: [], joinUrl });
        return q.kinds?.includes("meeting") ? [m("Later", 200, "https://meet.example/later"), m("Bad", 6, "javascript:alert(1)"), m("Soon", 5, "https://meet.example/soon")] : real(q);
      });
    });
    const box = await part(/^Next meetings/);
    expect(await within(box).findByRole("link", { name: "Join Soon" })).toHaveAttribute("href", "https://meet.example/soon");
    expect(within(box).getAllByRole("link", { name: /^Join/ })).toHaveLength(1);
  });

  it("an answer given on Home stays to say what it was", async () => {
    show("home", undefined, ask);
    const news = await part(/^New for you/);
    fireEvent.click(await within(news).findByRole("button", { name: "Allow" }));
    expect(await within(news).findByText("Shared with Theo")).toBeInTheDocument();
  });
});

/** Theo asks to read an email of theirs; a workflow waits on a choice. */
function ask(c: TestCrm) {
  const s = c.backend.space, me = s.me.id, theo = s.members.find((m) => m.id !== me)!;
  theo.name = "Theo Marsh";
  const email = [...s.interactions.values()].find((i) => i.kind === "email" && i.userId === me)!;
  const base = { workspaceId: c.workspaceId, userId: me, body: "", readAt: null, createdAt: new Date().toISOString() };
  s.notices.set("asks", { ...base, id: "asks", kind: "email_request", title: "Theo asked to read an email", link: "/crm/emails", actor: theo.id, action: { kind: "email_access", interactionId: email.id, userId: theo.id, state: "open" } });
  s.notices.set("choose", { ...base, id: "choose", kind: "workflow", title: "Discount over 20%", link: "/crm/workflows", actor: null, action: { kind: "approval", runId: "run", blockId: "b", question: "Approve it?", choices: [{ id: "yes", label: "Approve" }, { id: "no", label: "Turn down" }], state: "open" } });
}
describe("notifications from somebody you've blocked since", () => {
  it("say that they wrote, not what", async () => {
    show("notifications", undefined, (c) => {
      const s = c.backend.space, base = { workspaceId: c.workspaceId, userId: s.me.id, readAt: null, createdAt: new Date().toISOString(), action: null, link: "/crm" };
      s.notices.set("m1", { ...base, id: "m1", kind: "mention", title: "Theo mentioned you on Castleford Homes", body: "You never read these", actor: "theo" } as unknown as CrmNotice);
      s.notices.set("m2", { ...base, id: "m2", kind: "mention", title: "Bea mentioned you on Castleford Homes", body: "Lovely news", actor: "bea" } as unknown as CrmNotice);
    });
    expect(await screen.findByText("You never read these")).toBeInTheDocument();
    act(() => resetSafety({ blocked: new Set(["theo"]) }));
    try {
      expect(screen.queryByText("You never read these")).toBeNull();
      expect(screen.getByText("Lovely news")).toBeInTheDocument();
    } finally { act(() => resetSafety()); }
  });
});

const rowOf = (text: string | RegExp) => screen.getByText(text, { selector: ".kcs-row-title" }).closest<HTMLElement>("[data-notice]")!;

describe("what a notification asks", () => {
  it("Allow shares the email and says with whom; the notification leads to that very email", async () => {
    show("notifications", undefined, ask);
    const row = (await screen.findByText(/Theo asked/)).closest<HTMLElement>("[data-notice]")!, a = crm.backend.space.notices.get("asks")!.action as { interactionId: string; userId: string };
    expect(row.querySelector("a")).toHaveAttribute("href", `/crm/emails?open=${a.interactionId}`);
    fireEvent.click(within(row).getByRole("button", { name: "Allow" }));
    expect(await within(rowOf(/Theo asked/)).findByText("Shared with Theo")).toBeInTheDocument();
    expect(crm.backend.space.interactions.get(a.interactionId)!.shareWith).toContain(a.userId);
    expect(within(rowOf(/Theo asked/)).queryByRole("button", { name: "Decline" })).toBeNull();
  });

  it("Decline shares nothing", async () => {
    show("notifications", undefined, ask);
    await screen.findByText(/Theo asked/);
    fireEvent.click(within(rowOf(/Theo asked/)).getByRole("button", { name: "Decline" }));
    expect(await screen.findByText("Declined")).toBeInTheDocument();
    const a = crm.backend.space.notices.get("asks")!.action as { interactionId: string; userId: string };
    expect(crm.backend.space.interactions.get(a.interactionId)!.shareWith ?? []).not.toContain(a.userId);
  });

  it("an approval is chosen by its own buttons; one that couldn't be sent can be tried again", async () => {
    show("notifications", undefined, ask);
    await screen.findByText("Discount over 20%");
    const send = vi.spyOn(crm.backend, "answerNotice").mockRejectedValueOnce(new CrmError("UNKNOWN", "That didn't go through."))
      .mockImplementation(async (n, w) => ({ ...n, readAt: "2031-01-01T00:00:00.000Z", action: { ...n.action!, state: "answered", by: crm.backend.space.me.id, choice: w } as CrmNotice["action"] }));
    const row = () => within(rowOf("Discount over 20%"));
    expect(row().getByText("Approve it?")).toBeInTheDocument();
    fireEvent.click(row().getByRole("button", { name: "Approve" }));
    await screen.findByText("That didn't go through.");
    await waitFor(() => expect(row().getByRole("button", { name: "Approve" })).toBeEnabled());
    fireEvent.click(row().getByRole("button", { name: "Approve" }));
    expect(await row().findByText("You chose Approve")).toBeInTheDocument();
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ id: "choose" }), "yes");
  });

  it("everyone who was asked sees who chose what, or that nobody did", async () => {
    show("notifications", undefined, (c) => {
      ask(c);
      const s = c.backend.space, n = s.notices.get("choose")!, theo = s.members.find((m) => m.name === "Theo Vance")!;
      s.notices.set("choose", { ...n, action: { ...n.action!, state: "answered", by: theo.id, choice: "no" } as CrmNotice["action"] });
      s.notices.set("late", { ...n, id: "late", title: "Nobody got to it", action: { ...n.action!, state: "expired" } as CrmNotice["action"] });
      s.notices.set("off", { ...n, id: "off", title: "The run was stopped", action: { ...n.action!, state: "cancelled" } as CrmNotice["action"] });
    });
    expect(await screen.findByText("Theo chose Turn down")).toBeInTheDocument();
    expect(within(rowOf("Nobody got to it")).getByText("Nobody answered in time")).toBeInTheDocument();
    expect(within(rowOf("The run was stopped")).getByText("No longer needed")).toBeInTheDocument();
    expect(within(rowOf("Discount over 20%")).queryByRole("button", { name: "Approve" })).toBeNull();
  });
});

describe("tidying notifications", () => {
  const page = async () => { show("notifications"); await screen.findAllByRole("link"); return [...document.querySelectorAll<HTMLElement>("[data-notice]")]; };
  const key = (k: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k });

  it("one read by mistake goes back to unread, and the count with it", async () => {
    const rows = await page(), before = crm.engine().crm().unread, row = rows.find((r) => r.dataset.unread)!;
    fireEvent.click(within(row).getByRole("button", { name: "Mark as read" }));
    await waitFor(() => expect(crm.engine().crm().unread).toBe(before - 1));
    fireEvent.click(within(row).getByRole("button", { name: /^More for/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Mark as unread/ }));
    await waitFor(() => expect(crm.engine().crm().unread).toBe(before));
    expect(row.dataset.unread).toBe("true");
  });

  it("Delete takes it off at once and only sends it when Undo has gone; Undo keeps it", async () => {
    const del = vi.spyOn((await page(), crm.backend), "deleteNotices"), [first] = [...document.querySelectorAll<HTMLElement>("[data-notice]")], id = first.dataset.notice!;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const there = () => document.querySelector(`[data-notice="${id}"]`);
      (first.querySelector("[data-notice-open]") as HTMLElement).focus();
      key("Backspace");
      expect(there()).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: /^Undo/ }));
      expect(there()).not.toBeNull();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(del).not.toHaveBeenCalled();
      (document.querySelector(`[data-notice="${id}"] [data-notice-open]`) as HTMLElement).focus();
      key("Backspace"); key("Backspace");                // …and the next one, where the keyboard went
      expect(await screen.findByText("2 notifications deleted")).toBeInTheDocument();
      expect(del).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(del).toHaveBeenCalledTimes(1);
      expect(del.mock.calls[0][0]).toHaveLength(2);
      expect(crm.backend.space.notices.has(id)).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("an unread one leaves the count at once, and is unread again if it couldn't be deleted", async () => {
    const rows = await page(), row = rows.find((r) => r.dataset.unread)!, id = row.dataset.notice!, before = crm.engine().crm().unread;
    vi.spyOn(crm.backend, "deleteNotices").mockRejectedValue(new CrmError("UNKNOWN", "no"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      (row.querySelector("[data-notice-open]") as HTMLElement).focus();
      key("Backspace");
      await waitFor(() => expect(crm.engine().crm().unread).toBe(before - 1));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(screen.getByText(/couldn't be deleted/)).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
    await waitFor(() => expect(document.querySelector<HTMLElement>(`[data-notice="${id}"]`)?.dataset.unread).toBe("true"));
    expect(crm.engine().crm().unread).toBe(before);
  });

  it("one deleted as the page closed is asked for again next time, and the rest still show", async () => {
    let c!: TestCrm, id = "";
    const key = () => `kanbo-crm-deletes:notices:${c.engine().crm().workspaceId}:${c.engine().crm().me.id}`;
    show("notifications", undefined, (x) => { c = x; });
    await waitFor(() => expect(document.querySelectorAll("[data-notice]").length).toBeGreaterThan(1));
    const before = document.querySelectorAll("[data-notice]").length;
    id = document.querySelector<HTMLElement>("[data-notice]")!.dataset.notice!;
    cleanup();
    localStorage.setItem(key(), JSON.stringify([id]));
    show("notifications", undefined, (x) => { c = x; });
    await waitFor(() => expect(document.querySelectorAll("[data-notice]")).toHaveLength(before - 1));
    await waitFor(() => expect(localStorage.getItem(key())).toBeNull());
    expect(c.backend.space.notices.has(id)).toBe(false);
    expect(document.querySelectorAll("[data-notice]")).toHaveLength(before - 1);
  });

  it("arrows walk through them and U reads or unreads one", async () => {
    const rows = await page();
    (document.activeElement as HTMLElement | null)?.blur();
    key("ArrowDown");
    expect(rows[0].contains(document.activeElement)).toBe(true);
    key("ArrowDown"); key("ArrowUp");
    expect(rows[0].contains(document.activeElement)).toBe(true);
    const was = !!rows[0].dataset.unread;
    key("u");
    await waitFor(() => expect(!!rows[0].dataset.unread).toBe(!was));
  });

  it("Clear read leaves what's unread, and brings the rest back if it couldn't be done", async () => {
    const rows = await page(), unread = rows.filter((r) => r.dataset.unread).length;
    expect(rows.length).toBeGreaterThan(unread);
    vi.spyOn(crm.backend, "deleteNotices").mockRejectedValue(new CrmError("UNKNOWN", "no"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Clear read" }));
      expect(document.querySelectorAll("[data-notice]")).toHaveLength(unread);
      expect(screen.queryByRole("button", { name: "Clear read" })).toBeNull();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(document.querySelectorAll("[data-notice]")).toHaveLength(rows.length);
      expect(screen.getByText(/couldn't be deleted/)).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });
});

describe("Notifications", () => {
  it("go to what they're about and are read once opened", async () => {
    show("notifications");
    const read = vi.spyOn(crm.backend, "markNoticesRead");
    const unread = (await screen.findAllByRole("link")).filter((a) => a.textContent?.startsWith("Unread"));
    expect(unread.length).toBeGreaterThan(0);
    fireEvent.click(unread[0]);
    expect(window.location.pathname).toBe(unread[0].getAttribute("href"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  });

  it("all read in one press, and Unread says so", async () => {
    show("notifications");
    await screen.findAllByRole("link");
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    expect(screen.queryByText("Unread:")).toBeNull();
    await waitFor(() => expect(crm.engine().crm().unread).toBe(0));
    fireEvent.click(screen.getByRole("button", { name: "Unread" }));
    expect(screen.getByText("You're all caught up")).toBeInTheDocument();
  });

  it("however many the automations send, older ones can be read, and one from a person is found further back", async () => {
    const busy = (c: TestCrm) => {
      const s = c.backend.space, [first] = s.notices.values(), at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
      const one = (id: string, kind: CrmNotice["kind"], title: string, hours: number) => s.notices.set(id, { ...first, id, userId: s.me.id, kind, title, link: "/crm", action: undefined, readAt: at(0), createdAt: at(hours) });
      s.notices.clear();
      for (let i = 1; i <= 300; i++) one(`w${i}`, "workflow", `Line ${i}`, i);
      one("old", "mention", "Theo mentioned you in March", 2000);
    };
    const rows = () => document.querySelectorAll("[data-notice]").length;
    const page = show("notifications", undefined, busy);
    await waitFor(() => expect(rows()).toBe(200));
    fireEvent.click(screen.getByRole("button", { name: "Show older" }));
    await waitFor(() => expect(rows()).toBe(301));
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
    page.unmount();
    show("notifications", undefined, busy);
    await waitFor(() => expect(rows()).toBe(200));
    fireEvent.click(screen.getByRole("button", { name: "From people" }));
    expect(screen.queryByText("Nothing from people yet")).toBeNull();
    expect(await screen.findByText(/Theo mentioned you in March/)).toBeInTheDocument();
    expect(rows()).toBe(1);
  });

  it("a mention opens the comments, at the very one when the link says which", () => {
    expect(placeOf({ kind: "mention", link: "/crm/o/deals/d1" })).toBe("/crm/o/deals/d1/comments");
    expect(placeOf({ kind: "reply", link: "/crm/o/deals/d1/comments#c9" })).toBe("/crm/o/deals/d1/comments#c9");
    expect(placeOf({ kind: "assigned", link: "/crm/o/deals/d1" })).toBe("/crm/o/deals/d1");
  });

  it("a win is celebrated once, when it's opened, and not again on Back or a reload", async () => {
    show("notifications");
    const [d] = await crm.backend.records(crm.object("deals").id), link = `/crm/o/deals/${d.id}`;
    const n: CrmNotice = { id: "won", workspaceId: crm.workspaceId, userId: crm.engine().crm().me.id, kind: "workflow", title: "It's won", body: "", link: `${link}?celebrate=1`, actor: null, readAt: null, createdAt: new Date().toISOString() };
    crm.backend.space.notices.set(n.id, n);
    crm.backend.emitLive({ type: "notice", notice: n });
    fireEvent.click(await screen.findByRole("link", { name: /It's won/ }));
    expect(ov.celebrate).toHaveBeenCalledTimes(1);
    expect(window.location.pathname + window.location.search).toBe(link);
  });

  it("never lead out of the CRM", () => {
    expect(safeLink("/crm/o/people/1?tab=notes")).toBe("/crm/o/people/1?tab=notes");
    for (const bad of ["https://evil.test/crm", "//evil.test/crm", "javascript:alert(1)", "/today", ""]) expect(safeLink(bad), bad).toBeNull();
  });
});
