/* The CRM's own area as the answer about a team's CRM changes (0069): a late yes opens it, nobody's words go because an answer
   came, and a refusal the page didn't expect is asked about once more. The real access, and a pretend database behind it. */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const W = "ws-foundrise", G = "ws-gantry";
const h = vi.hoisted(() => ({ says: null as unknown, asks: null as unknown, calls: [] as string[], teams: [] as [id: string, name: string, role: string][] }));
vi.mock("../auth/AuthProvider", () => { const auth = { user: { id: "nia", email: "nia@people.example" }, configured: true, signOut: async () => {} }; return { useAuth: () => auth }; });
vi.mock("../lib/monitoring", async (real) => ({ ...(await real<object>()), reportError: vi.fn() }));
vi.mock("../lib/lazyLoad", async (real) => ({ ...(await real<object>()), prefetchWhenIdle: () => () => {} }));
vi.mock("../data/store", async (real) => { const m = await real<{ store: object }>(); return { ...m, store: Object.assign(Object.create(m.store), { getProfile: async () => null, getSubscription: async () => null }) }; });
vi.mock("../lib/supabase", () => {
  const rows = (table: string) => h.teams.map(([id, name, role], i) => (table === "workspaces" ? { id, name, logo_url: null, owner_id: "leo", created_at: `2026-01-0${i + 1}` } : { workspace_id: id, user_id: "nia", name: "Ada Park", role, status: "active" }));
  const from = (table: string) => { const q: Record<string, unknown> = { then: (ok: (r: object) => unknown) => Promise.resolve({ data: rows(table), error: null }).then(ok) }; for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q; return q; };
  return { isSupabaseConfigured: true, supabase: { from, auth: { getSession: async () => ({ data: { session: {} }, error: null }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    rpc: async (fn: string) => { h.calls.push(fn); const a = fn === "my_crm" ? h.says : fn === "crm_ask" ? h.asks : { data: null, error: null }; return typeof a === "function" ? (a as () => unknown)() : a; } } };
});
const phone = vi.hoisted(() => ({ said: [] as boolean[] }));
vi.mock("../lib/scanOffer", () => ({ offerScan: (open: boolean) => { phone.said.push(open); } }));
import { ToastProvider } from "../components/Toast";
import { clearCrmData } from "../lib/crmLocal";
import { __forgetCrmPlan, askCrmPlan } from "../lib/crmPlan";
import { lastWorkspaceKey } from "../lib/taskOps";
import { holdPlace } from "../lib/whileAway";
import { AREA_EVENT } from "../entryChunks";
import { __forgetAccess } from "./access";
import CrmApp from "./CrmApp";
import { CrmError, CrmShut } from "./data/backend";
import { closing } from "./data/closing";
import { makeTestCrm } from "./data/testkit";
import { go } from "./router";

const team = (open: boolean, more: object = {}, id = W) => ({ id, open, until: null, asked: null, ...more });
const paid = (...teams: object[]) => ({ data: { paid: true, teams }, error: null });
const LOST = { data: null, error: { code: "57014", message: "canceling statement" } }, OWN = new CrmError("CRM_FORBIDDEN", "The CRM is for this workspace's own team.");
const kept = (...teams: { id: string; open: boolean }[]) => localStorage.setItem("kanbo-crm-plan", JSON.stringify({ uid: "nia", teams: Object.fromEntries(teams.map((t) => [t.id, t])) }));
const show = (crm = makeTestCrm(), at = "/crm/notifications") => { window.history.replaceState({}, "", at); render(<ToastProvider><CrmApp backend={crm.backend} /></ToastProvider>); return crm; };
const asked = () => h.calls.filter((f) => f === "my_crm").length;
const closed = () => screen.queryByRole("heading", { level: 1, name: "Northwind Studio doesn’t have the CRM" });
const inside = () => !!document.querySelector(".kcs-stage");
const says = () => document.body.textContent ?? "", UNSURE = "We couldn’t check that just now";
/** closed is said nowhere, in no words */
const calledClosed = () => /have the CRM(?! now)/.test(says().replace(/has the CRM\. Nothing is lost/, ""));
const inApp = () => { (window as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" }; };
const online = (is: boolean) => { Object.defineProperty(navigator, "onLine", { configurable: true, value: is }); window.dispatchEvent(new Event(is ? "online" : "offline")); };
const afresh = () => { vi.useRealTimers(); cleanup(); __forgetAccess(); __forgetCrmPlan(); localStorage.clear(); sessionStorage.clear(); };
const answer = (says: unknown) => act(async () => { h.says = says; await askCrmPlan("nia"); });
beforeEach(() => { __forgetAccess(); __forgetCrmPlan(); localStorage.clear(); sessionStorage.clear(); phone.said.length = 0; h.calls.length = 0; h.teams = [[W, "Northwind Studio", "owner"]]; h.says = paid(team(false)); h.asks = { data: { ok: true, asked: "2027-01-02" }, error: null }; });
afterEach(() => { cleanup(); vi.useRealTimers(); delete (navigator as { onLine?: boolean }).onLine; delete (window as { Capacitor?: unknown }).Capacitor; window.history.replaceState({}, "", "/"); });

describe("a team whose CRM has been opened since", () => {
  it("isn't called closed while that's being asked: its loader, after four seconds that it couldn't be checked, and the CRM the moment the answer is here", async () => {
    for (const app of [false, true]) {
      if (app) inApp();
      kept(team(false)); vi.useFakeTimers({ shouldAdvanceTime: true }); h.says = () => new Promise((r) => setTimeout(() => r(paid(team(true))), 4600)); show();
      for (const ms of [0, 300, 3500]) { await act(() => vi.advanceTimersByTimeAsync(ms)); expect(calledClosed(), `${app} ${ms}`).toBe(false); expect(says()).not.toContain(UNSURE); }
      await act(() => vi.advanceTimersByTimeAsync(500)); expect(screen.getByRole("heading", { level: 1, name: UNSURE })).toBeInTheDocument(); expect(calledClosed()).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(600)); expect(says()).not.toContain(UNSURE); expect(inside()).toBe(true); afresh();
    }
  });
  it("no answer at all: it goes on asking by itself, and opens", async () => {
    kept(team(false)); vi.useFakeTimers({ shouldAdvanceTime: true }); h.says = LOST; show(); for (const ms of [0, 100, 4200]) await act(() => vi.advanceTimersByTimeAsync(ms)); expect(says()).toContain(UNSURE); expect(calledClosed()).toBe(false); const before = asked();
    await act(() => vi.advanceTimersByTimeAsync(5200)); expect(asked()).toBeGreaterThan(before); expect(asked()).toBeLessThan(8); expect(says()).toContain(UNSURE);
    h.says = paid(team(true)); await act(() => vi.advanceTimersByTimeAsync(15_200)); expect(inside()).toBe(true);
  });
  it("…and with the answer that it's closed, that's what the page says", async () => {
    kept(team(false)); show(); expect(calledClosed()).toBe(false); await waitFor(() => expect(closed()).toBeInTheDocument()); expect(asked()).toBe(1);
  });
  it("without a connection: how it was when Kanbo last looked, in words that are true then, and looked at again once it's back", async () => {
    kept(team(false)); localStorage.setItem("kanbo-crm-access", ""); h.says = { data: null, error: { code: "", message: "TypeError: Failed to fetch" } }; show(); online(false);
    expect(await screen.findByRole("heading", { level: 1, name: "Northwind Studio didn’t have the CRM when Kanbo last looked" })).toBeInTheDocument(); expect(closed()).toBeNull(); expect(says()).toContain("You’re offline"); expect(screen.queryByRole("textbox")).toBeNull();
    h.says = paid(team(true)); await act(async () => { online(true); }); await waitFor(() => expect(inside()).toBe(true));
  });
  it("back at the closed page after more than a minute it's asked before it's said again; what's being written there stays", async () => {
    show(); await waitFor(() => expect(closed()).toBeInTheDocument()); const real = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => real + 90_000);
    let give = (_: unknown) => {}; h.says = () => new Promise((r) => { give = r; }); await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(calledClosed()).toBe(false); await act(async () => { give(paid(team(false))); }); expect(closed()).toBeInTheDocument();
    const field = screen.getByLabelText(/What do you need it for\?/); fireEvent.change(field, { target: { value: "For our suppliers" } }); vi.mocked(Date.now).mockImplementation(() => real + 200_000);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); expect(field).toBeInTheDocument(); expect(closed()).toBeInTheDocument(); vi.mocked(Date.now).mockRestore();
  });
  it("of two, the one that's open now opens, and not the page of the one they used last", async () => {
    h.teams = [[W, "Northwind Studio", "owner"], [G, "Gantry Works", "member"]]; localStorage.setItem(lastWorkspaceKey("nia"), G); kept(team(false), team(false, {}, G)); h.says = paid(team(true), team(false, {}, G)); show();
    await waitFor(() => expect(inside()).toBe(true)); expect(says()).not.toContain("Gantry Works doesn’t");
  });
  it("one they've joined since the last answer isn't called closed while there's none", async () => {
    h.teams = [[W, "Northwind Studio", "owner"], [G, "Gantry Works", "member"]]; kept(team(false)); h.says = LOST; show(makeTestCrm(), `/crm?ws=${G}`);
    await waitFor(() => expect(screen.queryByText(/doesn’t have the CRM/) ?? document.querySelector(".kcs-stage, .kcs-notice")).toBeTruthy()); expect(document.body.textContent).not.toContain("doesn’t have the CRM");
  });
});

describe("nobody whose team has it waits for that answer", () => {
  it.each([["the last answer says it's open", () => kept(team(true))], ["the switch was off", () => localStorage.setItem("kanbo-crm-plan", JSON.stringify({ uid: "nia", teams: null }))], ["nobody has ever answered", () => {}]] as [string, () => void][])("%s: it opens at once, and the answer comes behind", async (_, set) => {
    for (const app of [false, true]) {
      if (app) inApp();
      set(); let give = (_: unknown) => {}; h.says = () => new Promise((r) => { give = r; }); show(); await waitFor(() => expect(inside()).toBe(true)); const page = document.querySelector(".kcs-stage");
      await act(async () => { give(paid(team(true))); }); expect(document.querySelector(".kcs-stage")).toBe(page); afresh();
    }
  });
});

describe("somebody who is writing", () => {
  const field = () => screen.getByLabelText<HTMLTextAreaElement>(/What do you need it for\?|What you wrote/);
  const write = async (words: string) => { await screen.findByLabelText(/What do you need it for\?/); field().focus(); fireEvent.change(field(), { target: { value: words } }); };
  it("a colleague asks first: their words stay, it says so, and they can send them", async () => {
    show(); await write("For our suppliers"); const it_ = field(); await answer(paid(team(false, { asked: "2027-01-02" })));
    expect(field()).toBe(it_); expect(it_).toHaveValue("For our suppliers"); expect(document.activeElement).toBe(it_); expect(document.body.textContent).toContain("Your team asked for it on 2 January"); expect(document.body.textContent).toContain("takes the place of what was written then");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask for the CRM" })); }); expect(h.calls).toContain("crm_ask"); expect(screen.getByRole("heading", { name: "We’ve got your request" })).toBeInTheDocument();
  });
  it("it's opened meanwhile: the words stay until they go in themselves; with none written it opens by itself", async () => {
    show(); await write("For our suppliers"); const it_ = field(); await answer(paid(team(true)));
    expect(field()).toBe(it_); expect(document.activeElement).toBe(it_); expect(it_).toHaveValue("For our suppliers"); expect(screen.getByRole("heading", { level: 1, name: "Northwind Studio has the CRM now" })).toBeInTheDocument(); expect(document.body.textContent).not.toMatch(/Ask for the CRM|doesn’t have/);
    fireEvent.change(it_, { target: { value: "" } }); expect(inside()).toBe(false);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Open the CRM" })); }); await waitFor(() => expect(inside()).toBe(true)); cleanup(); __forgetAccess(); __forgetCrmPlan();
    h.says = paid(team(false)); show(); await screen.findByLabelText(/What do you need it for\?/); await answer(paid(team(true))); await waitFor(() => expect(inside()).toBe(true));
  });

  const comment = async (crm: ReturnType<typeof makeTestCrm>) => {
    h.says = paid(team(true, { until: "2027-01-14" })); show(crm, `/crm/o/companies/${crm.backend.recordByName("Castleford Homes").id}/comments`);
    const box = await screen.findByLabelText<HTMLTextAreaElement>(/^Comment on /, {}, { timeout: 8000 }); box.focus(); fireEvent.change(box, { target: { value: "They want it before March" } }); return box;
  };
  // (a refused change to a record has the page read what it may still see, and so has a colleague's change to the set-up)
  const refusedNow = (crm: ReturnType<typeof makeTestCrm>) => act(async () => { crm.backend.emitLive({ type: "schema" }); await new Promise((r) => setTimeout(r, 400)); });
  const shutNow = paid(team(false, { until: "2027-01-01" }));
  it("in the CRM as the trial ends: the page stays with their words, and says what's so, until they close it", async () => {
    const box = await comment(makeTestCrm()); await answer(shutNow);
    expect(box).toBeInTheDocument(); expect(box).toHaveValue("They want it before March"); expect(document.activeElement).toBe(box); expect(screen.getByRole("alert")).toHaveTextContent("Northwind Studio doesn’t have the CRM any more, so nothing you write here is saved now. Copy what you still need first.");
    act(() => box.blur()); fireEvent.change(box, { target: { value: "" } }); await answer(shutNow); expect(inside()).toBe(true);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close the CRM" })); }); expect(closed()).toBeInTheDocument(); expect(document.body.textContent).toContain("Your trial ended on 1 January");
  }, 20_000);
  it("…and when it's the database that says so first", async () => {
    const crm = makeTestCrm(), box = await comment(crm); h.says = shutNow; vi.spyOn(crm.backend, "boot").mockRejectedValue(OWN);
    await refusedNow(crm);
    expect(box).toBeInTheDocument(); expect(box).toHaveValue("They want it before March"); expect(screen.getByRole("button", { name: "Close the CRM" })).toBeInTheDocument(); expect(document.body.textContent).not.toContain("You can't open this CRM");
  }, 20_000);
  it("with nothing being written its page is there at once; and it's gone when they were taken out of the team, words or not", async () => {
    h.says = paid(team(true)); show(); await waitFor(() => expect(inside()).toBe(true)); await answer(shutNow); expect(closed()).toBeInTheDocument(); cleanup(); __forgetAccess(); __forgetCrmPlan();
    const crm = makeTestCrm(); await comment(crm); h.says = paid(); vi.spyOn(crm.backend, "boot").mockRejectedValue(OWN);
    await refusedNow(crm); expect(inside()).toBe(false); expect(document.body.textContent).toContain("You can't open this CRM");
  }, 20_000);
});

describe("whatever is refused because the team's CRM has closed", () => {
  const FORBIDDEN = new CrmError("CRM_FORBIDDEN", "You don't have access to do that. Ask a workspace admin."), GONE = new CrmError("CRM_NOT_FOUND", "That isn't there any more, or you can't change it.");
  const strip = () => screen.queryByText(/Northwind Studio doesn’t have the CRM any more, so nothing you write here is saved now/);
  const at = async (page: string, then = paid(team(false))) => {
    const crm = makeTestCrm(), id = crm.backend.recordByName("Samir Garland").id; h.says = paid(team(true)); show(crm, `/crm/o/people/${id}${page}`); await waitFor(() => expect(inside()).toBe(true), { timeout: 8000 }); h.says = then; h.calls.length = 0; return crm;
  };
  const write = async () => { const box = await screen.findByLabelText<HTMLTextAreaElement>(/^Comment on /, {}, { timeout: 8000 }); box.focus(); fireEvent.change(box, { target: { value: "They want it before March" } }); return box; };
  const send = (box: HTMLElement) => act(async () => { fireEvent.keyDown(box, { key: "Enter", metaKey: true }); await new Promise((r) => setTimeout(r, 30)); });
  const jobTitle = async (to: string) => {
    fireEvent.click(await screen.findByRole("button", { name: /^(Edit|Set|Add) Job title/ }, { timeout: 8000 })); const box = await screen.findByRole("textbox", { name: "Job title" }); fireEvent.change(box, { target: { value: to } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); await new Promise((r) => setTimeout(r, 60)); });
  };

  it("a comment: the strip comes by itself, the words stay, and nobody is sent to an admin; asked once, however often it's tried", async () => {
    const crm = await at("/comments"); vi.spyOn(crm.backend, "saveComment").mockRejectedValue(FORBIDDEN); const box = await write(); for (let i = 0; i < 3; i++) await send(box);
    expect(strip()).toBeInTheDocument(); expect(box).toBeInTheDocument(); expect(box).toHaveValue("They want it before March"); expect(says()).not.toMatch(/admin|own team|have access/); expect(asked()).toBe(1);
  }, 20_000);
  it("a field: the page stays though nothing was open on it any more, and the strip says which it was, with the words to copy", async () => {
    for (const no of [FORBIDDEN, GONE]) {
      const crm = await at(""), write = vi.fn(async (_: string) => {}); Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } }); vi.spyOn(crm.backend, "saveRecords").mockRejectedValue(no); await jobTitle("Head of sailcloth");
      expect(inside()).toBe(true); expect(strip()).toBeInTheDocument(); expect(says()).toContain("Job title of Samir Garland: Head of sailcloth"); expect(says()).not.toMatch(/Ask a workspace admin|isn't there any more/);
      fireEvent.click(screen.getByRole("button", { name: "Copy Job title of Samir Garland" })); expect(write).toHaveBeenCalledWith("Head of sailcloth"); await act(async () => {});
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close the CRM" })); }); expect(closed()).toBeInTheDocument(); expect(says()).not.toContain("sailcloth"); afresh();
    }
  }, 30_000);
  it("…and when it's opened again meanwhile, what wasn't saved is still there to copy, until they've done", async () => {
    const crm = await at(""); vi.spyOn(crm.backend, "saveRecords").mockRejectedValueOnce(FORBIDDEN); await jobTitle("Head of sailcloth"); await answer(paid(team(true)));
    expect(inside()).toBe(true); expect(strip()).toBeNull(); expect(says()).toContain("Northwind Studio has the CRM again. What wasn’t saved is still here to copy."); expect(says()).toContain("Job title of Samir Garland: Head of sailcloth");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Done" })); }); expect(says()).not.toMatch(/sailcloth:|Not saved:|CRM again/); expect(inside()).toBe(true);
  }, 20_000);
  it("…which it hears when they come back to it, as the closed page does", async () => {
    const crm = await at(""); vi.spyOn(crm.backend, "saveRecords").mockRejectedValueOnce(FORBIDDEN); await jobTitle("Head of sailcloth"); await waitFor(() => expect(strip()).toBeInTheDocument());
    h.says = paid(team(true)); await act(async () => { document.dispatchEvent(new Event("visibilitychange")); }); await waitFor(() => expect(strip()).toBeNull()); expect(says()).toContain("has the CRM again");
  }, 20_000);
  it("nothing is read again under it: every list would come back empty", async () => {
    const crm = await at("/comments"); vi.spyOn(crm.backend, "saveComment").mockRejectedValue(FORBIDDEN); const box = await write(); await send(box); const records = vi.spyOn(crm.backend, "records").mockResolvedValue([]), people = vi.spyOn(crm.backend, "recordsById").mockResolvedValue([]);
    await act(async () => { crm.backend.emitLive({ type: "schema" }); document.dispatchEvent(new Event("visibilitychange")); await new Promise((r) => setTimeout(r, 500)); }); expect(records).not.toHaveBeenCalled(); expect(people).not.toHaveBeenCalled(); expect(says()).toContain("Samir Garland"); expect(box).toBeInTheDocument();
  }, 20_000);
  it("with the team's CRM open it says what it always said, and nothing of closing", async () => {
    const crm = await at("/comments", paid(team(true))); vi.spyOn(crm.backend, "saveComment").mockRejectedValue(FORBIDDEN); await send(await write()); expect(strip()).toBeNull(); expect(says()).toContain("Ask a workspace admin"); expect(asked()).toBeGreaterThan(0);
  }, 20_000);
  it("with no answer: that it couldn't be checked, and not that they've no access", async () => {
    const crm = await at("/comments", LOST as unknown as ReturnType<typeof paid>); vi.spyOn(crm.backend, "saveComment").mockRejectedValue(FORBIDDEN); const box = await write(); await send(box); expect(box).toHaveValue("They want it before March"); expect(says()).toContain("Kanbo couldn’t check why just now"); expect(says()).not.toContain("workspace admin");
  }, 20_000);
  it("a look at one thing that isn't there any more is asked about too, and holds no page; with the switch off it isn't", async () => {
    for (const on of [true, false]) {
      await answer(on ? paid(team(true)) : { data: { paid: false, teams: [] }, error: null }); h.says = paid(team(false)); h.calls.length = 0; const hold = vi.fn(), c = closing("nia", W, "Northwind Studio", { writing: () => false, hold, lost: () => {} });
      const said = await c.refused(GONE, false); if (on) expect(said).toBeInstanceOf(CrmShut); else expect(said).toBe(GONE); expect(asked()).toBe(on ? 1 : 0); expect(hold).not.toHaveBeenCalled(); afresh();
    }
  });
  it("with the switch off nobody waits to hear it, and it's what it always was", async () => {
    const crm = makeTestCrm(); h.says = { data: { paid: false, teams: [] }, error: null }; show(crm, `/crm/o/people/${crm.backend.recordByName("Samir Garland").id}/comments`); const box = await write(); await act(async () => {}); h.says = () => new Promise(() => {});
    vi.spyOn(crm.backend, "saveComment").mockRejectedValue(FORBIDDEN); await send(box); expect(says()).toContain("Ask a workspace admin"); expect(strip()).toBeNull();
  }, 20_000);
});

