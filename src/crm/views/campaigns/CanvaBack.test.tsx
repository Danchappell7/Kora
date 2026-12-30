/* Back from Canva: what it sends in the address is taken off it before anything else, it's finished once, and whoever set off finds their way back. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAllChunks } from "../../../lib/lazyLoad";
import { CrmError } from "../../data/backend";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { CanvaBack } from "./CanvaBack";
import { openPage } from "./testPage";
import { atCanva, canvaTrip, tripOver } from "./useCanva";

beforeAll(loadAllChunks, 60_000);
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); tripOver(); vi.unstubAllGlobals(); vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });

const YES = { ready: true, connected: true, name: "Ada" };
let n = 0;
/** They land on the page with what Canva sent, as `with_` has the server answer it. */
function land(query = "", with_: (t: TestCrm) => unknown = () => {}) {
  const state = `state-${++n}`, seen: string[] = [];
  const page = openPage(`/campaigns?${query || `canva=finish&canva_state=${state}&canva_code=secret-${n}&ws=ws-foundrise`}`, {}, (_, t) => { with_(t); const real = t.backend.mktCanvaFinish; t.backend.mktCanvaFinish = async (...a) => { seen.push(window.location.href); return real(...a); }; });
  return { ...page, state, /** the address as it was when the server was asked */ seen };
}
const well = (t: TestCrm) => vi.spyOn(t.backend, "mktCanvaFinish").mockResolvedValue(YES), fails = (e: Error) => (t: TestCrm) => vi.spyOn(t.backend, "mktCanvaFinish").mockRejectedValue(e);
const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
/** What the tab they set off from hears of it. */
const note = () => JSON.parse(localStorage.getItem("kanbo-canva")!) as [string, number, string];
function leaving() { const went = vi.fn(), real = window.location; vi.stubGlobal("location", new Proxy({} as Location, { get: (_, k) => (k === "assign" ? went : Reflect.get(real, k)) })); return went; }

describe("the address", () => {
  it("has nothing of Canva's left in it before anything is asked, and keeps the rest", async () => {
    const p = land("", well); expect(window.location.href).not.toMatch(/canva|secret/); expect(window.location.search).toBe("?ws=ws-foundrise"); expect(await screen.findByText("Canva is connected")).toBeInTheDocument(); expect(p.seen).toHaveLength(1); expect(p.seen[0]).not.toMatch(/canva_|secret/);
  });
  it("loses all of it, whatever it says, and only a finished one is taken for one", () => {
    const at = (query: string) => { window.history.replaceState({ kept: 1 }, "", `/crm/campaigns?${query}#top`); const trip = canvaTrip(); tripOver(); return trip; };
    expect(at("canva=finish&canva_state=a&canva_code=b&page=2")).toEqual({ state: "a", code: "b" }); expect(window.location.search + window.location.hash).toBe("?page=2#top"); expect(window.history.state).toEqual({ kept: 1 });
    expect(at("canva=error&canva_state=a&canva_code=b")).toEqual({ state: "", code: "" }); expect(at("canva=finish")).toEqual({ state: "", code: "" }); expect(at("canva_code=b&canva_new_thing=c")).toBeNull(); expect(window.location.search).toBe("");
    window.history.replaceState({}, "", "/crm/campaigns?canvas=big"); expect(canvaTrip()).toBeNull(); expect(window.location.search).toBe("?canvas=big");
  });
  it("only Canva's own is Canva's", () => {
    for (const to of ["https://www.canva.com/", "https://www.canva.com/api/oauth/authorize?a=b"]) expect(atCanva(to), to).toBe(true);
    for (const to of ["http://www.canva.com/", "https://canva.com.evil.example/", "https://evil.example/https://www.canva.com/", "https://www.canva.com:8443/", "https://ada:x@www.canva.com/", "//www.canva.com/", "javascript:alert(1)//www.canva.com", ""]) expect(atCanva(to), to).toBe(false);
  });
});

