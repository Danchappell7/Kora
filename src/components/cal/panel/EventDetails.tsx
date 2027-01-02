/* KANBO — Calendar: one event: to read, to answer, to join, and to change. What's changed gathers here until it's saved, once. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EventAnswer } from "../../../data/types";
import { dayAt } from "../../../lib/cal/days";
import { changedIn, formOf, guestsHear, patchOf } from "../../../lib/cal/fields";
import { safeHref } from "../../../lib/cal/html";
import { isYours, nameOf, othersIn, peopleOf, sameEmail } from "../../../lib/cal/people";
import type { EventBlock } from "../../../lib/cal/types";
import { mayJoin, soonWords } from "../../../lib/cal/words";
import { calendarOf } from "../../../lib/cal/blocks";
import { Button, Icon, IconButton } from "../../primitives";
import { Popover } from "../../primitives/Popover";
import { RunMeetingButton } from "../../meetings/RunMeetingButton";
import { useToast } from "../../Toast";
import type { DetailProps } from "../parts";
import { Item, letGo, unasked, unread } from "./bits";
import { EventFields, Row } from "./EventForm";
import { Frame, fromLeft } from "./Frame";
import { takeUp, type Held } from "./held";
import { Title } from "./Title";
import { discard, edit, keepNote, noteOf, refused, renew, sending, unsavedOf, useNote, useUnsaved } from "./unsaved";
import { useDetails } from "./useDetails";
import { wrong } from "./useEdits";

const APP: Record<string, string> = { google: "Google Calendar", microsoft: "Outlook" };

/** a call Kanbo can take off again: the service's own. One that's only an address in the words or the place stays there */
const OWN_CALL = /^(Google Meet|Microsoft Teams|Teams)$/;
/** Yes, Maybe or No, with a word to whoever asked */
function Answer({ id, mine, note: was, onAnswer, outlook }: { id: string; mine: EventAnswer; note?: string; onAnswer(a: Exclude<EventAnswer, "asked">, note?: string): Promise<boolean>; outlook: boolean }) {
  const note = useNote(id), setNote = (v: string | null) => keepNote(id, v), [asked, setAsked] = useState(false), [going, setGoing] = useState<string | null>(null);
  // (emptied, the one that was there goes)
  const word = note?.trim() || (note !== null && was ? "" : undefined);
  const say = async (a: Exclude<EventAnswer, "asked">) => { setGoing(a); try { if (await onAnswer(a, word) && noteOf(id) === note) setNote(null); } finally { setGoing(null); } };
  // (opened, and nothing in it changed: there's nothing to keep, or to ask about)
  useEffect(() => () => { if (noteOf(id) === (was ?? "")) keepNote(id, null); }, [id, was]);
  return (
    <div className="kcp-answer" role="group" aria-label="Your answer">
      <div className="kcp-answers">{(["yes", "maybe", "no"] as const).map((a) => <Button key={a} size="sm" variant="secondary" aria-pressed={mine === a} loading={going === a} disabled={!!going && going !== a} onClick={() => { if (mine !== a || word !== undefined) void say(a); }}>{a === "yes" ? "Yes" : a === "maybe" ? "Maybe" : "No"}</Button>)}
        {note === null && <button type="button" className="kcp-link" onClick={() => { setAsked(true); setNote(was ?? ""); }}>Add a note</button>}</div>
      {note !== null && <input className="kfield" data-size="sm" aria-label="A note with your answer" placeholder="A note with your answer" autoFocus={asked} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && !note.trim()) { e.stopPropagation(); setNote(null); } else if (e.key === "Enter" && mine !== "asked" && !going) void say(mine); }} />}
      {note !== null && <p className="kcp-hint">Now press your answer. {outlook ? "Outlook" : "Google"} sends both.</p>}
    </div>
  );
}