describe("a team that closes while its CRM is open, and every look finds nothing", () => {
  // (the database refuses nobody who only looks: it says there's nothing. So does this, for everything there is but the opening)
  const empty = (crm: ReturnType<typeof makeTestCrm>) => { const b = crm.backend as unknown as Record<string, unknown>; for (const k of ["notes", "calls", "files", "comments", "imports", "emailTemplates", "noteTemplates", "callTemplates", "chats", "prompts", "notices", "enrollments", "tasks", "records"]) b[k] = async () => []; };
  const person = (crm: ReturnType<typeof makeTestCrm>) => `/crm/o/people/${crm.backend.recordByName("Samir Garland").id}`;
  const NOTHING = /No (notes|calls|files|emails|comments)|nothing (here|yet)|yet\b.*(note|call|file)/i;
  const opened = async (at: string) => { const crm = makeTestCrm(); h.says = paid(team(true)); show(crm, at === "person" ? person(crm) : at); await waitFor(() => expect(inside()).toBe(true), { timeout: 8000 }); await act(async () => { await new Promise((r) => setTimeout(r, 60)); }); empty(crm); h.says = paid(team(false)); h.calls.length = 0; return crm; };
  it.each([["Notes", "/crm/notes"], ["Calls", "/crm/calls"], ["a person's notes", "notes"], ["a person's files", "files"], ["past imports", "/crm/import/history"]])("%s: it asks once, and doesn't say there are none", async (_, to) => {
    const crm = await opened("/crm/notifications"); act(() => { window.history.pushState({}, "", to.startsWith("/") ? to : `${person(crm)}/${to}`); window.dispatchEvent(new PopStateEvent("popstate")); });
    await waitFor(() => expect(closed()).toBeInTheDocument(), { timeout: 8000 }); expect(asked()).toBe(1); expect(says()).not.toMatch(NOTHING);
  }, 20_000);
  it("with words in hand the page stays, and what was there with it", async () => {
    const crm = await opened("person"), stop = holdPlace(() => true); act(() => { crm.backend.emitLive({ type: "record_side", recordIds: [], what: "notes" }); crm.backend.emitLive({ type: "record_side", recordIds: [], what: "comments" }); });
    await act(async () => { await crm.backend.emitLive({ type: "doubt" }); await new Promise((r) => setTimeout(r, 250)); }); expect(inside()).toBe(true); expect(screen.getByText(/Northwind Studio doesn’t have the CRM any more, so nothing/)).toBeInTheDocument(); stop();
  }, 20_000);
  it("with the switch off nobody asks anything, and with the team's CRM open there really is nothing", async () => {
    for (const on of [false, true]) {
      const crm = makeTestCrm(); empty(crm); h.says = on ? paid(team(true)) : { data: { paid: false, teams: [] }, error: null }; show(crm, "/crm/notes"); await waitFor(() => expect(inside()).toBe(true), { timeout: 8000 }); await waitFor(() => expect(says()).toMatch(/note/i));
      await act(async () => { await new Promise((r) => setTimeout(r, 200)); }); expect(inside()).toBe(true); expect(says()).not.toContain("didn’t load"); if (!on) expect(asked()).toBe(1); afresh();
    }
  }, 30_000);
  it("with no answer it's what it says: nothing. Nobody waits for that more than four seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); const crm = makeTestCrm(); h.says = paid(team(true)); show(crm, "/crm/notifications"); await waitFor(() => expect(inside()).toBe(true), { timeout: 8000 }); await act(() => vi.advanceTimersByTimeAsync(100)); empty(crm); h.says = () => new Promise(() => {});
    act(() => go({ page: "notes" })); await act(() => vi.advanceTimersByTimeAsync(1000)); expect(document.querySelector(".kcs-stage .kempty, .kcs-stage [class*=empty]")).toBeNull(); await act(() => vi.advanceTimersByTimeAsync(4000)); expect(inside()).toBe(true); expect(document.querySelector(".kcs-stage [class*=empty]")).not.toBeNull();
  }, 20_000);
  it("looks that began together are one question, however far apart they come back; a later one is a new one", async () => {
    await answer(paid(team(true))); h.calls.length = 0; const c = closing("nia", W, "Northwind Studio", { writing: () => false, hold: () => {}, lost: () => {} }), began = Date.now(), pause = () => new Promise((r) => setTimeout(r, 5));
    await pause(); await c.empty(began); await pause(); await c.empty(began); expect(asked()).toBe(1); await c.empty(Date.now()); expect(asked()).toBe(2);
  });
  it("the function says no while nobody is doing anything (it's asked every two minutes): that's passed on, also when nobody knew that the switch had been turned", async () => {
    const t = makeTestCrm(); h.says = { data: { paid: false, teams: [] }, error: null }; show(t); await waitFor(() => expect(inside()).toBe(true), { timeout: 8000 }); h.says = paid(team(false)); await act(async () => { t.backend.emitLive({ type: "doubt", refused: FORBID }); });
    await waitFor(() => expect(closed()).toBeInTheDocument()); afresh();
    const crm = await opened("/crm/notifications"); await act(async () => { crm.backend.emitLive({ type: "doubt", refused: FORBID }); }); await waitFor(() => expect(closed()).toBeInTheDocument()); expect(asked()).toBe(1);
  }, 20_000);
});
const FORBID = new CrmError("CRM_FORBIDDEN", "You don't have access to do that. Ask a workspace admin.");

