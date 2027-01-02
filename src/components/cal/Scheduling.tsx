/* KANBO — Calendar: booking links, where somebody else picks a time: the list of yours, who has booked, and making one
   (booking/BookingDesk). Nothing at all until this server can take bookings. */
import { useEffect, useRef, useState } from "react";
import { bookUrl } from "../../lib/booking";
import { dayAt } from "../../lib/cal/days";
import { eventCalendarKey, shownCalendar } from "../../lib/calendars";
import { copyText } from "../rituals/shared";
import { Icon } from "../primitives/Icon";
import { Button, IconButton, Sheet } from "../primitives/kit";
import { Popover } from "../primitives/Popover";
import { useToast } from "../Toast";
import { writableOf } from "./booking/BookingDesk";
import { deletion, dropBooking, keepBooking, load, openDesk, turn, useDesk } from "./booking/desk";
import { asText, fresh, lineOf, mailTo, standing, TROUBLE, whenOf, wishOf, type Booking, type Kind, type Link, type LinkDraft } from "./booking/links";
import { Fold } from "./panel/bits";
import type { PanelProps } from "./parts";
import "./booking/booking.css";

const FEW = 4;
export function Scheduling(p: PanelProps) {
  const { data, prefs, zone, today, now } = p, { ready, links, bookings } = useDesk(p.me), toast = useToast(), [all, setAll] = useState(false), [going, setGoing] = useState<ReadonlySet<string>>(new Set<string>()), [cancel, setCancel] = useState<Booking | null>(null);
  // (an account was connected or taken out: the links that look in it are open or closed by that)
  const ids = data.accounts.map((a) => a.id).sort().join(), had = useRef(ids);
  useEffect(() => { if (had.current && had.current !== ids) void load(p.me, true); had.current = ids; }, [ids, p.me]);
  if (!ready) return null;
  const writable = writableOf(p), home = writable.find((c) => c.key === prefs.defaultCal) ?? writable.find((c) => c.primary) ?? writable[0], ask = data.accounts.find((a) => a.mayAsk);
  // (a link that goes in a calendar, and no accounts: they aren't here yet, and it's no time to say there are none)
  const waiting = !data.accounts.length && links.some((l) => l.connection_id);
  const say = (x: unknown) => toast.error((x as Error).message);
  // (to its day, and the meeting itself is chosen there, if it's been fetched: on a day that's shown already nothing else would say it was pressed)
  const see = (b: Booking) => {
    const at = Date.parse(b.starts_at), e = data.events?.find((x) => !x.allDay && Date.parse(x.start) === at && (x.title === b.title || x.attendees?.some((a) => a.email.toLowerCase() === b.guest_email.toLowerCase())));
    p.onGo(dayAt(at, zone)); if (!e) return;
    if (p.fit && p.fit.side !== "beside") p.fit.onSide(false);
    if (!shownCalendar(e, p.hidden)) p.onHide(eventCalendarKey(e));
    p.onChoose?.(e.id);
  };
  // (the panel this is in lies over the days on a smaller screen, and the form has to be seen)
  const begin = (d: LinkDraft) => { if (p.fit && p.fit.side !== "beside") p.fit.onSide(false); openDesk(d); };
  const make = (kind: Kind) => begin(fresh(kind, p.zones?.home ?? zone, data.accounts.flatMap((a) => a.calendars), home));
  const copy = async (what: string, said: string) => { if (await copyText(what)) toast.success(said); else toast.error("Couldn’t copy that. Open the link’s page and copy its address."); };
  const remove = (l: Link) => {
    const go = deletion(l);
    setGoing((g) => new Set(g).add(l.id)); const back = () => setGoing((g) => { const n = new Set(g); n.delete(l.id); return n; });
    toast.action(`Deleted “${l.title}”`, "Undo", back, { onExpire: () => { void go().catch(say).finally(back); } });
  };
  const shown = links.filter((l) => !going.has(l.id)), coming = bookings.filter((b) => b.state === "booked" && Date.parse(b.ends_at) > now), some = all ? coming : coming.slice(0, FEW);
  return (
    <Fold name="booking" title="Booking links" folded={prefs.folded} onFold={(folded) => p.onPrefs({ folded })}><div className="kdesk-side">
      {writable.length ? (
        <div className="kdesk-make"><Button size="sm" onClick={() => make("once")}>Share times</Button><Button size="sm" onClick={() => make("weekly")}>Booking link</Button></div>
      ) : waiting ? null : (
        <div className="kdesk-empty"><p>{ask ? "Somebody picks a time that’s free, and Kanbo puts it in your calendar. It has to be allowed to add events first." : data.accounts.length ? "Somebody picks a time that’s free, and it goes in your calendar. None of the calendars here can be added to." : "Connect a calendar, and others can pick a time that’s free in it."}</p>
          <Button size="sm" onClick={() => (ask ? void data.allowWriting(ask.id).catch(say) : p.onOpenSettings())}>{ask ? "Let Kanbo change this calendar" : "Calendars in Settings"}</Button></div>
      )}
      {shown.length > 0 && <ul className="kdesk-links">{shown.map((l) => <Row key={l.id} l={l} bookings={bookings} now={now} onEdit={() => begin(l)} onTurn={(on) => void turn(l, on).then(() => toast.success(on ? "It takes bookings again" : "It takes no more bookings. What’s booked stays"), say)} onRemove={() => remove(l)}
        onCopy={() => void copy(bookUrl(l.code), "Link copied")} onText={() => void copy(asText(l, prefs.twelve, now, bookings), "Copied")} />)}</ul>}
      {coming.length > 0 && <>
        <h4>Booked with you</h4>
        <ul className="kdesk-booked">{some.map((b) => (
          <li key={b.id}><button type="button" onClick={() => see(b)} title={b.title}><strong>{b.guest_name || "Somebody"}</strong><span>{whenOf(b.starts_at, zone, today, prefs.twelve)}{wishOf(b).owner ? (wishOf(b).guest ? " · you both want to cancel" : " · not cancelled yet") : wishOf(b).guest ? " · wants to cancel" : b.unseen ? " · not in your calendar" : b.series ? " · repeats now" : ""}</span></button><IconButton icon="more" size="sm" label={`The booking of ${b.guest_name || "somebody"}`} onClick={() => setCancel(b)} /></li>))}</ul>
        {coming.length > FEW && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? "Fewer" : `All ${coming.length}`}</Button>}
      </>}
      {cancel && <About b={bookings.find((b) => b.id === cancel.id) ?? cancel} {...p} onClose={() => setCancel(null)} />}
    </div></Fold>
  );
}

