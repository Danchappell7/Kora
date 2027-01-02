/* ============================================================
   KANBO — a booking link's page: /book/<code>, where somebody
   without an account chooses a time, and /booking/<token>, where they
   see it again, move it or cancel it. main.tsx draws it before
   anybody is signed in, as its own download. Nothing on it says what
   the person whose calendar it is does with the rest of their day.
   /book/demo shows it with made-up times.
   ============================================================ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  book, calendarFile, cancelBooked, dayLong, googleCalendarUrl, hoursOf, cityOf, isDemoBooking, keepBooked, keepKey, keptKey, lengthWords, LIMITS, loadBooked, loadTimes, moveBooked, newKey, twelveHours,
  type Answer, type Booked, type BookFailure, type BookingPage, type Failed, type Guest, type GuestField,
} from "../../lib/booking";
import { dayAt, localZone } from "../../lib/cal/days";
import { siteOrigin } from "../../lib/native";
import { applyPublicTheme, type BookingAt } from "../../lib/publicPage";
import { FULL_HEIGHT } from "../../lib/viewport";
import { Icon } from "../primitives/Icon";
import { KanboLogo } from "../primitives/KanboLogo";
import { Button } from "../primitives/kit";
import { Picker, useTimes, type Span } from "./Picker";
import "./book.css";

export default function BookPage({ at }: { at: BookingAt }) {
  // light unless the visitor's system is dark; and out of search engines, as it's somebody's own link
  useLayoutEffect(() => applyPublicTheme(), []);
  useEffect(() => {
    const meta = Object.assign(document.createElement("meta"), { name: "robots", content: "noindex, nofollow" });
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  const [zone, setZone] = useState(localZone), twelve = useMemo(twelveHours, []), [made, setMade] = useState<{ token: string; booked: Booked; email: string } | null>(null);
  const token = made?.token ?? ("token" in at ? at.token : null), demo = isDemoBooking(token ?? ("code" in at ? at.code : ""));
  const shown = { zone, onZone: setZone, twelve };
  return (
    <div className="kbook" style={{ height: FULL_HEIGHT }}>
      <main className="kbook-main">
        {demo && <p className="kbook-preview"><strong>Preview.</strong> These times are made up, and nothing you book here goes anywhere.</p>}
        {token ? <Own key={token} token={token} fresh={made} {...shown} />
          : <Choose code={(at as { code: string }).code} {...shown} onMade={(m) => {
            // (their own link from here on: a reload shows the booking rather than asking for another)
            window.history.replaceState(null, "", `/booking/${m.token}`); setMade(m);
          }} />}
      </main>
      <footer className="kbook-foot">
        <a className="kbook-brand" href="/" aria-label="Made with Kanbo"><KanboLogo size={16} /><span aria-hidden="true">Made with <strong>Kanbo</strong></span></a>
        <a href="/privacy">Privacy</a><a href="/terms">Terms</a>
      </footer>
    </div>
  );
}

interface Shown { zone: string; onZone(z: string): void; twelve: boolean }
const useTitle = (title: string) => useEffect(() => { const was = document.title; document.title = `${title} · Kanbo`; return () => { document.title = was; }; }, [title]);
/** a heading that takes the place of what was there says so by being looked at (now: it does already when it's first drawn) */
function useSaid<T extends HTMLElement>(when: unknown, now = false) { const ref = useRef<T>(null), first = useRef(!now); useEffect(() => { if (first.current) { first.current = false; return; } ref.current?.focus(); ref.current?.scrollIntoView?.({ block: "nearest" }); }, [when]); return ref; }

/* ---------------- whose it is, and what ---------------- */