describe("once the team is open again", () => {
  const SHUT = /Northwind Studio doesn’t have the CRM any more\./, stage = () => document.querySelector(".kcs-stage")!.textContent;
  const at = async (to: (crm: ReturnType<typeof makeTestCrm>) => string) => { const crm = makeTestCrm(); h.says = paid(team(true)); show(crm, to(crm)); await waitFor(() => expect(inside()).toBe(true), { timeout: 8000 }); h.says = paid(team(false)); return crm; };
  it("the red line at a field goes, and so does the one in the form for a new record, with everything in it still there", async () => {
    let crm = await at((c) => `/crm/o/people/${c.backend.recordByName("Samir Garland").id}`); vi.spyOn(crm.backend, "saveRecords").mockRejectedValueOnce(FORBID);
    fireEvent.click(await screen.findByRole("button", { name: /^(Edit|Set|Add) Job title/ }, { timeout: 8000 })); const box = await screen.findByRole("textbox", { name: "Job title" }); fireEvent.change(box, { target: { value: "Head of sailcloth" } });
    await act(async () => { fireEvent.keyDown(box, { key: "Enter" }); await new Promise((r) => setTimeout(r, 60)); }); expect(stage()).toMatch(SHUT);
    await answer(paid(team(true))); expect(stage()).not.toMatch(SHUT); expect(says()).toContain("Northwind Studio has the CRM again"); afresh();

    crm = await at(() => "/crm/o/companies"); vi.spyOn(crm.backend, "saveRecords").mockRejectedValue(FORBID); fireEvent.click((await screen.findAllByRole("button", { name: /^(New|Add|Create).*compan/i }, { timeout: 8000 }))[0]!);
    const win = await screen.findByRole("dialog"), name = win.querySelector<HTMLElement>("input, textarea")!; fireEvent.change(name, { target: { value: "Gantry Works" } });
    await act(async () => { fireEvent.click([...win.querySelectorAll("button")].find((b) => /^Add company/.test(b.textContent ?? ""))!); await new Promise((r) => setTimeout(r, 60)); }); expect(win.textContent).toMatch(SHUT);
    await answer(paid(team(true))); expect(win.textContent).not.toMatch(SHUT); expect(win.querySelector("[role=alert]")).toBeNull(); expect(name).toHaveValue("Gantry Works"); expect(name.isConnected).toBe(true);
  }, 40_000);
  it("and what couldn't be read while it was closed is read", async () => {
    const crm = await at((c) => `/crm/o/people/${c.backend.recordByName("Samir Garland").id}`), stop = holdPlace(() => true); await answer(paid(team(false))); const notes = vi.spyOn(crm.backend, "notes");
    act(() => go({ page: "notes" })); await act(async () => { await new Promise((r) => setTimeout(r, 150)); }); expect(notes).not.toHaveBeenCalled(); expect(stage()).toMatch(SHUT);
    await answer(paid(team(true))); await waitFor(() => expect(notes).toHaveBeenCalled()); await waitFor(() => expect(stage()).not.toMatch(SHUT)); stop();
  }, 20_000);
});

