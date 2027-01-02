/* ============================================================
   KANBO — /admin › New people (0068). Whether a new account waits for
   you or starts straight away, how many may come in a day, and everyone
   who came by themselves and hasn't been approved yet: what costs money
   or reaches strangers stays closed to them until you do. Nothing shows
   until 0068 has run.
   ============================================================ */
import { useCallback, useEffect, useId, useState } from "react";
import { store } from "../../data/store";
import { reportError } from "../../lib/monitoring";
import { notYet } from "../../lib/newPeople";
import { supabase } from "../../lib/supabase";
import { Button, Icon, Pill, Segmented } from "../primitives";
import "./newPeoplePanel.css";

interface Person { id: string; name: string; email: string; came_at: string; how: "self" | "invited"; via: string | null; asked: boolean; /** people in with the mark by their invitation: approved along with them */ brought?: number }
interface Door { open: boolean; limit: number; full: boolean; today: number; waiting: number; total: number; people: Person[]; /** the switch is there, but who came couldn't be read */ no_list?: boolean }
const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const missing = (e: { code?: string; message?: string }) => ["42883", "PGRST202"].includes(e.code ?? "") || /could not find/i.test(e.message ?? "");
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const AGAIN = "That didn’t work. Try again in a moment.";

/** The server's code has to know about new people too, or what's closed to them wouldn't be. "old" is an answer only the
 *  code from before gives: it takes the question for an invitation without a number (400). Anything else says nothing
 *  about the code: no connection, signed out, the function down. */
async function serverCode(): Promise<"ready" | "old" | "no answer"> {
  const { data, error } = await supabase!.functions.invoke("invite-member", { body: { ping: "door" }, timeout: 15_000 });
  if (error) return error.name === "FunctionsHttpError" && (error.context as { status?: number } | undefined)?.status === 400 ? "old" : "no answer";
  return (data as { door?: number } | null)?.door === 1 ? "ready" : "old";
}

