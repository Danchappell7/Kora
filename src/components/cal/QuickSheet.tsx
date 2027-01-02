/* KANBO — Calendar: something new: an event or a task, in a few words or with everything about it. Beside the days on a computer, where its
   block moves with what's typed; from below on a phone. */
import { useMemo, useRef, useState } from "react";
import { getProject } from "../../data/data";
import { eventCalendarKey, shownCalendar } from "../../lib/calendars";
import { dayFull, instantOf } from "../../lib/cal/days";
import { draftSays, formOfDraft, inputOf, madeTitle, oftenOf, readSays, refuseWords, taskOf, withForm, withMakes, withSpot, withTitle } from "../../lib/cal/draft";
import { isEmail, namedIn } from "../../lib/cal/people";
import { clashWords, dayWords } from "../../lib/cal/words";
import { Button, DateChip, Icon, IconButton, PersonFace, projectIdentity, Segmented } from "../primitives";
import { useToast } from "../Toast";
import { Item, letGo, Pick, TimeField, unasked, unread } from "./panel/bits";
import { EventFields, Row } from "./panel/EventForm";
import { Frame, fromLeft } from "./panel/Frame";
import { LengthPick } from "./panel/TaskDetails";
import { Title } from "./panel/Title";
import { NOT_ADDED, type QuickProps } from "./parts";
import "./panels.css";