describe("what's written in the form that asks for it", () => {
  const field = () => screen.findByLabelText<HTMLTextAreaElement>(/What do you need it for\?/), again = () => { cleanup(); __forgetAccess(); __forgetCrmPlan(); show(); };
  it("is there when they come back, for that team only, until it's sent or they sign out", async () => {
    h.teams = [[W, "Northwind Studio", "owner"], [G, "Gantry Works", "owner"]]; h.says = paid(team(false), team(false, {}, G)); show(); fireEvent.change(await field(), { target: { value: "For our suppliers" } });
    again(); expect(await field()).toHaveValue("For our suppliers");
    fireEvent.click(screen.getByRole("button", { name: /workspaces/ })); await act(async () => { fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: /Gantry Works/ })); }); expect(await field()).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: /workspaces/ })); await act(async () => { fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: /Northwind Studio/ })); }); expect(await field()).toHaveValue("For our suppliers");
    clearCrmData(); again(); expect(await field()).toHaveValue("");
    fireEvent.change(await field(), { target: { value: "For our suppliers" } }); await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Ask for the CRM" })); }); await screen.findByRole("heading", { name: "We’ve got your request" }); expect(JSON.stringify({ ...sessionStorage })).not.toContain("suppliers");
  });
});

describe("a link to one of the CRM's tasks, sent while the team had it", () => {
  const T = "00000000-0000-4000-8000-000000000077", link = `/crm/tasks/${T}?ws=${W}`, at = () => window.location.pathname + window.location.search;
  it("goes on to the task in Kanbo, where it still is: on the website and in the app, and Back doesn't lead round in a circle", async () => {
    for (const app of [false, true]) {
      if (app) inApp();
      const left = vi.fn(); window.addEventListener(AREA_EVENT, left); const pages = window.history.length; show(makeTestCrm(), link);
      await waitFor(() => expect(at()).toBe(`/?task=${T}`)); expect(left).toHaveBeenCalledTimes(1); expect(window.history.length).toBe(pages); window.removeEventListener(AREA_EVENT, left); afresh();
    }
  });
  it("not before it's known that it's closed, and an open team's opens in the CRM", async () => {
    kept(team(false)); let give = (_: unknown) => {}; h.says = () => new Promise((r) => { give = r; }); show(makeTestCrm(), link); await act(async () => {}); expect(at()).toContain("/crm/tasks/");
    await act(async () => { give(paid(team(true))); }); await waitFor(() => expect(inside()).toBe(true)); expect(at()).toContain("/crm/tasks/");
  });
  it("pressed on the closed page too (a notice); any other page of the CRM says what's so", async () => {
    show(); await waitFor(() => expect(closed()).toBeInTheDocument()); expect(at()).toBe("/crm/notifications");
    act(() => go({ page: "tasks" })); expect(closed()).toBeInTheDocument(); act(() => go({ page: "tasks", id: T })); await waitFor(() => expect(at()).toBe(`/?task=${T}`));
  });
  it("…and opened again while they write on that page, it's the CRM's own once more", async () => {
    show(); const field = await screen.findByLabelText(/What do you need it for\?/); fireEvent.change(field, { target: { value: "For our suppliers" } }); await answer(paid(team(true)));
    act(() => go({ page: "tasks", id: T })); expect(at()).toContain("/crm/tasks/"); expect(field).toHaveValue("For our suppliers");
  });
  it("somebody who is writing about it as it closes stays where they are", async () => {
    h.says = paid(team(true)); show(makeTestCrm(), link); await waitFor(() => expect(inside()).toBe(true)); const stop = holdPlace(() => true); await answer(paid(team(false)));
    expect(at()).toContain("/crm/tasks/"); expect(inside()).toBe(true); stop();
  });
});

