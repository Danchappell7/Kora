/* Email in the phone app: offered to those who can have it, and the phone's own mail app for everybody else. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetNativeForTests } from "../../../lib/native";
import { makeTestCrm, type TestCrm } from "../../data/testkit";
import { useCrm } from "../../data/store";
import type { Crm } from "../../contracts";
import type { ShellOverlays } from "../../shell/overlays";
import { OverlaysProvider, useOverlays } from "../../shell/overlays";
import { placesFor } from "../../shell/nav";
import { emailHere } from "./mayConnect";

const w = window as { Capacitor?: unknown };
let went: string[], t: TestCrm, crm: Crm, ov: ShellOverlays, places: string[], here: boolean;
/** as somebody has it who isn't in the demo, with these mailboxes in the CRM */
const outside = (mailboxes: "none" | "theirs") => {
  t = makeTestCrm(); const real = t.backend.boot.bind(t.backend), me = t.backend.bootSync(t.workspaceId).me.id;
  Object.defineProperty(t.backend, "kind", { value: "supabase", configurable: true });
  vi.spyOn(t.backend, "boot").mockImplementation(async (id) => { const b = await real(id); return { ...b, mailboxes: mailboxes === "none" ? [] : b.mailboxes.filter((m) => m.userId !== me).concat(b.mailboxes.map((m) => ({ ...m, userId: "u-somebody" }))).slice(0, 1) }; });
};
function Probe() { crm = useCrm(); ov = useOverlays() as ShellOverlays; places = placesFor(crm).map((p) => p.id); here = emailHere(crm); return <p>there</p>; }
const show = async () => { render(<OverlaysProvider idle={false}><Probe /></OverlaysProvider>, { wrapper: t.Wrapper }); await act(async () => { await t.engine().reloadModel(); }); };

beforeEach(() => { went = []; localStorage.clear(); window.history.replaceState({}, "", "/crm"); __resetNativeForTests((to) => { went.push(to); }); });
afterEach(() => { delete w.Capacitor; __resetNativeForTests(); vi.restoreAllMocks(); });

describe("email in the phone app", () => {
  it("isn't offered where nobody can have it yet: Email opens the phone's own mail app, to the same people", async () => {
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    outside("none"); await show();
    expect(here).toBe(false); expect(places).not.toContain("emails"); expect(places).not.toContain("sequences"); expect(places).toContain("calls");
    act(() => ov.compose({ to: ["ada@acme.example", "ada@acme.example", "bo@acme.example"], subject: "Hello & welcome" }));
    await waitFor(() => expect(went).toEqual(["mailto:ada@acme.example,bo@acme.example?subject=Hello%20%26%20welcome"]));
    const people = crm.object("people")!, address = crm.attrsOf({ objectId: people.id }).find((a) => a.type === "email")!;
    const one = { ...(await t.backend.records(people.id)).find((r) => [r.values[address.id]].flat().length > 0 && r.values[address.id])! }, theirs = [one.values[address.id]].flat()[0];
    vi.spyOn(crm, "peek").mockImplementation((id) => (id === one.id ? one : undefined));
    act(() => ov.compose({ recordIds: [one.id] }));
    await waitFor(() => expect(went[1]).toBe(`mailto:${theirs}`));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("is there as soon as somebody in the CRM has a mailbox, and always on the website", async () => {
    w.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
    outside("theirs"); await show();
    expect(here).toBe(true); expect(places).toContain("emails");
    delete w.Capacitor;
    expect(emailHere({ mailboxes: [] })).toBe(true); expect(placesFor({ campaigns: false }).map((p) => p.id)).toContain("sequences");
  });
});