function Row({ l, bookings, now, onEdit, onTurn, onRemove, onCopy, onText }: { l: Link; bookings: Booking[]; now: number; onEdit(): void; onTurn(on: boolean): void; onRemove(): void; onCopy(): void; onText(): void }) {
  const [menu, setMenu] = useState(false), anchor = useRef<HTMLButtonElement>(null), s = standing(l, bookings, now);
  const item = (icon: Parameters<typeof Icon>[0]["name"], label: string, run: () => void, danger?: boolean) => <button type="button" role="menuitem" className="kmenu-item" data-tone={danger ? "danger" : undefined} onClick={() => { setMenu(false); run(); }}><Icon name={icon} size={16} sw={1.75} />{label}</button>;
  return (
    <li data-standing={s}>
      <button type="button" className="kdesk-link" onClick={onEdit}><strong>{l.title}</strong><span>{lineOf(l, s)}</span></button>
      <IconButton icon="copy" size="sm" label={`Copy the link of ${l.title}`} onClick={onCopy} />
      <IconButton ref={anchor} icon="more" size="sm" label={`More for ${l.title}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} />
      {s === "trouble" && <p>{l.connection_id ? TROUBLE[l.trouble ?? "calendar"] : "The calendar this goes in isn’t connected any more. Connect its account again in Settings, or open this link and choose another one."}</p>}
      <Popover open={menu} anchorRef={anchor} onClose={() => setMenu(false)} align="end" label={l.title} minWidth={200}>
        {item("pen", "Change it", onEdit)}{item("arrowUpRight", "See the page", () => window.open(bookUrl(l.code), "_blank", "noopener"))}{item("message", "Copy as text", onText)}
        {item(l.is_on ? "pause" : "play", l.is_on ? "Turn it off" : "Turn it on", () => onTurn(!l.is_on))}<hr className="kmenu-sep" />{item("trash", "Delete", onRemove, true)}
      </Popover>
    </li>
  );
}

/** One booking: who, what they wrote, and cancelling it. */
function About({ b, zone, today, prefs, onGo, onClose }: PanelProps & { b: Booking; onClose(): void }) {
  const wish = wishOf(b), guest = b.guest_name || "Your guest", toast = useToast(), [sure, setSure] = useState(false), [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { await dropBooking(b, reason.trim()); toast.success("Cancelled. They get an email about it"); onClose(); } catch (e) { toast.error((e as Error).message); setBusy(false); } };
  const keep = async () => { setBusy(true); try { await keepBooking(b); toast.success(wish.guest ? `Taken back. ${guest} still wants to cancel` : "It’s on as planned"); onClose(); } catch (e) { toast.error((e as Error).message); setBusy(false); } };
  // (one that repeats isn't cancelled from here: it's theirs to delete that day)
  const acts = b.series ? <><Button variant="ghost" onClick={onClose}>Close</Button><Button variant="primary" onClick={() => { onClose(); onGo(dayAt(Date.parse(b.starts_at), zone)); }}>Open it in the Calendar</Button></>
    : <><Button variant="ghost" disabled={busy} onClick={() => setSure(true)}>Cancel the meeting</Button>{wish.owner ? <Button variant="primary" loading={busy} onClick={() => void keep()}>Keep the meeting</Button> : <Button variant="primary" onClick={onClose}>Close</Button>}</>;
  return (
    <Sheet open onClose={onClose} label={`${b.title} with ${b.guest_name}`} title={b.guest_name || b.title} width={420}
      footer={<div className="kdesk-foot">{sure && !b.series ? <><Button onClick={() => setSure(false)} disabled={busy}>Keep it</Button><Button variant="danger" loading={busy} onClick={() => void go()}>Cancel the meeting</Button></> : acts}</div>}>
      {sure && !b.series ? <label className="kdesk-field"><span>Why, if you like</span><textarea className="kfield" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /><span className="kdesk-hint">{guest} can read it on the page of their booking.</span></label> : (
        <>
        {b.series ? <p className="kdesk-lost">This has become a repeating meeting, so Kanbo leaves it to you.{wish.guest ? ` ${guest} wants to cancel it.` : ""} To call it off, delete that day in the Calendar: that tells your guest too.</p>
          : b.leaving ? <p className="kdesk-lost">{!wish.owner ? `${guest} wants to cancel this` : wish.guest ? `You and ${guest} both want to cancel this` : "You asked to cancel this"}, and your calendar didn’t say that it’s gone, so it’s still on. Kanbo tries again when you’re here. Or delete it in the calendar itself: that tells your guest too.</p>
          : b.wants_out ? <p className="kdesk-lost">{guest} wants to cancel this, and Kanbo couldn’t change your calendar. Delete it there, or connect the account again in Settings.</p>
          : b.unseen && <p className="kdesk-lost">Kanbo can’t find this in your calendar any more. If it’s still on, look for it there: its time may have changed.</p>}
        <dl className="kdesk-about">
          <dt>When</dt><dd>{whenOf(b.starts_at, zone, today, prefs.twelve)}</dd><dt>What</dt><dd>{b.title}</dd>
          {b.guest_email && <><dt>Email</dt><dd><a href={mailTo(b.guest_email)}>{b.guest_email}</a></dd></>}
          {b.join_url && <><dt>Call</dt><dd><a href={b.join_url} target="_blank" rel="noopener noreferrer">Join</a></dd></>}{b.place && <><dt>Where</dt><dd>{b.place}</dd></>}
          {b.answer && <><dt>{b.question || "Answer"}</dt><dd>{b.answer}</dd></>}{b.note && <><dt>Note</dt><dd>{b.note}</dd></>}
        </dl></>
      )}
    </Sheet>
  );
}