describe("the keyboard and a screen reader", () => {
  const heard = () => screen.getAllByRole("status").map((e) => e.textContent).filter(Boolean).join("|"), at = () => document.activeElement;
  it("the closed page is announced as the CRM's own pages are, and the keyboard is in it; so is another team's", async () => {
    h.teams = [[W, "Northwind Studio", "owner"], [G, "Gantry Works", "owner"]]; h.says = paid(team(false), team(false, {}, G)); show(); await waitFor(() => expect(closed()).toBeInTheDocument());
    await waitFor(() => expect(heard()).toBe("Northwind Studio doesn’t have the CRM")); expect(at()).toBe(document.getElementById("main"));
    fireEvent.click(screen.getByRole("button", { name: /workspaces/ })); await act(async () => { fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: /Gantry Works/ })); }); expect(heard()).toBe("Gantry Works doesn’t have the CRM"); expect(at()).not.toBe(document.body);
  });
  it("sent: on the heading of the answer. Ask again: in the field. Refused: still on the button. Opened: in the CRM", async () => {
    show(); const ask = await screen.findByRole("button", { name: "Ask for the CRM" }); h.asks = { data: null, error: { code: "57014", message: "no" } }; ask.focus(); await act(async () => { fireEvent.click(ask); }); expect(screen.getByRole("alert")).toBeInTheDocument(); expect(at()).toBe(ask);
    h.asks = { data: { ok: true, asked: "2027-01-01" }, error: null }; await act(async () => { fireEvent.click(ask); }); const got = screen.getByRole("heading", { name: "We’ve got your request" }); expect(at()).toBe(got);
    const more = screen.getByRole("button", { name: "Ask again" }); more.focus(); await act(async () => { fireEvent.click(more); }); expect(at()).toBe(screen.getByLabelText(/What do you need it for\?/));
    (at() as HTMLElement).blur(); await answer(paid(team(true))); await waitFor(() => expect(inside()).toBe(true)); expect(at()).toBe(document.getElementById("main"));
  });
  it("a colleague asks while they're elsewhere on the page: it's said, and the keyboard stays where it is", async () => {
    show(); await screen.findByRole("button", { name: "Ask for the CRM" }); const menu = screen.getByRole("button", { name: /workspaces/ }); menu.focus(); await answer(paid(team(false, { asked: "2027-01-01" }))); expect(heard()).toContain("We’ve got your request"); expect(at()).toBe(menu);
  });
});

