/* ============================================================
   KANBO CRM — the first few minutes. Five steps that make a CRM useful,
   each ticked by the thing itself happening (whoever did it, wherever),
   never by a click. While the first mailbox is read it says how far it
   has got and how many people it has found. Put away with ×, with Undo.
   ============================================================ */
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { Button, Icon, IconButton, Kbd, Meter } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { chunk, lazyComponent } from "../../../lib/lazyLoad";
import { isNative } from "../../../lib/native";
import type { CrmRecord, Id, Source, Values } from "../../../../supabase/functions/_shared/crm/types";
import { useCrm, useRows, useSide } from "../../data/store";
import { OptionPill } from "../../kit";
import { CrmLink, go } from "../../router";
import { leaveForKanbo } from "../../shell/leave";
import { useOverlays } from "../../shell/overlays";
import { startedKey, usePutAway } from "../../shell/prefs";
import { ConnectCalendar } from "../email/calendar";
import { ASK_FIRST, mayConnect } from "../email/mayConnect";
import { calendarWaits, FirstRead, needsReconnect, Reconnect, useMailboxSync } from "../email/parts";

const AttributeDialog = lazyComponent(chunk(() => import("../settings/AttributeDialog")), (m) => m.AttributeDialog, "AttributeDialog");
const OBJECTS = ["companies", "people", "deals"] as const;
type Which = typeof OBJECTS[number];

/** Are these somebody's contacts, brought in: from a file, their email or another app? Or so many that they have their own way of doing it. One or two typed by hand aren't. */
const MANY = 10, BROUGHT: Source[] = ["import", "email", "calendar", "api"];
const contacts = (people: CrmRecord[]) => people.length >= MANY || people.some((r) => BROUGHT.includes(r.createdSource));