function Owner({ owner }: { owner: BookingPage["owner"] }) {
  const [bad, setBad] = useState(false);
  if (!owner.name) return null;
  return (
    <p className="kbook-owner">
      {owner.photo && !bad ? <img src={owner.photo} alt="" width={28} height={28} referrerPolicy="no-referrer" onError={() => setBad(true)} /> : <span className="kbook-initial" aria-hidden="true">{[...owner.name][0]?.toUpperCase()}</span>}
      {owner.name}
    </p>
  );
}
const Fact = ({ icon, children }: { icon: "clock" | "phone" | "home" | "calendar" | "video" | "mail"; children: ReactNode }) => <li><Icon name={icon} size={16} sw={1.75} /><span>{children}</span></li>;
function Place({ kind, place, join }: { kind: BookingPage["placeKind"]; place: string; join?: string }) {
  if (kind === "none") return null;
  if (kind === "place") return place ? <Fact icon="home">{place}</Fact> : null;
  return <Fact icon="video">{join ? <a href={join} target="_blank" rel="noopener noreferrer">Join the video call</a> : "A video call: the link is in your invitation"}</Fact>;
}

const WRONG: Partial<Record<BookFailure, string>> = { not_found: "This link doesn’t lead anywhere", off: "Not taking bookings right now", ended: "These times are over", used: "This link has been used", cancelled: "This meeting has been cancelled" };
/** One plain sentence, and a way on where there is one. */
function Problem({ f, onRetry }: { f: Failed; onRetry(): void }) {
  const title = WRONG[f.reason] ?? (f.reason === "unsure" || f.reason === "busy" ? "Your booking may have worked" : "We couldn’t open this just now"), ref = useRef<HTMLHeadingElement>(null);
  useTitle(title);
  return (
    <section className="kbook-card kbook-alone" data-reason={f.reason}>
      <h1 className="kbook-h1" tabIndex={-1} ref={ref}>{title}</h1>
      <p className="kbook-say">{f.message}</p>
      {!WRONG[f.reason] && <div><Button size="lg" icon="refresh" onClick={onRetry}>Try again</Button></div>}
    </section>
  );
}
function Loading() {
  return <section className="kbook-card kbook-wait" aria-busy="true"><p className="sr-only" role="status">Loading…</p><div><span className="kskel" /><span className="kskel" /><span className="kskel" /></div><span className="kskel" /></section>;
}

/* ---------------- choosing ---------------- */

