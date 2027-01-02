/* /admin › CRM (0069): nothing until the update has run; the switch and its warning; and each team, those who asked first:
   on, on trial until a day, or off, with a note. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Team = Record<string, unknown> & { id: string };
/** What the database sends: the first 500 of those asked for, and how many there are. */
const found = (q = "") => { const all = (h.crm!.teams as Team[]).filter((t) => String(t.name).toLowerCase().includes(q.toLowerCase())); return { before: true, ...h.crm, teams: all.slice(0, 500), total: all.length }; };
const h = vi.hoisted(() => ({ crm: null as Record<string, unknown> | null, error: null as { code?: string; message?: string } | null, refuse: null as { code: string; message: string } | null, calls: [] as unknown[][], gate: null as Promise<void> | null }));
vi.mock("../../lib/supabase", () => ({ isSupabaseConfigured: true, supabase: { rpc: async (fn: string, args?: Record<string, unknown>) => {
  h.calls.push(args ? [fn, args] : [fn]);
  if (fn === "admin_crm") return h.error ? { data: null, error: h.error } : { data: found(args?.p_find as string | undefined), error: null };
  if (h.gate) await h.gate;
  if (h.refuse) return { data: null, error: h.refuse };
  if (fn === "admin_crm_paid") h.crm = { ...h.crm, paid: args!.p_on };
  if (fn === "admin_crm_team") h.crm = { ...h.crm, teams: (h.crm!.teams as Team[]).map((t) => (t.id === args!.p_ws ? { ...t, state: args!.p_state, until: args!.p_until, note: args!.p_note } : t)) };
  return { data: null, error: null };
} } }));
const told = vi.hoisted(() => vi.fn());
vi.mock("../../lib/monitoring", async (real) => ({ ...(await real<object>()), reportError: told }));
import { CrmPanel } from "./CrmPanel";