/** Which of the standard objects has ever had a record, and whether their contacts are in. `undefined` until that's known. */
export function useBegun(): { begun: (Record<Which, boolean> & { contacts: boolean }) | undefined; watch: ReactNode } {
  const crm = useCrm();
  const id = (s: Which) => crm.object(s)?.id;
  // the newest line of each one's history and the ten people changed last, not their records: quick however many there are
  const side = useSide("home:started", async (b) => {
    const x = id("people");
    const [had, people] = await Promise.all([
      Promise.all(OBJECTS.map((s) => { const x = id(s); return x ? b.changes({ objectId: x, limit: 1 }).then((c) => c.length > 0) : false; })),
      x ? b.search("", { objectIds: [x], limit: MANY }) : [],
    ]);
    return { companies: had[0], people: had[1], deals: had[2], contacts: contacts(people) };
  }, { what: "changes" });
  const { data, set } = side;
  // what's still to come is in a table with next to nothing in it, which costs nothing to keep an eye on: the step is ticked as they arrive
  const watch = data ? ([...OBJECTS, "contacts"] as const).map((s) => {
    const x = id(s === "contacts" ? "people" : s);
    return data[s] || !x || crm.level({ objectId: x }) < 1 ? null : <Watch key={s} objectId={x} has={s === "contacts" ? contacts : (all) => all.length > 0} onYes={() => set((d) => d && { ...d, [s]: true })} />;
  }) : null;
  return { begun: data, watch };
}
function Watch({ objectId, has, onYes }: { objectId: Id; has(records: CrmRecord[]): boolean; onYes(): void }) {
  const { rows } = useRows({ objectId });
  const yes = has(rows.flatMap((r) => (r.record.id.startsWith("tmp-") ? [] : r.record)));
  useEffect(() => { if (yes) onYes(); }, [yes]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/** Is there anything left to do here? Home is quieter below while there is. */
export function useStart() {
  const crm = useCrm();
  const [gone, putAway, bringBack, asked] = usePutAway(startedKey(crm.workspaceId, crm.me.id));
  const { begun, watch } = useBegun();
  const mail = crm.mailboxes.some((m) => m.userId === crm.me.id && m.enabled);
  // not everyone can connect Gmail yet: for them it isn't the thing to press first, and doesn't keep these steps here on its own
  const sure = mail || mayConnect(crm), asks = crm.functions && !sure && !gone;
  const accounts = useSide(asks ? "crm-mail-accounts" : "crm-mail-accounts:none", (b) => (asks ? b.mailAccounts() : Promise.resolve([])));
  const may = sure || (accounts.data ? mayConnect(crm, accounts.data) : accounts.state === "error" ? false : undefined);
  const team = crm.members.filter((m) => m.role !== "guest").length > 1;
  const can = (slug: string) => { const o = crm.object(slug); return !!o?.enabled && crm.level({ objectId: o.id }) >= 2; };
  const steps: { id: "email" | "people" | "company" | "deal" | "team"; done: boolean; waits?: boolean; /** somebody else has to do something first */ later?: boolean }[] = begun ? [
    { id: "email" as const, done: mail, waits: !crm.functions, later: crm.functions && !may, show: !isNative() || !!may },
    { id: "people" as const, done: begun.contacts, show: can("people") },
    { id: "company" as const, done: begun.companies, show: can("companies") },
    { id: "deal" as const, done: begun.deals, show: can("deals") },
    { id: "team" as const, done: team, show: crm.isAdmin },
  ].filter((s) => s.show) : [];
  const left = steps.filter((s) => !s.done);
  // records and a pipeline make it a going concern; inviting a teammate alone isn't worth a card on every visit
  const under = !!begun && left.some((s) => !s.waits && !s.later && s.id !== "team");
  return { steps, left, askFirst: may === false, gone, asked, putAway, bringBack, watch, showing: under && !gone, /** nothing here yet */ fresh: !!begun && !begun.companies && !begun.people && !begun.deals };
}

export function GetStarted({ start }: { start: ReturnType<typeof useStart> }) {
  const crm = useCrm();
  const toast = useToast();
  const { steps, left, askFirst, gone, asked, showing, watch } = start;
  // finished while they were looking: say so, rather than have it vanish under them
  const [seen, setSeen] = useState(false);
  useEffect(() => { if (showing) setSeen(true); }, [showing]);
  const hide = () => { start.putAway(); toast.action("Setup steps hidden", "Undo", start.bringBack); };
  if (gone) return null;
  if (!showing) {
    return <>{watch}{(seen || asked) && steps.length > 0 && (
      <section className="kcs-start" aria-label="Get started" data-finished="true">
        <header><h3><Icon name="check" size={16} sw={2} />You're set up. From here, Home shows what needs you each day.</h3><IconButton size="sm" icon="x" label="Close" onClick={start.putAway} /></header>
      </section>
    )}</>;
  }
  const next = left.find((s) => !s.waits && !s.later) ?? left[0], done = steps.length - left.length;
  return (
    <section className="kcs-start" aria-label="Get started">
      {watch}
      <header>
        <h3>Set up your CRM</h3>
        <span className="kcs-start-far"><Meter value={done} max={steps.length} width={72} tone="accent" label={`${done} of ${steps.length} steps done`} /><span aria-hidden="true">{done} of {steps.length}</span></span>
        <IconButton size="sm" icon="x" label="Hide these steps" onClick={hide} />
      </header>
      <ol>{steps.map((s) => <StepRow key={s.id} id={s.id} done={s.done} waits={!!s.waits} askFirst={askFirst} first={s === next && !s.later} admin={crm.isAdmin} />)}</ol>
    </section>
  );
}

/** A new deal from Home only needs its name: it starts at the first stage, and is theirs. */
export function firstDeal(crm: ReturnType<typeof useCrm>, objectId: Id): { objectId: Id; values: Values } {
  const values: Values = {};
  for (const a of crm.attrsOf({ objectId })) {
    if (a.defaultValue !== null) continue;                                   // the workspace has its own
    const first = a.slug === "stage" ? a.config.options?.find((o) => !o.archived)?.id : a.slug === "owner" ? crm.me.id : undefined;
    if (first) values[a.id] = first;
  }
  return { objectId, values };
}

function StepRow({ id, done, waits, askFirst, first, admin }: { id: "email" | "people" | "company" | "deal" | "team"; done: boolean; waits: boolean; /** they can't connect Gmail until somebody has added them */ askFirst: boolean; first: boolean; admin: boolean }) {
  const crm = useCrm();
  const ov = useOverlays();
  const [editing, setEditing] = useState(false);
  const deals = crm.object("deals");
  const stage = deals ? crm.attrsOf({ objectId: deals.id }).find((a) => a.slug === "stage") : undefined;
  const stages = (stage?.config.options ?? []).filter((o) => !o.archived);
  const variant = first ? "primary" : "secondary";
  const say = {
    email: { title: "Connect your email and calendar", body: waits ? "Email, AI and automations switch on once setup is finished." : askFirst ? ASK_FIRST : "Kanbo finds the people and companies you already talk to, and keeps every email and meeting with them in one place. You choose what teammates can read.",
      act: !waits && <Button size="sm" variant={askFirst ? "ghost" : variant} onClick={() => go({ page: "settings", section: "email" })}>{askFirst ? "Already added? Connect" : "Connect"}</Button> },
    people: { title: "Bring in your contacts", body: "From a spreadsheet or another CRM. You match the columns, then check everything before it's saved.", act: <Button size="sm" variant={variant} onClick={() => go({ page: "import", objectSlug: "people" })}>Import a file</Button> },
    company: { title: "Add a company", body: "One you're talking to now. Its people, deals and emails gather around it.", act: <Button size="sm" variant={variant} onClick={() => ov.createRecord({ objectId: crm.object("companies")!.id })}>Add a company</Button> },
    deal: { title: "Set up your pipeline", body: "These are the stages a deal goes through. Make them match how you work, then add your first deal.", act: <>
      {admin && stage && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Change stages</Button>}
      <Button size="sm" variant={variant} onClick={() => ov.createRecord(firstDeal(crm, deals!.id))}>Add a deal</Button>
    </> },
    team: { title: "Bring in your team", body: "Everyone in your Kanbo workspace shares this CRM. Guests can't see it.", act: <Button size="sm" variant={variant} onClick={() => leaveForKanbo("/people")}>Invite people</Button> },
  }[id];
  return (
    <li data-done={done || undefined}>
      <span className="kcs-start-mark" aria-hidden="true">{done && <Icon name="check" size={12} sw={3} />}</span>
      <div>
        <b>{say.title}{done && <span className="sr-only">, done</span>}</b>
        {!done && <p>{say.body}</p>}
        {!done && id === "deal" && stages.length > 0 && <span className="kcs-start-stages">{stages.slice(0, 6).map((o, i) => <span key={o.id}>{i > 0 && <Icon name="chevronRight" size={12} sw={2} />}<OptionPill option={o} dot /></span>)}{stages.length > 6 && <span>and {stages.length - 6} more</span>}</span>}
        {done && id === "email" && crm.functions && <><Reading /><NoCalendar /></>}
      </div>
      {!done && say.act && <span className="kcs-start-acts">{say.act}</span>}
      {editing && stage && <Suspense fallback={null}><AttributeDialog src={{ objectId: deals!.id }} attribute={stage} onClose={() => setEditing(false)} /></Suspense>}
    </li>
  );
}

/** Their email's in, but not its calendar: the other half of this step. */
function NoCalendar() {
  const crm = useCrm();
  const own = crm.mailboxes.filter((m) => m.userId === crm.me.id && m.enabled);
  if (!own.length || own.some((m) => m.calendarId || calendarWaits(m))) return null;
  return <p>Your calendar isn't connected yet. <ConnectCalendar mailbox={own[0]} className="kcs-textbtn" /></p>;
}

/** The first read of a mailbox, as it goes: how far, and who has turned up. */
function Reading() {
  const crm = useCrm();
  const { syncing, failed, done, retry } = useMailboxSync();
  const people = crm.object("people");
  if (failed.length) return needsReconnect(failed[0].error)
    ? <p role="alert">Kanbo lost its connection to {failed[0].address}. <Reconnect mailbox={failed[0]} onBack={() => retry(failed[0].id)} link="kcs-textbtn" /></p>
    : <p role="alert">{failed[0].address} couldn't be read. <button type="button" className="kcs-textbtn" onClick={() => retry(failed[0].id)}>Try again</button></p>;
  if (!syncing.length && !done.length) return null;
  if (!syncing.length) return <div className="kcs-start-read" role="status"><span><FirstRead mailbox={done[0]} link="kcs-textbtn" /></span></div>;
  return (
    <div className="kcs-start-read" role="status">
      <Meter value={syncing[0].progress} width={120} tone="accent" label={`First read of ${syncing[0].address}`} showValue />
      <span>Reading {syncing[0].address}. {people && crm.level({ objectId: people.id }) >= 1 ? <Found objectId={people.id} /> : "This can take a few minutes."}</span>
    </div>
  );
}
function Found({ objectId }: { objectId: Id }) {
  const n = useRows({ objectId }).rows.length;
  return n ? <>{n.toLocaleString("en-GB")} {n === 1 ? "person" : "people"} so far. <CrmLink className="kcs-textbtn" to={{ page: "object", slug: "people" }}>See them</CrmLink></> : <>People appear as they're found.</>;
}

/** Day one, beside the steps: four keys that make the rest quicker. */
export function Keys() {
  const ov = useOverlays();
  const mac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
  return (
    <ul className="kcs-tips">
      {[[mac ? "⌘K" : "Ctrl K", "Find a record, or do anything"], ["R", "New record"], ["T", "New task"], ["N", "New note"]].map(([k, what]) => <li key={k}><span>{what}</span><Kbd>{k}</Kbd></li>)}
      <li><button type="button" className="kcs-textbtn" onClick={ov.openShortcuts}>Every shortcut</button><Kbd>?</Kbd></li>
    </ul>
  );
}