describe("it went well", () => {
  it("the page they came from hears of it, and this tab can be closed", async () => {
    let say!: (x: typeof YES) => void; const p = land("", (t) => vi.spyOn(t.backend, "mktCanvaFinish").mockReturnValue(new Promise((ok) => { say = ok; }))); expect(screen.getByText("Connecting your Canva…").closest("[role=status]")).not.toBeNull(); await act(async () => say(YES));
    expect(await screen.findByText("Canva is connected")).toBeInTheDocument(); expect(screen.getByText("You can close this tab. The page you came from carries on by itself.")).toBeInTheDocument(); expect(note()).toEqual([p.t.workspaceId, expect.any(Number), ""]);
    await press("Go to Campaigns"); expect(await screen.findByRole("button", { name: "New campaign" })).toBeInTheDocument(); expect(screen.queryByText("Canva is connected")).toBeNull();
  });
  it("is asked once, though React shows everything twice while Kanbo is being worked on: a code works once", async () => {
    const t = makeTestCrm(), ask = well(t); render(<StrictMode><CanvaBack trip={{ state: "twice", code: "x" }} onDone={() => {}} /></StrictMode>, { wrapper: t.Wrapper }); expect(await screen.findByText("Canva is connected")).toBeInTheDocument(); expect(ask.mock.calls).toEqual([["twice", "x"]]);
  });
  it("when it had to be this tab, there's a way back to where they were, and only to a page of ours", async () => {
    sessionStorage.setItem("kanbo-canva-from", "/crm/campaigns/8"); land("", well); expect(await screen.findByText("You can choose from your designs now.")).toBeInTheDocument(); const went = leaving(); await press("Back to where you were"); expect(went).toHaveBeenCalledWith("/crm/campaigns/8"); expect(sessionStorage.getItem("kanbo-canva-from")).toBeNull(); vi.unstubAllGlobals(); cleanup();
    sessionStorage.setItem("kanbo-canva-from", "https://evil.example/crm"); land("", well); expect(await screen.findByRole("button", { name: "Go to Campaigns" })).toBeInTheDocument();
  });
});

describe("it didn't", () => {
  it("they said no there: nothing's asked of the server, and it can be tried again in this same tab", async () => {
    const p = land("canva=error&ws=ws-foundrise", (t) => { Object.defineProperty(t.backend, "kind", { value: "supabase" }); vi.spyOn(t.backend, "mktCanvaStart").mockResolvedValue("https://www.canva.com/api/oauth/authorize?state=b"); }); const words = "It was cancelled at Canva, or it took too long. Nothing was connected.";
    expect(await screen.findByRole("alert")).toHaveTextContent(`Canva isn’t connected${words}`); expect(p.seen).toEqual([]); expect(note()[2]).toBe(words); const opened = vi.spyOn(window, "open"), went = leaving(); await press("Try again"); await waitFor(() => expect(went).toHaveBeenCalledWith("https://www.canva.com/api/oauth/authorize?state=b")); expect(opened).not.toHaveBeenCalled();
  });
  it("the server says why, and both tabs know: this one, and the one they set off from", async () => {
    land("", fails(new CrmError("CRM_INVALID", "This link has expired. Connect Canva again."))); expect(await screen.findByRole("alert")).toHaveTextContent("This link has expired. Connect Canva again."); expect(note()[2]).toBe("This link has expired. Connect Canva again.");
    await press("Go to Campaigns"); expect(await screen.findByRole("button", { name: "New campaign" })).toBeInTheDocument();
  });
  it("no answer came: the same question goes again, and they needn't go back to Canva", async () => {
    const p = land("", (t) => vi.spyOn(t.backend, "mktCanvaFinish").mockRejectedValueOnce(new CrmError("OFFLINE", "You’re offline.")).mockResolvedValue(YES)); expect(await screen.findByRole("alert")).toHaveTextContent("You’re offline."); await press("Try again"); expect(await screen.findByText("Canva is connected")).toBeInTheDocument(); expect(p.seen).toHaveLength(2); expect(note()[2]).toBe("");
  });
  it("the answer was lost, though it's connected: asked again, a code that's used up is no reason to send them back to Canva", async () => {
    const used = (t: TestCrm) => { vi.spyOn(t.backend, "mktCanvaFinish").mockRejectedValueOnce(new CrmError("OFFLINE", "You’re offline.")).mockRejectedValue(new CrmError("CRM_INVALID", "This link has expired. Connect Canva again.")); };
    land("", (t) => { used(t); vi.spyOn(t.backend, "mktCanva").mockResolvedValue(YES); }); expect(await screen.findByRole("alert")).toHaveTextContent("You’re offline."); await press("Try again"); expect(await screen.findByText("Canva is connected")).toBeInTheDocument(); expect(note()[2]).toBe(""); cleanup();
    // it isn't, or that can't be found out either: then it's what the server said
    for (const is of [async () => ({ ...YES, connected: false }), async () => { throw new CrmError("OFFLINE", "You’re offline."); }]) { land("", (t) => { used(t); vi.spyOn(t.backend, "mktCanva").mockImplementation(is); }); await press("Try again"); await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Canva isn’t connectedThis link has expired. Connect Canva again.")); expect(note()[2]).toBe("This link has expired. Connect Canva again."); cleanup(); }
  });
  it("one that's refused the first time is refused, whatever was connected before", async () => {
    land("", (t) => { fails(new CrmError("CRM_INVALID", "This link has expired. Connect Canva again."))(t); vi.spyOn(t.backend, "mktCanva").mockResolvedValue(YES); }); expect(await screen.findByRole("alert")).toHaveTextContent("Canva isn’t connected");
  });
  it("it can't be tried again either: that's said in its place", async () => {
    land("canva=error", (t) => { vi.spyOn(t.backend, "mktCanvaStart").mockRejectedValue(new CrmError("OFFLINE", "You’re offline.")); }); await press("Try again"); await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Canva isn’t connectedYou’re offline."));
  });
});