describe("in the phone app", () => {
  it("the closed page opens by itself, also with a call still to be logged: there's nothing to write on it", async () => {
    inApp(); show(); await waitFor(() => expect(closed()).toBeInTheDocument()); const stop = holdPlace(() => true); await answer(paid(team(true))); expect(says()).not.toContain("has the CRM now"); await waitFor(() => expect(inside()).toBe(true)); stop();
  });
  it("Scan a card is offered from here too: nothing before there's an answer, and not where no team's CRM is open", async () => {
    inApp(); let give = (_: unknown) => {}; kept(team(true)); h.says = () => new Promise((r) => { give = r; }); show(makeTestCrm(), "/crm?scan=1"); await waitFor(() => expect(inside()).toBe(true)); expect(phone.said).toEqual([]);
    await act(async () => { give(paid(team(true))); }); expect(phone.said).toEqual([true]); await answer(paid(team(false))); expect(phone.said).toEqual([true, false]); afresh(); phone.said.length = 0;
    h.says = paid(team(false)); show(makeTestCrm(), "/crm?scan=1"); await waitFor(() => expect(closed()).toBeInTheDocument()); expect(phone.said).toEqual([false]); afresh(); phone.said.length = 0;
    h.teams = [[W, "Northwind Studio", "owner"], [G, "Gantry Works", "member"]]; h.says = paid(team(false), team(true, {}, G)); show(makeTestCrm(), `/crm?ws=${W}&scan=1`); await waitFor(() => expect(closed()).toBeInTheDocument()); expect(phone.said).toEqual([true]);
  });
});

describe("refused by the database, though they're on the team", () => {
  const refused = () => { const crm = makeTestCrm(); vi.spyOn(crm.backend, "boot").mockRejectedValue(OWN); return show(crm); };
  it("asks once more, and then it's the closed page", async () => {
    const says = [LOST, paid(team(false))]; h.says = () => says.shift() ?? paid(team(false)); refused(); await waitFor(() => expect(closed()).toBeInTheDocument()); expect(asked()).toBe(2); expect(document.body.textContent).not.toContain("own team");
  });
  it("or, with no answer, that it couldn't be checked just now; and the answer counts when it comes", async () => {
    h.says = LOST; refused(); expect(await screen.findByRole("heading", { level: 1, name: "We couldn’t check that just now" })).toBeInTheDocument(); expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument(); expect(document.body.textContent).not.toContain("own team"); expect(asked()).toBe(2);
    await answer(paid(team(false))); expect(closed()).toBeInTheDocument();
  });
  it("with the switch off it says what it always said", async () => {
    h.says = { data: { paid: false, teams: [] }, error: null }; refused(); expect(await screen.findByRole("heading", { level: 1, name: "You can't open this CRM" })).toBeInTheDocument(); expect(document.body.textContent).toContain("own team");
  });
});