export function NewPeoplePanel({ onChanged }: { onChanged?: () => void }) {
  const [door, setDoor] = useState<Door | null>(null);
  const [state, setState] = useState<"loading" | "off" | "failed" | "ready">("loading");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const [limit, setLimit] = useState("");
  const id = useId();
  const take = (d: Door) => { setDoor(d); setLimit(String(d.limit)); setState("ready"); };
  const load = useCallback(async () => {
    if (!supabase) { setState("off"); return; }
    const { data, error: e } = await supabase.rpc("admin_door");
    if (e) { if (!missing(e)) reportError(e, { op: "admin_door" }); setState(missing(e) ? "off" : "failed"); return; }
    take(data as Door);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const doing = async (what: string, go: () => Promise<string>) => {
    if (busy) return;
    setBusy(what); setError(""); setSaid("");
    try { setSaid(await go()); }
    catch (e) { const closed = notYet(e); if (!closed) reportError(e, { op: `new people: ${what.split(":")[0]}` }); setError(closed ?? AGAIN); }
    finally { setBusy(null); }
  };
  const save = (open: boolean | null, n: number | null, done: string) => doing(open === null ? "limit" : "switch", async () => {
    const code = open ? await serverCode() : "ready";
    if (code !== "ready") {
      setError(code === "old" ? "Renew the server’s functions first: Step 31 in DEPLOYMENT.md has the command. Until then the AI would be open to everyone."
        : "Couldn’t reach Kanbo’s server to check that it’s ready, so nothing has changed. Try again in a moment.");
      return "";
    }
    const { data, error: e } = await supabase!.rpc("admin_door_set", { p_open: open, p_limit: n });
    if (e) throw e;
    take(data as Door);
    return done;
  });
  const approve = (p: Person) => doing(`approve:${p.id}`, async () => {
    // somebody who asked hears back: approving the request writes to them
    const ask = p.asked ? (await store.listAccessRequests()).find((r) => r.status === "pending" && r.email.trim().toLowerCase() === p.email.toLowerCase()) : undefined;
    const wrote = ask ? await store.approveAccessRequest(ask.id) : false;
    if (!ask) { await store.adminSetApproved(p.id, true); await store.adminLog("approve", p.email || p.id, "Approved access"); }
    await load(); onChanged?.();
    return `${p.email} is approved${p.brought ? `, and so ${p.brought === 1 ? "is the person" : `are the ${p.brought.toLocaleString("en-GB")} people`} they invited. Nothing is closed to them any more.` : ", and nothing is closed to them any more."}${wrote ? " We’ve written to them." : ""}`;
  });
  const suspend = (p: Person) => doing(`suspend:${p.id}`, async () => {
    await store.adminSetSuspended(p.id, true); await store.adminLog("suspend", p.email || p.id, "Suspended");
    await load(); onChanged?.();
    return `${p.email} is suspended. You can undo that under Accounts.`;
  });

  if (state === "loading" || state === "off") return null;
  const n = Number(limit), good = Number.isInteger(n) && n >= 1 && n <= 10_000;
  return (
    <section id="new-people" className="glass kdoor" aria-labelledby={`${id}-t`}>
      <div className="kdoor-head">
        <Icon name="users" size={16} />
        <h2 id={`${id}-t`}>New people</h2>
        {door && door.total > 0 && <Pill tone="neutral">{door.total.toLocaleString("en-GB")} not approved yet</Pill>}
      </div>
      {state === "failed" && <p className="kdoor-p" role="alert">Couldn’t load this. <Button size="sm" onClick={() => void load()}>Try again</Button>{" "}
        {/* (however little can be read, it can always be turned off) */}
        <Button size="sm" variant="ghost" loading={busy === "switch"} onClick={() => void save(false, null, "New people wait for you again. Whoever is in stays in.")}>Make new people wait for me</Button></p>}
      {door && (
        <>
          <p className="kdoor-p">When somebody makes an account without an invitation:</p>
          <Segmented ariaLabel="When somebody makes an account" value={door.open ? "open" : "wait"}
            options={[{ value: "wait", label: "I approve each one" }, { value: "open", label: "Start straight away" }]}
            onChange={(v) => { if ((v === "open") !== door.open) void save(v === "open", null, v === "open" ? "New people start straight away." : "New people wait for you again. Whoever is in stays in."); }} />
          <p className="kdoor-p kdoor-quiet">{door.open
            ? "They get a space of their own at once. The AI, connecting Google, Outlook and other apps, sending email, public links and large files stay closed until you approve them, and there’s a limit to what they can add in a day. They can invite five people a day. Anybody who had an account before the invitation, or whom you’ve approved, is asked before they join; an account made after it joins by itself. One mailbox gets one account until you approve it, and one company’s domain at most a quarter of the day’s number."
            : "They see a page that says they’re waiting, and you approve them below."}{door.waiting > 0 && (door.open
            ? ` ${count(door.waiting, "person who waited from before comes", "people who waited from before come")} in when they next open Kanbo, unless you’ve turned them down.`
            : ` ${count(door.waiting, "person is", "people are")} waiting now.`)}</p>
          {door.open && door.full && (
            <p className="kdoor-full" role="status"><Icon name="clock" size={16} /> That’s {count(door.today, "new account", "new accounts")} today, as many as you allow. Until midnight, new people wait for you as before; raise the number to let them in now.</p>
          )}
          <form className="kdoor-limit" onSubmit={(e) => { e.preventDefault(); if (good && n !== door.limit) void save(null, n, `At most ${n.toLocaleString("en-GB")} a day now.`); }}>
            <label htmlFor={`${id}-n`}>New accounts a day, at most</label>
            <input id={`${id}-n`} className="kdoor-n" type="number" inputMode="numeric" min={1} max={10000} value={limit} onChange={(e) => setLimit(e.target.value)} aria-invalid={!good || undefined} aria-describedby={`${id}-h`} />
            <Button size="sm" type="submit" disabled={!good || n === door.limit} loading={busy === "limit"}>Save</Button>
            <span id={`${id}-h`} className="kdoor-quiet">{good ? `${door.today.toLocaleString("en-GB")} so far today` : "Choose a number between 1 and 10,000"}</span>
          </form>
        </>
      )}
      <div role="status">{said && <p className="kdoor-p">{said}</p>}</div>
      {error && <p className="kdoor-err" role="alert">{error}</p>}
      {door?.no_list && <p className="kdoor-p" role="alert">The list of who came couldn’t be read, so nobody is shown here. The switch above works. <Button size="sm" onClick={() => void load()}>Try again</Button></p>}
      {door && door.people.length > 0 && (
        <ul className="kdoor-list" aria-label="Not approved yet">
          {door.people.map((p) => (
            <li key={p.id}>
              <div className="kdoor-who">
                <b>{p.name || p.email}</b>
                <span>{[p.name && p.email, p.how === "invited" ? `Invited${p.via ? ` by ${p.via}` : ""}, who isn’t approved either` : "Came by themselves", when.format(new Date(p.came_at))].filter(Boolean).join(" · ")}</span>
                {!!p.brought && <span>Approving them also approves {p.brought === 1 ? "the person" : `the ${p.brought.toLocaleString("en-GB")} people`} they invited.</span>}
              </div>
              {p.asked && <Pill tone="accent">Asked for approval</Pill>}
              <div className="kdoor-acts">
                <Button size="sm" variant="ghost" aria-label={`Suspend ${p.email}`} loading={busy === `suspend:${p.id}`} onClick={() => void suspend(p)}>Suspend</Button>
                <Button size="sm" aria-label={`Approve ${p.email}`} loading={busy === `approve:${p.id}`} onClick={() => void approve(p)}>Approve</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {door && door.total > door.people.length && <p className="kdoor-p kdoor-quiet">The newest {door.people.length} of {door.total.toLocaleString("en-GB")} are shown.</p>}
    </section>
  );
}