const EMPTY: Guest = { name: "", email: "", note: "", answer: "", website: "" };
function Choose({ code, zone, onZone, twelve, onMade }: Shown & { code: string; onMade(m: { token: string; booked: Booked; email: string }): void }) {
  const [length, setLength] = useState<number | undefined>(), [start, setStart] = useState<number | null>(null), [guest, setGuest] = useState(EMPTY), [told, setTold] = useState<string | null>(null), [over, setOver] = useState<Failed | null>(null), kept = useState(() => keptKey(code))[0], [key, setKey] = useState(() => kept ?? newKey());
  const ask = useCallback((s: Span) => loadTimes(code, s, length), [code, length]), t = useTimes(ask, zone), page = t.page;
  const len = length ?? page?.lengths[0] ?? 30, back = useSaid<HTMLHeadingElement>(start);
  useTitle(page ? page.title : "Choose a time");
  // asked for before this page was loaded, and no answer came: did it work? Until that's known there's no choosing another
  const [waits, setWaits] = useState<Failed | "asking" | null>(kept ? "asking" : null), alive = useRef(true);
  const find = useCallback(async () => {
    if (!kept) return;
    setWaits("asking"); const r = await loadBooked(kept); if (!alive.current) return;
    if (r.ok && r.booked.state === "booked") { keepKey(code, null); onMade({ token: kept, booked: r.booked, email: "" }); }
    else if (r.ok || r.reason === "not_found") { keepKey(code, null); setKey(newKey()); setWaits(null); }
    else setWaits(r);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { alive.current = true; void find(); return () => { alive.current = false; }; }, [find]);
  if (waits) return waits === "asking" ? <Loading /> : <Problem f={waits} onRetry={() => void find()} />;
  const gone = over ?? (t.failure && (!page || WRONG[t.failure.reason]) ? t.failure : null);
  if (gone) return <Problem f={gone} onRetry={t.again} />;
  if (!page) return <Loading />;
  return (
    <article className="kbook-card" data-step={start === null ? "pick" : "form"}>
      <header className="kbook-about">
        <Owner owner={page.owner} />
        <h1 className="kbook-h1" tabIndex={-1} ref={back}>{page.title}</h1>
        <ul className="kbook-facts">
          {start !== null && <Fact icon="calendar"><strong>{dayLong(dayAt(start, zone))}</strong><br />{hoursOf(start, start + len * 60_000, zone, twelve)}, {`${cityOf(zone)}\u00a0time`}</Fact>}
          {start !== null || page.lengths.length < 2 ? <Fact icon="clock">{lengthWords(len)}</Fact> : (
            <li className="kbook-lens" role="group" aria-label="How long">{page.lengths.map((l) => <button key={l} type="button" aria-pressed={l === len} onClick={() => setLength(l)}>{lengthWords(l)}</button>)}</li>
          )}
          <Place kind={page.placeKind} place={page.place} />
        </ul>
        {page.note && <p className="kbook-note">{page.note}</p>}
      </header>
      {start === null ? (
        <div className="kbook-side">
          {told && <p className="kbook-told" role="alert">{told}</p>}
          <Picker t={t} page={page} zone={zone} onZone={onZone} twelve={twelve} length={len} onPick={(s) => { setTold(null); setStart(s); }} />
        </div>
      ) : (
        <Details page={page} guest={guest} onGuest={setGuest} onBack={() => setStart(null)} send={async () => {
          keepKey(code, key);
          const r = await book(code, new Date(start).toISOString(), len, zone, guest, key);
          if (r.ok || !(["unsure", "busy", "unavailable", "network"] as BookFailure[]).includes(r.reason)) keepKey(code, null);
          if (r.ok) { onMade({ token: r.token, booked: r.booked, email: r.email ?? guest.email.trim() }); return null; }
          if (r.reason === "taken") { setTold(r.message); setStart(null); t.again(); return null; }
          if (WRONG[r.reason]) { setOver(r); return null; }
          return r;
        }} />
      )}
    </article>
  );
}

const ORDER: GuestField[] = ["name", "email", "answer", "note"];
function Details({ page, guest, onGuest, onBack, send }: { page: BookingPage; guest: Guest; onGuest(g: Guest): void; onBack(): void; send(): Promise<Failed | null> }) {
  const id = useId(), [busy, setBusy] = useState(false), [errors, setErrors] = useState<Failed["fields"]>({}), [told, setTold] = useState<string | null>(null), form = useRef<HTMLFormElement>(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [slow, setSlow] = useState(false);
  useEffect(() => { setSlow(false); if (!busy) return; const t = setTimeout(() => setSlow(true), 8000); return () => clearTimeout(t); }, [busy]);
  const go = async (e: FormEvent) => {
    e.preventDefault(); if (busy) return;
    setBusy(true); setTold(null); setErrors({});
    const r = await send(); if (!alive.current) return;
    setBusy(false); if (!r) return;
    const wrong = ORDER.find((k) => r.fields?.[k]);
    setErrors(r.fields ?? {}); if (!wrong) setTold(r.message);
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(wrong ? `[name="${wrong}"]` : "[role=alert]")?.focus());
  };
  const field = (k: GuestField, label: string, more: { must?: boolean; area?: boolean; type?: string; auto?: string; hint?: string }) => {
    const at = { id: id + k, name: k, className: "kbook-input", value: guest[k], maxLength: LIMITS[k], "aria-required": more.must || undefined, "aria-invalid": !!errors?.[k] || undefined, autoComplete: more.auto ?? "off",
      "aria-describedby": errors?.[k] ? id + k + "e" : more.hint ? id + k + "h" : undefined,
      onChange: (e: { target: { value: string } }) => { onGuest({ ...guest, [k]: e.target.value }); if (errors?.[k]) setErrors({ ...errors, [k]: undefined }); } };
    return (
      <div className="kbook-field">
        <label htmlFor={id + k}>{label}{!more.must && <span> (if you like)</span>}</label>
        {more.area ? <textarea rows={3} {...at} /> : <input type={more.type ?? "text"} inputMode={more.type === "email" ? "email" : undefined} spellCheck={more.type === "email" ? false : undefined} {...at} />}
        {more.hint && !errors?.[k] && <p id={id + k + "h"} className="kbook-hint">{more.hint}</p>}
        {errors?.[k] && <p id={id + k + "e"} className="kbook-err">{errors[k]}</p>}
      </div>
    );
  };
  return (
    <form ref={form} className="kbook-side kbook-form" noValidate onSubmit={go} aria-busy={busy || undefined}>
      <div><Button variant="ghost" icon="arrowLeft" onClick={onBack} disabled={busy}>Another time</Button></div>
      {told && <p className="kbook-told" role="alert" tabIndex={-1}>{told}</p>}
      {field("name", "Your name", { must: true, auto: "name" })}
      {field("email", "Your email", { must: true, type: "email", auto: "email", hint: "The invitation goes here." })}
      {page.question && field("answer", page.question, { must: page.questionMust, area: true })}
      {field("note", "Anything else", { area: true })}
      {/* nobody sees this one: only something that fills in every field does */}
      <div className="kbook-hp" aria-hidden="true"><label htmlFor={id + "w"}>Website</label><input id={id + "w"} name="website" tabIndex={-1} autoComplete="off" value={guest.website} onChange={(e) => onGuest({ ...guest, website: e.target.value })} /></div>
      <div className="kbook-acts"><Button type="submit" variant="primary" size="lg" loading={busy}>{busy ? "Booking…" : "Book it"}</Button></div>
      <p className={slow ? "kbook-hint" : "sr-only"} role="status">{slow && "The calendar is slow to answer. Keep this page open: it says so here as soon as you’re booked."}</p>
      <p className="kbook-hint">{page.owner.name || "Whoever sent you this"} sees what you write here. <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy</a></p>
    </form>
  );
}

/* ---------------- one that's been made ---------------- */

function Own({ token, fresh, zone, onZone, twelve }: Shown & { token: string; fresh: { booked: Booked; email: string } | null }) {
  const [b, setB] = useState<Booked | null>(fresh?.booked ?? null), [step, setStep] = useState<"see" | "move" | "cancel">("see"), [to, setTo] = useState<number | null>(null), [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false), [told, setTold] = useState<string | null>(null), [moved, setMoved] = useState(false), [kept, setKept] = useState(false), [keeping, setKeeping] = useState(false), id = useId();
  const ask = useCallback(async (s: Span) => { const r = await loadBooked(token, s); if (r.ok) setB(r.booked); return r; }, [token]);
  const t = useTimes(ask, zone), ref = useSaid<HTMLHeadingElement>(`${step}${to}${b?.state}${moved}${b?.leaving}${b?.wants}${kept}`, !!fresh), own = `${siteOrigin()}/booking/${token}`;
  const title = !b ? "Your booking" : b.state === "cancelled" ? "This meeting is cancelled" : step === "move" ? "Choose another time" : step === "cancel" ? (b.series ? "Can’t make it?" : "Cancel this meeting?") : b.leaving || b.wants ? "Not cancelled yet" : kept ? "It’s on as planned" : moved ? "It’s moved" : fresh ? "You’re booked" : "Your booking";
  useTitle(title);
  if (!b) return t.failure ? <Problem f={t.failure} onRetry={t.again} /> : <Loading />;
  const start = Date.parse(b.start), end = Date.parse(b.end), over = start <= Date.now(), open = b.state === "booked" && !over, page = b.leaving || b.series ? null : t.page;
  // (their own wish, which they can take back, also when the other side wants it too; and whoever it's with, in words)
  const mine = b.leaving === "guest" || b.leaving === "both" || !!b.wants, both = mine && b.leaving !== "guest" && !!b.leaving, who = b.owner.name || "whoever it’s with", theirs = b.owner.name ? `${b.owner.name}’s` : "their";
  const act = async (what: () => Promise<Answer<{ booked: Booked }>>, then: () => void) => {
    setBusy(true); setTold(null); setKept(false);
    const r = await what(); setBusy(false);
    if (r.ok) { setB(r.booked); setTo(null); setStep("see"); then(); return; }
    setTold(r.message);
    if (r.reason === "taken") setTo(null);
    if (r.reason === "taken" || r.reason === "cancelled") t.again();
    if (r.booked || r.reason === "cancelled") { setB(r.booked ?? { ...b, state: "cancelled", cancelledBy: b.leaving ?? "owner" }); setTo(null); setStep("see"); }
    // (what has become of it, and whether it was passed on, the server knows)
    if (r.reason === "cant") { setTo(null); setStep("see"); t.again(); }
  };
  const when = (s: number, e: number) => <><strong>{dayLong(dayAt(s, zone))}</strong><br />{hoursOf(s, e, zone, twelve)}, {`${cityOf(zone)}\u00a0time`}</>;
  return (
    <article className="kbook-card" data-step={step === "move" && to === null ? "pick" : "form"} data-own="">
      <header className="kbook-about">
        {step === "see" && b.state === "booked" && !over && !b.leaving && !b.wants && <span className="kbook-done" aria-hidden="true"><Icon name="check" size={18} sw={2.25} /></span>}
        <h1 className="kbook-h1" tabIndex={-1} ref={ref}>{title}</h1>
        <Owner owner={b.owner} />
        <p className="kbook-what">{b.title}</p>
        <ul className="kbook-facts" data-off={b.state === "cancelled" || undefined}>
          <Fact icon="calendar">{when(start, end)}</Fact>
          {b.state === "booked" && <Place kind={b.placeKind} place={b.place} join={b.join} />}
          {fresh?.email && b.state === "booked" && !moved && <Fact icon="mail">An invitation is on its way to {fresh.email}</Fact>}
        </ul>
        {b.state === "cancelled" && <p className="kbook-note">{b.cancelledBy === "owner" ? `${b.owner.name || "Whoever it was with"} cancelled it${b.reason ? `: “${b.reason}”` : "."}` : b.cancelledBy === "both" ? `You and ${who} both cancelled it.${b.reason ? ` They wrote: “${b.reason}”` : ""}` : "You cancelled it."} To meet after all, ask {b.owner.name || "them"} for a new time.</p>}
        {b.leaving === "guest" && !over && !told && <p className="kbook-note">You asked to cancel this, and {theirs} calendar hasn’t said that it’s gone, so it’s still on. We’ll try again. Decline the invitation in your email or calendar as well.</p>}
        {both && !over && !told && <p className="kbook-note">You and {who} both asked to cancel this, and {theirs} calendar hasn’t said that it’s gone, so it’s still on. We’ll try again. Decline the invitation in your email or calendar as well.</p>}
        {b.leaving === "owner" && !both && !over && <p className="kbook-note">{b.owner.name || "Whoever it’s with"} asked to cancel this, and their calendar hasn’t said that it’s gone, so it’s still on. Check with {b.owner.name || "them"} before you go.</p>}
        {b.series && open && !told && <p className="kbook-note">This has become a repeating meeting, so it can’t be moved or cancelled here. {b.wants ? `We’ve told ${who} that you want to cancel. ` : ""}You can answer for yourself in your own calendar: decline that day there.</p>}
        {b.wants && !b.leaving && !b.series && open && !told && <p className="kbook-note">You asked to cancel this. It couldn’t be done from here, so we’ve told {who}, and it’s still on until they take it out. Decline the invitation in your email or calendar as well.</p>}
        {b.unseen && !b.leaving && !b.wants && !over && <p className="kbook-note">We can’t find this meeting in {theirs} calendar any more. It may still be on: check with {b.owner.name || "them"}.</p>}
        {over && b.state === "booked" && <p className="kbook-note">This has begun already, so it can’t be changed here.</p>}
      </header>
      <div className="kbook-side">
        {told && <p className="kbook-told" role="alert">{told}</p>}
        {step === "move" && page && to === null ? (
          <>
            <div><Button variant="ghost" icon="arrowLeft" onClick={() => setStep("see")}>Keep it where it is</Button></div>
            <Picker t={t} page={page} zone={zone} onZone={onZone} twelve={twelve} length={Math.round((end - start) / 60_000)} now={start} onPick={(s) => { setTold(null); setTo(s); }} />
          </>
        ) : step === "move" && to !== null ? (
          <div className="kbook-form">
            <p className="kbook-say">Move it to</p>
            <ul className="kbook-facts"><Fact icon="calendar">{when(to, to + end - start)}</Fact></ul>
            <div className="kbook-acts"><Button variant="primary" size="lg" loading={busy} onClick={() => act(() => moveBooked(token, new Date(to).toISOString(), zone), () => setMoved(true))}>Move it</Button><Button size="lg" disabled={busy} onClick={() => setTo(null)}>Another time</Button></div>
          </div>
        ) : step === "cancel" ? (
          <div className="kbook-form">
            <div className="kbook-field"><label htmlFor={id}>Why<span> (if you like)</span></label><textarea id={id} className="kbook-input" rows={3} maxLength={LIMITS.reason} value={reason} onChange={(e) => setReason(e.target.value)} /><p className="kbook-hint">{b.owner.name || "Whoever it’s with"} gets to read this.</p></div>
            <div className="kbook-acts"><Button variant={b.series ? "primary" : "danger"} size="lg" loading={busy} onClick={() => act(() => cancelBooked(token, reason.trim()), () => {})}>{b.series ? "Pass it on" : "Cancel the meeting"}</Button><Button size="lg" disabled={busy} onClick={() => setStep("see")}>{b.series ? "Back" : "Keep it"}</Button></div>
          </div>
        ) : open && mine ? (
          <div className="kbook-acts">
            {!b.series && <Button size="lg" disabled={busy} loading={busy && !keeping} onClick={() => { setKeeping(false); void act(() => cancelBooked(token, ""), () => {}); }}>Try again now</Button>}
            <Button size="lg" disabled={busy} loading={busy && keeping} onClick={() => { setKeeping(true); void act(() => keepBooked(token), () => { setKept(true); setMoved(false); t.again(); }); }}>Keep the meeting</Button>
          </div>
        ) : open && b.leaving ? (
          <div className="kbook-acts"><Button size="lg" icon="refresh" onClick={t.again}>Look again</Button></div>
        ) : open && b.series ? (
          <div className="kbook-acts"><Button size="lg" onClick={() => { setTold(null); setStep("cancel"); }}>Tell {who} you can’t make it</Button></div>
        ) : open ? (
          <div className="kbook-form">
            <p className="kbook-say">Accept the invitation and it’s in your calendar. Or put it there yourself:</p>
            <div className="kbook-acts">
              <Button size="lg" icon="calendarPlus" onClick={() => window.open(googleCalendarUrl(b, own), "_blank", "noopener")}>Google Calendar</Button>
              <Button size="lg" icon="calendarPlus" onClick={() => download(calendarFile(b, own))}>Another calendar</Button>
            </div>
            <p className="kbook-say kbook-apart">{page ? "Something come up?" : b.unseen ? "Can’t make it? Say so here, and we’ll pass it on." : "Can’t make it? The time can’t be moved here any more, but it can be cancelled."}</p>
            <div className="kbook-acts">
              {(page || t.times === null) && <Button size="lg" disabled={!page} onClick={() => { setTold(null); setMoved(false); setStep("move"); }}>Change the time</Button>}
              <Button size="lg" variant="ghost" onClick={() => { setTold(null); setStep("cancel"); }}>Cancel it</Button>
            </div>
            <p className="kbook-hint">You can come back to this page: its link is in the invitation too.</p>
          </div>
        ) : null}
      </div>
    </article>
  );
}

function download(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" })), a = Object.assign(document.createElement("a"), { href: url, download: "meeting.ics" });
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