export function EventDetails({ b, into, ...p }: Omit<DetailProps, "into"> & { b: EventBlock; /** it was made a moment ago, and somebody was still in this field of its form */ into?: Held | null }) {
  const [from] = useState(into);
  const { data, zone, prefs, now } = p, toast = useToast(), u = useUnsaved().get(b.event.id), { e, notes, again, newest: fetched } = useDetails(b.event, data, u?.e, !!u && u.form.notes !== formOf(u.e, u.zone).notes), [looking, setLooking] = useState(false), busy = useRef(false), asked = u?.lost === "due", saving = !!u?.sent || looking || asked;
  const start = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { if (from) start.current = takeUp(from) ?? document.querySelector<HTMLElement>(".kcal-detail, .kcp-sheet"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // (thrown away: the fields begin again, with what's half typed in them gone too: a name, a time nobody can read)
  const [fresh, setFresh] = useState(0);
  const [menu, setMenu] = useState(false), more = useRef<HTMLButtonElement>(null);
  useEffect(() => { renew(e); }, [e]);
  const form = u?.form ?? formOf(e, zone), can = !!e.canEdit && data.writes, invite = can || (!!e.canInvite && data.writes), patch = u ? patchOf(u.e, u.form, u.zone) : {}, dirty = Object.keys(patch).length > 0;
  /** typed while it could still be changed, and now it can't be saved (Kanbo may only read that account by now): it's there to read and to copy */
  const kept = dirty && !can && Object.keys(patch).some((k) => k !== "people" || !invite), typed = kept ? [patch.title !== undefined && form.title, patch.location !== undefined && form.location, patch.description !== undefined && form.notes].flatMap((t) => (t && t.trim() ? [t.trim()] : [])) : [];
  const all = data.accounts.flatMap((a) => a.calendars), cal = (can && calendarOf(b.event, new Map(all.map((c) => [c.key, c])))) || all.find((c) => c.key === b.cal), account = data.accounts.find((a) => a.id === (e.connectionId ?? cal?.connectionId)), outlook = e.provider === "microsoft", app = APP[e.provider] ?? "your calendar";
  const people = peopleOf(e), who = people.find((x) => x.organizer), others = othersIn(e), call = e.join && safeHref(e.join.url), link = safeHref(e.link), soon = !e.allDay && mayJoin(b, now), copies = all.some((c) => c.canWrite) && data.writes, clash = Object.fromEntries((u?.both ?? []).flatMap((k) => (k in patch ? [[k, patch[k]]] : []))), clashes = changedIn(clash);
  const send = async () => {
    if (saving || busy.current || !u || !dirty || kept) return;
    let it = e, what = patch;
    if (fetched && patch.description !== undefined) {
      // (somebody may have changed the notes just now: if so that's said first, as it is when they're here already)
      busy.current = true; setLooking(true);
      try { it = await fetched(); } catch (x) { toast.error(wrong(x)); return; } finally { busy.current = false; setLooking(false); }
      renew(it); const mine = unsavedOf(e.id); if (!mine || (mine.both?.includes("description") && !u.both?.includes("description"))) return;
      what = patchOf(mine.e, mine.form, mine.zone);
    }
    sending(e.id);
    // (refused, or thought better of: what was typed is there still, to try again or to copy. Saved, it's gone from there already)
    try { await p.onChange(it, what); } finally { refused(e.id); }
  }, newest = useRef(send); newest.current = send;
  const save = () => { if (!saving && !unread() && !unasked()) void newest.current(); };
  const copy = async (text: string, said: string) => { try { await navigator.clipboard.writeText(text); toast.success(said); } catch { toast.error("Couldn't copy that."); } };
  const allow = () => { if (account) data.allowWriting(account.id).catch((x) => toast.error(x instanceof Error && x.message ? x.message : `Couldn't open ${app}. Please try again.`)); };
  const off = <Button size="sm" variant="ghost" disabled={saving} onClick={() => { discard(e.id); setFresh((n) => n + 1); }}>Discard</Button>;
  const foot = dirty && (kept && !saving ? (
    <div className="kcp-save">
      <p role="status">You've changed {changedIn(patch)}, and Kanbo can't save that in this calendar now. It keeps what you typed.</p>
      <div>{off}{typed.length > 0 && <Button size="sm" icon="copy" onClick={() => { void copy(typed.join("\n\n"), "Copied what you typed"); }}>Copy it</Button>}</div>
    </div>) : (
    <div className="kcp-save">
      <p role="status">{asked ? "Seeing whether it was saved…" : saving ? "Saving…" : `You've changed ${changedIn(patch)}.`}{!saving && outlook && others.length > 0 && guestsHear(patch) && <small> Outlook emails the guests when you save.</small>}{!saving && clashes && <small> {clashes[0].toUpperCase() + clashes.slice(1)} changed in the calendar meanwhile. Saving puts yours in place of that.</small>}</p>
      <div>{off}<Button size="sm" variant="primary" loading={saving} kbd="⌘↵" onClick={save}>Save</Button></div>
    </div>));
  const fit = p.fit?.detail ?? "beside";
  return (
    <Frame place={fit} about={b.id} label={e.title || "Event"} onClose={p.onClose} foot={foot} left={fromLeft(dayAt(b.start, zone), p.days, p.prefs.view)} initialFocus={from ? start : undefined}>
      <div onKeyDown={(ev) => { if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); letGo(); save(); } }}>
        <div className="kcp-head"><span>{soon ? <b className="kcp-now">{soonWords(b, now, zone, prefs.twelve)}</b> : e.kind === "focus" ? "Focus time" : e.kind === "away" ? "Out of office" : "Event"}</span>
          {can && <IconButton icon="trash" size="sm" tone="danger" label="Delete" onClick={() => { void p.onRemove([b]); }} />}
          {(copies || others.length > 0 || link) && <IconButton ref={more} icon="more" size="sm" label="More" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />}<IconButton icon="x" size="sm" label="Close" onClick={p.onClose} /></div>
        <Popover open={menu} anchorRef={more} onClose={() => setMenu(false)} label="More" align="end" minWidth={216}>
          {copies && <Item icon="copy" onClick={() => { p.onCopy(b); setMenu(false); }}>Make a copy</Item>}
          {others.length > 0 && <Item icon="users" onClick={() => { void copy(people.map((x) => x.email).join(", "), "Copied everyone's address"); setMenu(false); }}>Copy everyone's address</Item>}
          {link && <Item icon="link" onClick={() => { void copy(link, "Link copied"); setMenu(false); }}>Copy link to event</Item>}
          {link && <Item icon="arrowUpRight" onClick={() => { window.open(link, "_blank", "noopener"); setMenu(false); }}>Open in {app}</Item>}
        </Popover>
        {can ? <Title value={form.title} placeholder="No title" onChange={(title) => edit(u?.e ?? e, { ...form, title }, u?.zone ?? zone)} onEnter={save} /> : <h3 className="kcp-title" dir="auto">{e.title || "No title"}</h3>}
        {typed.length > 0 && <div className="kcp-may kcp-typed"><p>What you typed:</p>{typed.map((t, i) => <p key={i} dir="auto">{t}</p>)}</div>}
        {call && <div className="kcp-call"><a className="kbtn" data-variant={soon ? "primary" : "secondary"} data-size="md" href={call} target="_blank" rel="noopener noreferrer"><Icon name="video" size={16} sw={1.75} /><span className="kbtn-label">Join{e.join!.name ? ` ${e.join!.name}` : ""}</span></a>
          <IconButton icon="copy" label="Copy the call's link" variant="secondary" onClick={() => { void copy(call, "Link copied"); }} />{can && form.meet && OWN_CALL.test(e.join!.name) && <IconButton icon="x" label="Take the call off" onClick={() => edit(u?.e ?? e, { ...form, meet: false }, u?.zone ?? zone)} />}{!form.meet && <span className="kcp-hint">Goes when you save</span>}</div>}
        {e.mine && data.writes && account?.canWrite && p.onAnswer && !who?.self
          ? <Row icon="check" label="Going?" top><Answer key={`a${fresh}`} id={e.id} mine={e.mine} note={people.find((x) => x.self)?.note} outlook={outlook} onAnswer={(a, note) => p.onAnswer!(e, a, note)} /></Row>
          : e.mine === "asked" && link ? <Row icon="check" label="Going?"><p className="kcp-still">You haven't answered. <a className="kcp-link" href={link} target="_blank" rel="noopener noreferrer">Answer in {app}</a></p></Row> : null}
        <EventFields key={fresh} p={p} form={form} set={(f) => edit(u?.e ?? e, f, u?.zone ?? zone)} can={can} invite={invite} e={e} cal={cal} cals={all.filter((c) => c.canWrite && !e.also?.includes(c.key) && (c.connectionId === cal?.connectionId || isYours(e)))} onCal={(key) => { void p.onMoveTo?.(e, key); }} video={call ? <></> : undefined} notes={notes === "here" ? null : { lost: notes === "lost", again }} noting={!fresh && from?.label === "Notes"} />
        {!can && (account?.mayAsk ? <div className="kcp-may"><p>Kanbo can only read this account.</p><Button size="sm" onClick={allow}>Let Kanbo change this calendar</Button></div>
          : !data.writes ? <p className="kcp-hint kcp-indent">Kanbo only reads your calendars for now. To change this, open {app}.</p>
          : who && !who.self ? <p className="kcp-hint kcp-indent">Only {p.people.find((x) => sameEmail(x.email ?? "", who.email))?.name || nameOf(who)} can change it.</p> : null)}
        {(p.meeting || p.onExtract) && !e.allDay && e.kind !== "focus" && e.kind !== "away" && <Row icon="kanbo" label="In Kanbo"><div className="kcp-kanbo">
          {p.meeting && others.length > 0 && <RunMeetingButton scope={p.meeting} label="Run this meeting" />}{p.onExtract && <Button size="sm" icon="tasks" onClick={() => p.onExtract!(e.title)} title="Write down what was said, and Kanbo finds the tasks in it">Make tasks</Button>}</div></Row>}
      </div>
    </Frame>
  );
}