export function QuickSheet(p: QuickProps) {
  const { draft: d, onDraft, data, zone, prefs, today, narrow, readOnly, people } = p, toast = useToast(), box = useRef<HTMLTextAreaElement>(null), /** on its way, and what: its title, when it begins, its calendar */ [going, setGoing] = useState<{ title: string; start: number; cal: string } | null>(null), busy = useRef(false);
  const all = data.accounts.flatMap((a) => a.calendars), cals = all.filter((c) => c.canWrite), cal = cals.find((c) => c.key === d.cal) ?? cals[0], ask = data.accounts.find((a) => a.mayAsk), event = d.makes === "event";
  /** it was written while there was a calendar for it: it stays an event, and whether it's a task is theirs to say */
  const nowhere = "There's no calendar Kanbo can add this to. It's kept as it is.";
  const form = formOfDraft(d, zone), read = readSays(d, zone, { today, twelve: prefs.twelve }), often = event || d.more?.read?.rule ? null : oftenOf(d, zone), outlook = cal?.provider === "microsoft", name = madeTitle(d, today);
  const named = event ? namedIn(name, people.filter((x) => x.id !== p.me && isEmail(x.email)), form.people.map((g) => g.email)) : [];
  const clash = useMemo(() => {
    if (!event || d.spot.minute == null || form.free) return "";
    const start = instantOf(d.spot.day, d.spot.minute, zone);
    // (the event this form is making is among them before the form has gone, under an id of the page's own at first. Only one is left out: another just like it still stands in the way)
    const own = data.events.find((e) => (d.key && e.ref === d.key) || (going && e.title === going.title && Date.parse(e.start) === going.start && eventCalendarKey(e) === going.cal));
    return clashWords(start, start + d.spot.length * 60_000, data.events.filter((e) => e !== own && !e.allDay && !e.free && e.mine !== "no" && shownCalendar(e, p.hidden)).map((e) => ({ title: e.title || "something", start: Date.parse(e.start), end: Date.parse(e.end) })));
  }, [event, d.spot, d.key, going, form.free, zone, data.events, p.hidden]);
  const send = async () => {
    if (busy.current) return;
    if (!event) { if (!name) { box.current?.focus(); return; } p.onMakeTask(taskOf(d, today)); return; }
    if (!cal) { toast.error(nowhere); return; }
    const input = inputOf(d, zone, today);
    busy.current = true; setGoing({ title: input.title, start: "start" in input.when ? Date.parse(input.when.start) : 0, cal: cal.key });
    try { await p.onMakeEvent(cal.key, input, form.people.length ? { tell: !d.more?.quiet } : undefined); }
    catch (e) { toast.error(e instanceof Error && e.message ? e.message : "Couldn't save that. Please try again.", NOT_ADDED); }   // (and it's all there still)
    finally { busy.current = false; setGoing(null); }
  }, newest = useRef(send); newest.current = send;
  const keep = () => { if (!busy.current && !unread() && !unasked()) void newest.current(); };
  const more = (x: Partial<NonNullable<typeof d.more>>) => onDraft({ ...d, more: { ...d.more, ...x } }), proj = d.more?.projectId ? getProject(d.more.projectId) : undefined, who = people.find((x) => x.id === (d.more?.assigneeId ?? p.me));
  const spot = (x: Partial<typeof d.spot>) => onDraft(withSpot(d, { ...d.spot, ...x }, today));
  const foot = <div className="kcp-save"><div><Button size="sm" variant="ghost" onClick={p.onClose}>Cancel</Button><Button size="sm" variant="primary" loading={!!going} kbd="⏎" onClick={keep}>{event ? "Add event" : "Add task"}</Button></div></div>;
  return (
    <Frame place={p.fit?.detail ?? "beside"} label={event ? "New event" : "New task"} onClose={p.onClose} foot={foot} left={fromLeft(d.spot.day, p.days, p.prefs.view)} initialFocus={box}>
      <div onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); p.onClose(); } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); letGo(); keep(); } }}>
        <div className="kcp-head">{(cal || event) && !readOnly ? <Segmented options={[{ value: "event", label: "Event" }, { value: "task", label: "Task" }]} value={d.makes} onChange={(makes) => { onDraft({ ...withMakes(d, makes, today, zone), cal: d.cal ?? cal?.key ?? null }); box.current?.focus(); }} ariaLabel="What it is" /> : <span>{event ? "New event" : "New task"}</span>}
          <span className="kcp-gap" />{!narrow && <IconButton icon="x" size="sm" label="Close" onClick={p.onClose} />}</div>
        {!cal && <div className="kcp-may"><p>{event ? nowhere : ask ? "Kanbo can only read your calendars, so this makes a task." : all.length ? "Your calendars can't be changed from here, so this makes a task." : "This makes a task. Connect a calendar to make events too."}</p>
          {ask ? <Button size="sm" onClick={() => { data.allowWriting(ask.id).catch((x) => toast.error(x instanceof Error && x.message ? x.message : "Couldn't open that. Please try again.")); }}>Let Kanbo change it</Button> : !all.length && <Button size="sm" onClick={p.onOpenSettings}>Connect a calendar</Button>}</div>}
        <Title box={box} autoFocus value={d.title} placeholder={event ? "What is it? “Lunch with Ada 1pm”" : "What needs doing?"} onChange={(t) => onDraft(withTitle(d, t, today, zone))} onEnter={keep} />
        {p.kept && p.onKept && !draftSays(d) && <p className="kcp-read"><span>{p.kept.sent ? `Kanbo kept “${p.kept.title.trim() || "No title"}”.` : `“${p.kept.title.trim() || "No title"}” isn't added yet.`}</span><button type="button" className="kcp-link" onClick={() => { p.onKept!(); window.requestAnimationFrame(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }); }}>Go on with it</button></p>}
        {read && <p className="kcp-read"><Icon name="clock" size={12} sw={2} /><span>{read}</span><button type="button" className="kcp-link" onClick={() => { onDraft(refuseWords(d, today)); box.current?.focus(); }}>Leave it as words</button></p>}
        {event ? <>
          <EventFields p={p} form={form} set={(f) => onDraft(withForm(d, f, zone, today))} can invite cal={cal} cals={cals} onCal={(key) => onDraft({ ...d, cal: key })}
            suggest={<>{named.map((x) => <button key={x.id} type="button" className="kcp-ask" onClick={() => onDraft(withForm(d, { ...form, people: [...form.people, { email: x.email, name: x.name }] }, zone, today))}><Icon name="plus" size={12} sw={2} />Ask {x.name}</button>)}
              {form.people.length > 0 && (outlook ? <p className="kcp-hint">Outlook emails them an invitation.</p> : <label className="kcp-allday"><input type="checkbox" checked={!d.more?.quiet} onChange={(e) => more({ quiet: e.target.checked ? undefined : true })} />Email them an invitation</label>)}</>} />
          {clash && <p className="kcp-hint kcp-indent" role="status">{clash}.</p>}
        </> : <div className="kcp-fields">
          <Row icon="clock" label="When" top>
            <div className="kcp-when"><DateChip label="Day" value={d.spot.day} tone="plain" onChange={(day) => { if (day) spot({ day, days: undefined }); }} />
              {d.spot.minute != null && <><TimeField label="Time" value={d.spot.minute} twelve={prefs.twelve} narrow={narrow} onChange={(minute) => spot({ minute })} /><LengthPick value={d.spot.length} onChange={(length) => spot({ length })} /></>}</div>
            <div className="kcp-when"><button type="button" className="kcp-link" onClick={() => spot({ minute: d.spot.minute == null ? 540 : null, days: undefined })}>{d.spot.minute == null ? "Give it a time" : "Any time that day"}</button></div>
            {often && <div className="kcp-when"><small>{often.says}.</small>{often.recurrence && <button type="button" className="kcp-link" onClick={() => more({ form: { ...d.more?.form, repeat: null } })}>Only once</button>}</div>}
          </Row>
          <Row icon="folder" label="Project"><Pick label="Project" quiet width={232} text={<>{proj && <span className="kcp-dot" style={{ "--c": projectIdentity(proj).fill } as React.CSSProperties} aria-hidden="true" />}{proj?.name ?? "Project"}</>}>{(close) => p.projects.map((x) => <Item key={x.id} on={x.id === d.more?.projectId} onClick={() => { more({ projectId: x.id }); close(); }}><span className="kcp-dot" style={{ "--c": projectIdentity(x).fill } as React.CSSProperties} aria-hidden="true" />{x.name}</Item>)}</Pick></Row>
          <Row icon="user" label="Person"><Pick label="Person" quiet width={220} text={<><PersonFace id={who?.id} name={who?.name} size={18} />{who ? (who.id === p.me ? "You" : who.name) : "You"}</>}>{(close) => people.map((x) => <Item key={x.id} on={x.id === (d.more?.assigneeId ?? p.me)} onClick={() => { more({ assigneeId: x.id }); close(); }}><PersonFace id={x.id} name={x.name} size={18} />{x.name}</Item>)}</Pick></Row>
          <Row icon="notes" label="Notes" top><textarea className="kfield kcp-bare" aria-label="Notes" placeholder="Add notes" rows={Math.max(1, (d.more?.notes ?? "").split("\n").length)} value={d.more?.notes ?? ""} onChange={(e) => more({ notes: e.target.value })} /></Row>
        </div>}
        <span className="sr-only" role="status">{d.spot.minute == null ? dayFull(d.spot.day) : `${dayWords(d.spot.day, today)}`}</span>
      </div>
    </Frame>
  );
}