const team = (o: Partial<Team> & { id: string }): Team => ({ name: "Northwind Studio", owner: "ada@people.example", people: 3, records: 0, state: "none", until: null, note: null, asked: null, asked_by: null, words: null, set_at: null, ...o });
const NORTH = team({ id: "n", asked: "2027-01-02", asked_by: "nia@people.example", words: "For our suppliers" }), GANTRY = team({ id: "g", name: "Gantry Works", owner: "gus@people.example", people: 1, records: 1240, state: "on", note: "Had it before it was paid" });
beforeEach(() => { vi.useFakeTimers({ now: new Date("2027-01-03T12:00:00Z"), toFake: ["Date"] }); h.crm = { paid: true, since: "2027-01-01T10:00:00Z", holds: true, teams: [NORTH, GANTRY] }; h.error = null; h.refuse = null; h.gate = null; h.calls.length = 0; told.mockClear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const open = async () => { const r = render(<CrmPanel />); await act(async () => {}); return r; };
const press = (name: string | RegExp, at: HTMLElement = document.body) => act(async () => { fireEvent.click(within(at).getByRole("button", { name })); });
const set = () => h.calls.filter((c) => c[0] !== "admin_crm");
const many = (n: number) => { h.crm = { ...h.crm, teams: Array.from({ length: n }, (_, i) => team({ id: `t${i}`, name: `Team ${i}` })) }; };

describe("/admin › CRM", () => {
  it("isn't there until 0069 has run, and that's no fault; any other trouble says so", async () => {
    h.error = { code: "PGRST202", message: "Could not find the function public.admin_crm" };
    expect((await open()).container).toBeEmptyDOMElement(); expect(told).not.toHaveBeenCalled(); cleanup();
    h.error = { code: "57014" }; await open(); expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load this."); expect(told).toHaveBeenCalled();
    h.error = null; await press("Try again"); expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("turns the switch on and off, and says what each does", async () => {
    h.crm = { ...h.crm, paid: false }; await open();
    expect(screen.getByRole("button", { name: "Every team has it" })).toHaveAttribute("aria-pressed", "true");
    await press("Only the teams I choose"); expect(set()).toEqual([["admin_crm_paid", { p_on: true }]]);
    expect(screen.getByRole("status")).toHaveTextContent("Teams that were using it keep it"); expect(screen.getByRole("button", { name: "Only the teams I choose" })).toHaveAttribute("aria-pressed", "true");
    await press("Only the teams I choose"); expect(set()).toHaveLength(1);
    await press("Every team has it"); expect(set()[1]).toEqual(["admin_crm_paid", { p_on: false }]);
  });

  it("warns when the lock isn't in place, only while the switch is on", async () => {
    h.crm = { ...h.crm, holds: false }; await open(); expect(screen.getByRole("alert")).toHaveTextContent("Paste Step 31 again"); cleanup();
    h.crm = { ...h.crm, paid: false }; await open(); expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the teams in the order they come, with what they wrote, and one nobody has decided about has nothing chosen", async () => {
    await open(); const [north, gantry] = screen.getAllByRole("listitem");
    expect(north).toHaveTextContent("Northwind Studio"); expect(north).toHaveTextContent("ada@people.example · 3 people · no records"); expect(north).toHaveTextContent("Asked on 2 January by nia@people.example"); expect(north).toHaveTextContent("For our suppliers");
    for (const b of within(within(north).getByRole("group")).getAllByRole("button")) expect(b).toHaveAttribute("aria-pressed", "false");
    expect(gantry).toHaveTextContent("gus@people.example · 1 person · 1,240 records"); expect(within(gantry).getByRole("button", { name: "On" })).toHaveAttribute("aria-pressed", "true"); expect(within(gantry).getByLabelText(/^Note/)).toHaveValue("Had it before it was paid");
  });

  it("opens one, gives it a trial until a day, and closes it; its note goes along", async () => {
    await open(); const row = (n: number) => screen.getAllByRole("listitem")[n];
    await press("On", row(0)); expect(set()).toEqual([["admin_crm_team", { p_ws: "n", p_state: "on", p_until: null, p_note: null }]]); expect(screen.getByRole("status")).toHaveTextContent("Northwind Studio has the CRM.");
    await press("Trial", row(1)); expect(set()).toHaveLength(1); const day = within(row(1)).getByLabelText(/^Last day/); expect(day).toHaveValue("2027-01-17");
    fireEvent.change(day, { target: { value: "2027-01-02" } }); expect(within(row(1)).getByRole("button", { name: "Save" })).toBeDisabled(); expect(row(1)).toHaveTextContent("Choose today or a later day");
    fireEvent.change(day, { target: { value: "2027-01-14" } }); await press("Save", row(1));
    expect(set()[1]).toEqual(["admin_crm_team", { p_ws: "g", p_state: "trial", p_until: "2027-01-14", p_note: "Had it before it was paid" }]); expect(screen.getByRole("status")).toHaveTextContent("Gantry Works has the CRM until 14 January.");
    await press("Off", row(1)); expect(set()[2]).toEqual(["admin_crm_team", { p_ws: "g", p_state: "off", p_until: null, p_note: "Had it before it was paid" }]); expect(screen.getByRole("status")).toHaveTextContent("Everything in it is kept.");
  });

  it("a note is saved by itself, and can be taken away; a team nobody has decided about has no place for one", async () => {
    await open(); const [north, gantry] = screen.getAllByRole("listitem"); expect(within(north).queryByLabelText(/^Note/)).toBeNull();
    expect(within(gantry).queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.change(within(gantry).getByLabelText(/^Note/), { target: { value: " Agreed by email " } }); await press("Save", gantry);
    expect(set()).toEqual([["admin_crm_team", { p_ws: "g", p_state: "on", p_until: null, p_note: "Agreed by email" }]]);
    fireEvent.change(within(screen.getAllByRole("listitem")[1]).getByLabelText(/^Note/), { target: { value: "" } }); await press("Save", screen.getAllByRole("listitem")[1]); expect(set()[1]).toEqual(["admin_crm_team", { p_ws: "g", p_state: "on", p_until: null, p_note: "" }]);
  });

  it("a trial that has ended says so", async () => {
    h.crm = { ...h.crm, teams: [{ ...GANTRY, state: "trial", until: "2027-01-02" }, { ...NORTH, state: "trial", until: "2027-01-03" }] }; await open(); const [gantry, north] = screen.getAllByRole("listitem");
    expect(gantry).toHaveTextContent("Trial ended on 2 January"); expect(north).not.toHaveTextContent("Trial ended");
  });

  it("refused, or no answer: says so and changes nothing", async () => {
    h.refuse = { code: "42501", message: "no" }; await open(); await press("On", screen.getAllByRole("listitem")[0]);
    expect(screen.getByRole("alert")).toHaveTextContent("That didn’t work. Try again in a moment."); expect(within(screen.getAllByRole("listitem")[0]).getByRole("button", { name: "On" })).toHaveAttribute("aria-pressed", "false"); expect(told).toHaveBeenCalled();
  });

  it("while the switch is off a choice is noted, and it says that every team still has it", async () => {
    h.crm = { ...h.crm, paid: false }; await open(); const row = (n: number) => screen.getAllByRole("listitem")[n], still = "Every team still has the CRM until you turn the switch.";
    await press("Off", row(1)); expect(screen.getByRole("status")).toHaveTextContent(`Noted for Gantry Works: off. ${still}`); expect(screen.getByRole("status")).not.toHaveTextContent("doesn’t have the CRM now");
    await press("On", row(0)); expect(screen.getByRole("status")).toHaveTextContent(`Noted for Northwind Studio: on. ${still}`);
    await press("Trial", row(0)); await press("Save", row(0)); expect(screen.getByRole("status")).toHaveTextContent(`Noted for Northwind Studio: a trial until 17 January. ${still}`);
  });

  it("presses in several rows are all carried out, one after the other, and each row says it's being saved", async () => {
    let go!: () => void; h.gate = new Promise((r) => { go = r; }); await open(); const row = (n: number) => screen.getAllByRole("listitem")[n];
    await press("On", row(0)); await press("Off", row(1)); await press("Every team has it");
    expect(set()).toHaveLength(1); for (const n of [0, 1]) { expect(row(n)).toHaveTextContent("Saving…"); expect(row(n)).toHaveAttribute("aria-busy", "true"); }
    expect(within(row(1)).getByRole("button", { name: "Off" })).toHaveAttribute("aria-pressed", "true");
    await act(async () => { go(); await new Promise((r) => setTimeout(r, 20)); });
    expect(set().map((c) => [c[0], (c[1] as { p_ws?: string }).p_ws])).toEqual([["admin_crm_team", "n"], ["admin_crm_team", "g"], ["admin_crm_paid", undefined]]);
    expect(document.body.textContent).not.toContain("Saving…"); expect(screen.getByRole("status")).toHaveTextContent(/Northwind Studio has the CRM\..*Gantry Works doesn’t have the CRM now/);
  });

  it("words typed in a note stay, whatever else is saved or comes in meanwhile, and wherever the list puts the row", async () => {
    await open(); const field = () => screen.getByLabelText<HTMLInputElement>(/^Note/), it_ = field(); it_.focus(); fireEvent.change(it_, { target: { value: "Agreed by em" } });
    h.crm = { ...h.crm, teams: [...Array.from({ length: 25 }, (_, i) => team({ id: `t${i}`, name: `Team ${i}` })), NORTH, { ...GANTRY, note: "Somebody else’s" }] };
    await press("On", screen.getAllByRole("listitem")[0]);
    expect(it_.isConnected).toBe(true); expect(it_).toHaveValue("Agreed by em"); expect(document.activeElement).toBe(it_);
  });

  it("the database's own sentence is shown, and the list is read again", async () => {
    h.refuse = { code: "KB068", message: "That team isn’t here any more." }; await open(); const row = screen.getAllByRole("listitem")[0]; h.crm = { ...h.crm, teams: [GANTRY] }; await press("On", row);
    expect(screen.getByRole("alert")).toHaveTextContent("Northwind Studio: That team isn’t here any more."); expect(screen.getAllByRole("listitem")).toHaveLength(1); expect(told).not.toHaveBeenCalled();
  });

  it("counts those who wait: as the page says it, or asked with nothing decided", async () => {
    const teams = (...t: object[]) => { h.crm = { ...h.crm, teams: t.map((x, i) => team({ id: `t${i}`, name: `Team ${i}`, asked: "2027-01-02", ...x })) }; };
    teams({ waiting: true, state: "off" }, { waiting: false }, { waiting: true }); await open(); expect(screen.getByText("2 asked for it")).toBeInTheDocument(); cleanup();
    teams({ state: "on" }, {}, { state: "off" }); await open(); expect(screen.getByText("1 asked for it")).toBeInTheDocument(); cleanup();
    teams({ waiting: false }, { state: "on" }); await open(); expect(screen.queryByText(/asked for it/)).toBeNull();
  });

  it("a long list starts short", async () => {
    h.crm = { ...h.crm, teams: Array.from({ length: 30 }, (_, i) => team({ id: `t${i}`, name: `Team ${i}` })) }; await open(); expect(screen.getAllByRole("listitem")).toHaveLength(20);
    await press("Show all 30 teams"); expect(screen.getAllByRole("listitem")).toHaveLength(30);
  });

  describe("finding a team", () => {
    const names = () => screen.queryAllByRole("listitem").map((l) => l.querySelector("b")!.textContent), says = () => document.body.textContent ?? "";
    const find = async (words: string) => { fireEvent.change(screen.getByRole("searchbox", { name: "Find a team by its name" }), { target: { value: words } }); await act(async () => { await new Promise((r) => setTimeout(r, 400)); }); };
    const looked = () => h.calls.filter((c) => c[0] === "admin_crm" && c[1]);
    it("with more than are sent the list says so, and one of the others is found by its name, opened, and still there as it is now", async () => {
      many(526); await open(); expect(screen.queryByRole("button", { name: "Show all 500 teams" })).toBeNull(); await press("Show the first 500 of 526 teams");
      expect(names()).toHaveLength(500); expect(says()).toContain("These are the first 500 of 526 teams. Find any other by its name, above.");
      await find(" team 519 "); expect(names()).toEqual(["Team 519"]); expect(looked()).toEqual([["admin_crm", { p_find: "team 519" }]]); expect(says()).not.toContain("the first 500");
      await press("On"); expect(set()).toEqual([["admin_crm_team", { p_ws: "t519", p_state: "on", p_until: null, p_note: null }]]); expect(within(screen.getByRole("listitem")).getByRole("button", { name: "On" })).toHaveAttribute("aria-pressed", "true"); expect(screen.getByRole("status")).toHaveTextContent("Team 519 has the CRM.");
      await find("no such"); expect(names()).toEqual([]); expect(says()).toContain("No team has “no such” in its name.");
      await find(""); expect(names()).toHaveLength(500);
    }, 30_000);
    it("more than 500 of that name: says that too", async () => {
      many(526); await open(); await find("team"); expect(names()).toHaveLength(500); expect(says()).toContain("These are the first 500 of 526 teams with “team” in the name.");
    }, 30_000);
    it("with all of them here nobody is asked, and a few need no finding", async () => {
      many(30); await open(); await find("team 2"); expect(names()).toEqual(["Team 2", ...Array.from({ length: 10 }, (_, i) => `Team ${20 + i}`)]); expect(looked()).toEqual([]); cleanup();
      many(20); await open(); expect(screen.queryByRole("searchbox")).toBeNull();
    });
    it("no answer: says so, and a note that's being written stays through it all", async () => {
      many(526); (h.crm!.teams as Team[])[0] = team({ id: "t0", name: "Gantry Works", state: "on" }); await open(); const note = () => screen.getByLabelText<HTMLInputElement>(/^Note/), it_ = note(); fireEvent.change(it_, { target: { value: "Agreed by em" } });
      h.error = { code: "57014" }; await find("team 519"); expect(says()).toContain("That didn’t work. Try again in a moment."); expect(names()).toEqual([]);
      h.error = null; await press("Try again"); expect(names()).toEqual(["Team 519"]); await find(""); expect(note()).toBe(it_); expect(it_).toHaveValue("Agreed by em");
    }, 30_000);
  });

  it("says who keeps it when the switch is turned: the first time whoever has one, and after that only those who use it", async () => {
    h.crm = { ...h.crm, paid: false, before: false }; await open(); expect(document.body.textContent).toContain("Teams that have a CRM by then keep it, until you say otherwise."); cleanup();
    h.crm = { ...h.crm, before: true }; await open(); expect(document.body.textContent).toContain("It has been on before, so besides the teams you chose only those with records in their CRM by then, or with Campaigns, keep it.");
  });
});
