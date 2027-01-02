/* Deleted a moment before signing out: it has to go while there's still somebody to send it as. The real sign-out and the real calendar,
   with a pretend Supabase that says no once the session has ended. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../../auth/AuthProvider";
import { pageNav } from "../../auth/localData";
import type { CalendarConnection, ExternalEvent } from "../../data/types";
import { finishCalendar } from "./atSignOut";
import { forgetCalendar, useCalendar } from "./useCalendar";

const h = vi.hoisted(() => {
  const log: string[] = [], s = { session: { user: { id: "u1", email: "ada@people.example", user_metadata: {} } } as unknown, hangs: false };
  return { log, s, auth: { storageKey: "sb-x-auth-token", getSession: async () => ({ data: { session: s.session } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), getUser: async () => ({ data: { user: { id: "u1" } }, error: null }), signOut: async () => { log.push("signed out"); s.session = null; return { error: null }; } } };
});
vi.mock("../supabase", () => ({ isSupabaseConfigured: true, supabase: { auth: h.auth, functions: { invoke: async () => ({ data: {}, error: null }) } } }));
vi.mock("../push", () => ({ watchPushSession: () => () => undefined, disablePush: async () => undefined }));
vi.mock("../../data/store", () => ({
  CalendarError: class extends Error { constructor(m: string, public status = 0, public reason?: string) { super(m); } }, cleanEvent: (e: unknown) => e,
  store: { flushQueue: async () => 0, calendarEvents: async () => ({ events: [{ id: "a", ref: "a", title: "Call", start: "2027-03-10T09:00:00Z", end: "2027-03-10T10:00:00Z", allDay: false, provider: "google", connectionId: "c", calendarId: "primary" } satisfies ExternalEvent], warnings: [] }),
    calendarSender: async () => async (action: string) => { h.log.push(h.s.session ? action : `${action}: 401`); if (!h.s.session) throw new Error("unauthorized"); return h.s.hangs ? new Promise(() => undefined) : { ok: true }; } },
}));
afterEach(() => { forgetCalendar(); vi.useRealTimers(); });

const mine = [{ id: "c", provider: "google", accountEmail: "ada@people.example", selectedCalendars: null, canWrite: true }] as CalendarConnection[];
function Page() {
  const { signOut } = useAuth(), d = useCalendar("2027-03-08", "2027-03-14", "Europe/London", mine);
  return <><button onClick={() => { for (const e of d.events) d.remove(e).sent.catch(() => undefined); }}>delete {d.events.length}</button><button onClick={signOut}>sign out</button></>;
}
it("is sent before the session ends", async () => {
  const away = vi.spyOn(pageNav, "restart").mockImplementation(() => { h.log.push("page reloads"); window.dispatchEvent(new Event("pagehide")); });
  render(<AuthProvider><Page /></AuthProvider>); const b = await screen.findByText("delete 1"); await act(async () => { b.click(); });
  act(() => screen.getByText("sign out").click()); await waitFor(() => expect(h.log).toContain("page reloads"));
  expect(h.log).toEqual(["delete", "signed out", "page reloads"]); away.mockRestore();
});
it("nobody waits for ever, nor at all when there's nothing to send", async () => {
  await finishCalendar(); h.s.session = {}; h.s.hangs = true; render(<Page />, { wrapper: AuthProvider }); const b = await screen.findByText("delete 1"); await act(async () => { b.click(); });
  const t = Date.now(); await finishCalendar(80); expect(Date.now() - t).toBeLessThan(2000);
  const again = Date.now(); await finishCalendar(60_000); expect(Date.now() - again).toBeLessThan(2000);   // ("Sign out of all devices" comes by twice: what didn't answer isn't waited for again)
});
