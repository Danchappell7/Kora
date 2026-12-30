/* ============================================================
   KANBO CRM — Campaigns: beside an email that was made somewhere else.
   Which design it is, how to change it and bring in what was changed, and
   what's left to do before it can go out: the buttons that go nowhere yet,
   the pictures without words, and the details Canva puts in as an example.
   ============================================================ */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type MutableRefObject, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { addressOf } from "../../../../supabase/functions/_shared/campaigns/render";
import type { Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon } from "../../../components/primitives";
import { shown } from "../../data/campaignPicture";
import { RelTime } from "../../kit";
import { afterPress } from "./afterPress";
import { LinkField } from "./BlockPanel";
import type { CanvaPickerProps } from "./CanvaPicker";
import { InCanva } from "./InCanva";
import { filledIn, finish, readAs, toFinish, type Again, type FilledIn, type From, type ToFinish as Todo } from "./mailFile";
import "./designer.css";
import "./canva.css";

/** An email that came in whole. They see the email, and this beside it; the code only when they ask for it. */
export function CanvaPart({ from, html, note, rest, half, onHtml, onBring, onCode, onBlocks, readOnly }: { from: From; html: string; /** what's taken out of it, when something is */ note?: ReactNode; /** what else is wrong with it */ rest?: Problem[]; half?: Half; onHtml(html: string, what: string): void; onBring(how: Pick<CanvaPickerProps, "latest" | "byFile">): void; onCode(): void; onBlocks(): void; readOnly?: boolean }): JSX.Element {
  const canvas = from.by === "canva" || !!from.id, { id, title } = from;
  return (
    <section className="kcm-cv-side" aria-label="The design">
      <header>
        <h3 tabIndex={-1} data-turned="">{title || "Your design"}</h3>
        <p>{canvas && "Made in Canva. "}{from.by === "canva" ? <>This version is from <RelTime iso={from.at} />.</> : "It came in from a file."}</p>
        {!readOnly && <InCanva design={from} onLatest={() => onBring({ latest: { id: id!, page: from.by === "canva" ? from.page : null, title } })} onFile={() => onBring({ byFile: true })} />}
      </header>
      {!readOnly && <ToFinish {...{ html, onHtml, rest, half }} canva={canvas} whole />}
      {note}
      {!readOnly && <footer>
        <p>{canvas ? "Its words are changed in Canva. Then bring it in again." : "Its words are changed where it was made. Then press “Bring in a new file”."} If anything in it has changed, Kanbo asks again where its buttons go, with the old addresses one press away.{canvas && " An address you put on a button in Canva comes along by itself."}</p>
        <p>Your address and the unsubscribe link are added at the bottom, so {canvas ? "Canva’s footer" : "a footer of its own"} can go.</p>
        <div><Button size="sm" variant="ghost" onClick={onCode}>Show the code</Button><Button size="sm" variant="ghost" onClick={onBlocks}>Use blocks instead</Button></div>
      </footer>}
    </section>
  );
}

/* ---------------- to finish ---------------- */
interface Row { kind: "links" | "pictures"; n: number; words: string; src?: string; near?: string; pic?: string; again?: Again; /** what it is now, once it's filled in */ is?: string }
const rowsOf = (t: Pick<Todo, "links" | "pictures">): Row[] => [...t.links.map((l): Row => ({ kind: "links", ...l })), ...t.pictures.map((p): Row => ({ kind: "pictures", words: "", ...p }))], keyOf = (r: Row) => r.kind + r.n;
const filledRows = (f: FilledIn): Row[] => rowsOf({ links: f.links.map(({ to, ...l }) => ({ ...l, is: to })), pictures: f.pictures.map(({ alt, ...p }) => ({ ...p, is: alt })) });
/** What's half typed, for whoever shows the list: it's there again after a look at the code, or on a phone at the email. */
export type Half = MutableRefObject<{ /** the email it's of */ shape: string; typed: [string, string][] } | null>;
/** Two with the same words, or the same picture to press. */
const isLike = (a: Row, b: Row) => a.kind === b.kind && a.words.toLowerCase() === b.words.toLowerCase() && a.src === b.src;
/** Addresses to be read: a long one without what follows its "?", or where it starts and how it ends. All of it when another one here would read the same. */
const brief = (all: string[]): string[] => {
  const cut = (x: string, n: number) => (x.length > 2 * n ? `${x.slice(0, n)}…${x.slice(-n)}` : x), ways = [(x: string) => (x.length > 60 ? cut(x.replace(/\?.*/s, "?…"), 30) : x), (x: string) => cut(x, 45), (x: string) => x], s = all.map(readAs);
  return s.map((x) => ways.map((f) => f(x)).find((y, i) => s.filter((o) => ways[i](o) === y).length === 1) ?? x);
};
const NONE: Todo = { links: [], pictures: [], sample: [] }, NOTHING = { todo: NONE, filled: [] as Row[] };
export const howMany = (t: Todo, rest: Problem[] = []): number => t.links.length + t.pictures.length + (t.sample.length ? 1 : 0) + rest.filter((p) => p.level === "stop").length;

/** What's left to do in an email made of code. What they type is in the email once they leave the field; what's done stays where it is until they've left the list, so nothing moves under the cursor. (What isn't an address isn't done, whatever the email has there still: it stays, and says why.) Under it, closed, is what's been filled in, here or by whoever made it: where each button goes is looked at before it's sent, and put right here. */
export function ToFinish({ html, onHtml, canva, whole, rest = [], half }: { html: string; onHtml(html: string, what: string): void; /** it was made in Canva, and that's where its words are changed */ canva?: boolean; /** it came in whole, and can come in again */ whole?: boolean; /** what no box can put right, in words */ rest?: Problem[]; half?: Half }): JSX.Element {
  const { todo, filled } = useMemo(() => { try { return html.trim() ? { todo: toFinish(html, true), filled: filledRows(filledIn(html)) } : NOTHING; } catch { return NOTHING; } }, [html]), rows = rowsOf(todo), left = new Set(rows.map(keyOf)), there = new Map(filled.map((r) => [keyOf(r), r.is!]));
  const /** the links and pictures it has, whatever they lead to or show */ shape = useMemo(() => [...rowsOf(todo), ...filled].map((r) => [keyOf(r), r.words, r.src, r.near, r.pic].join("\n")).sort().join("\n\n"), [todo, filled]);
  const [draft, setDraft] = useState<Record<string, { v?: string; turn: number } | undefined>>(() => (half?.current?.shape === shape ? Object.fromEntries(half.current.typed.map(([k, v]) => [k, { v, turn: 0 }])) : {})), [near, setNear] = useState({ keys: false, pointer: false }), [open, setOpen] = useState(false), [back, setBack] = useState<string | null>(null), /** of several like it, the first that got an address: all of them can have it */ [first, setFirst] = useState<Record<string, string | undefined>>({});
  const list = useRef(rows), had = useRef(filled), mine = useRef(html), turn = useRef(0), /** it's been the same email since then */ since = useRef(0), head = useRef<HTMLHeadingElement>(null), shaped = useRef(shape), /** what a press is filling in, all in one step */ pressed = useRef<string[]>([]);
  // changed from somewhere else (an undo, a newer version of it): it's another list, and what was typed for the old one is nobody's
  const other = html !== mine.current;
  if (other) { mine.current = html; turn.current++; if (shape !== shaped.current) since.current = turn.current; }
  shaped.current = shape;
  /** What's in the box. (After an undo half an address is still being typed) */
  const typed = (r: Row): string | undefined => { const d = draft[keyOf(r)]; return d && (d.turn === turn.current || (d.turn >= since.current && r.kind === "links" && d.v?.trim() && !addressOf(d.v))) ? d.v : undefined; };
  const /** it holds something that isn't an address */ odd = (r: Row): boolean => { const v = r.kind === "links" && typed(r)?.trim(); return !!v && !addressOf(v); }, /** nor does it need a tick while it's being emptied */ right = (r: Row): boolean => !odd(r) && (r.kind !== "links" || typed(r)?.trim() !== ""), wrong = filled.filter(odd);
  if (other || (!near.keys && !near.pointer)) { list.current = wrong.length ? [...rows, ...wrong].sort((a, b) => (a.kind === b.kind ? a.n - b.n : a.kind === "links" ? -1 : 1)) : rows; had.current = wrong.length ? filled.filter((r) => !odd(r)) : filled; }
  useEffect(() => { if (half) half.current = { shape, typed: [...rows, ...filled].filter(odd).map((r) => [keyOf(r), typed(r)!]) }; });
  // (the checks' own lines, and that there's nothing left, make room for themselves: not from under a press)
  const [told, setTold] = useState(rest), many = howMany(todo, told) + wrong.length, latest = useRef({ rest, many }), [ready, setReady] = useState(!many);
  latest.current = { rest, many };
  useLayoutEffect(() => afterPress(() => setTold(latest.current.rest)), [rest.map((p) => p.level + p.message).join("\n")]);
  useLayoutEffect(() => afterPress(() => setReady(!latest.current.many)), [many]);
  const put = (all: ReadonlyMap<Row, string>, what: string) => {
    const by = (kind: Row["kind"]) => new Map([...all].filter(([r]) => r.kind === kind).map(([r, v]) => [r.n, v])), next = finish(mine.current, { links: by("links"), pictures: by("pictures") });
    if (next !== mine.current) { mine.current = next; onHtml(next, what); }
  };
  const fill = (r: Row, v: string) => { if (!pressed.current.includes(ownOf(r))) put(new Map([[r, v]]), r.kind === "links" ? "filling in a link" : "describing a picture"); };
  const ownOf = (r: Row) => `${turn.current}.${keyOf(r)}`, kindOf = (r: Row) => `${turn.current}.${r.words.toLowerCase()}\n${r.src ?? ""}`;
  const type = (r: Row, v?: string) => {
    const now = { v, turn: turn.current }; setDraft((d) => ({ ...d, [keyOf(r)]: now })); setBack((b) => (b === ownOf(r) ? null : b));
    if (v && r.kind === "links" && r.is === undefined) setFirst((f) => { const k = kindOf(r), x = list.current.find((y) => ownOf(y) === f[k]); return x && addressOf(typed(x) ?? "") ? f : { ...f, [k]: ownOf(r) }; });
  };
  // Enter: that's it, and on to the next that's empty (an address that isn't one keeps the cursor, and says why)
  const next = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement) || document.activeElement === e.target) return;
    const all = [...e.currentTarget.querySelectorAll("input")], i = all.indexOf(e.target);
    ([...all.slice(i + 1), ...all.slice(0, i)].find((x) => !x.value.trim() && !x.closest("[data-done]")) ?? head.current)?.focus();
  };
  /** One that's been filled in is changed, not taken away: left empty, it's as it was, and that's said. */
  const correct = (r: Row, v: string) => {
    type(r);
    if (!v && r.is) afterPress(() => setBack(ownOf(r))); else if (v !== r.is && v !== addressOf(r.is)) as(r, v);
  };
  /** One that's to do. Passing by an empty box says nothing. A link that's emptied again is to do again, and a picture has its words back: only the button says that it needs none. */
  const answer = (r: Row, v: string) => {
    const was = there.get(keyOf(r));
    if (v || (r.kind === "links" && !left.has(keyOf(r)))) fill(r, v); else if (was) { type(r, was); afterPress(() => setBack(ownOf(r))); }
  };
  const as = (r: Row, v: string) => { had.current = had.current.map((x) => (keyOf(x) === keyOf(r) ? { ...x, is: v } : x)); put(new Map([[r, v]]), r.kind === "links" ? "changing a link" : r.is ? "changing what a picture shows" : "describing a picture"); };
  const links = [...rows, ...filled].filter((r) => r.kind === "links").sort((a, b) => a.n - b.n), said = new Map(filled.filter((r) => r.kind === "pictures" && r.is).map((r) => [r.src!, r.is!]));
  /** What's done with one press. It doesn't leave the box they're in first: that would move what's being pressed. (The second half of a double click is nobody's: something else is under it by then) */
  const press = (f: (at: HTMLElement) => void) => ({ type: "button" as const, onMouseDown: (e: MouseEvent) => e.preventDefault(), onClick: (e: MouseEvent<HTMLElement>) => { if (e.detail < 2) f(e.currentTarget.closest("li, .kcm-cv-back")!); } });
  /** Links filled in. The keys stay where it was pressed: a box would open the keyboard of a phone. (What was half typed in one of these is gone by the time it's left. In any other box it's kept first, as a step of its own) */
  const use = (all: ReadonlyMap<Row, string>, at: HTMLElement) => {
    flushSync(() => { for (const [r, to] of all) type(r, to); });
    pressed.current = [...all.keys()].map(ownOf); at.focus({ preventScroll: true }); pressed.current = [];
    put(all, all.size > 1 ? "filling in links" : "filling in a link");
  };
  const empty = (r: Row) => left.has(keyOf(r)) && !typed(r)?.trim();
  /** those that look as they did */
  const backs = list.current.filter((r) => r.again?.same), still = backs.filter(empty), question = useId();
  const row = (r: Row, all: Row[], tick: boolean, value: string, say: (v: string) => void, none: () => void) => {
    const pics = all.filter((x) => x.kind === "pictures"), note = back === ownOf(r), link = r.kind === "links", pic = r.src ?? r.pic, to = link ? addressOf(value) : null, full = to ?? (link && r.is ? addressOf(r.is) : null);
    // (what's offered, and the address in full, change as they type, and never as the box is left: by then something further down may be being pressed)
    const again = (r.is === undefined && !to && r.again?.to) || [], which = link && whichOf(r, links, said), alike = again.length > 0 && r.again?.same && "It looks the same as before.", likes = to && r.is === undefined && first[kindOf(r)] === ownOf(r) ? all.filter((x) => x !== r && isLike(x, r)) : [], others = likes.filter(empty), each = likes.some((x) => x.again && !x.again.one);
    // (all of an address that doesn't fit in its box: the end of it is what's looked at)
    const long = full && readAs(full).length > (pic ? 26 : 34) && <span className="kcm-cv-to" data-long={readAs(full).length > 60 || undefined} aria-hidden="true">{readAs(full)}</span>;
    return (
      <li key={keyOf(r)} tabIndex={-1} data-done={tick || undefined} data-draft={value !== (there.get(keyOf(r)) ?? "") || undefined}>
        {!link ? <Words src={r.src!} which={pics.length > 1 ? `Picture ${pics.indexOf(r) + 1}. ` : ""} value={value} none={r.is === "" && !value} note={note && "The old words are back. If it needs none, press “It’s only there to look nice”."} onChange={(v) => type(r, v)} onDone={say} onNone={none} />
          : <div className={pic ? "kcm-cv-words" : undefined}>{pic && <Shot src={pic} />}
            <LinkField label={r.words ? `Where “${r.words}” goes` : r.src ? "Where this picture goes" : "Where the link without words goes"} hint={note ? <span role="alert">It has to go somewhere, so the old address is back.</span> : long || which || alike ? <>{long}{which}{which && alike && " "}{alike}</> : null} value={value} onChange={(v) => type(r, v)} onDone={say} />
            {again.map((x, i) => <button key={x} className="kcm-link kcm-cv-again" title={x} {...press((at) => use(new Map([[r, x]]), at))}>Use {brief(again)[i]} again</button>)}
            {likes.length > 0 && !each && (others.length ? <button className="kcm-link kcm-cv-again" {...press((at) => use(new Map(others.map((x) => [x, to!])), at))}>Use it for the other {others.length > 1 && `${others.length} `}{r.words ? `empty “${r.words}” button${others.length > 1 ? "s" : ""}` : others.length > 1 ? "like it" : "one like it"} too</button> : <span className="kcm-cv-again" aria-hidden="true">&nbsp;</span>)}
          </div>}
        {tick && <Icon name="check" size={14} sw={2} />}
      </li>
    );
  };
  return (
    <section className="kcm-cv-todo" aria-label="To finish">
      <h3 ref={head} tabIndex={-1}>To finish{many > 0 && <span className="kcm-cv-count" aria-hidden="true">{many}</span>}</h3>
      <p role="status" className={ready && !many ? "kcm-cv-ok" : "sr-only"}>{many ? `${many} left` : <><Icon name="check" size={14} sw={2} />Nothing left to finish.</>}</p>
      {told.map((p) => <p key={p.message} className="kcm-d-problem" data-level={p.level}><Icon name="alert" size={14} sw={1.75} /><span>{p.message}</span></p>)}
      <div className="kcm-cv-lists" onFocus={() => setNear((x) => ({ ...x, keys: true }))} onBlur={(e) => { const here = e.currentTarget; if (!here.contains(e.relatedTarget as Node | null)) afterPress((later) => { if (!later || !here.contains(document.activeElement)) setNear((x) => ({ ...x, keys: false })); }); }}
        onPointerEnter={() => setNear((x) => ({ ...x, pointer: true }))} onPointerLeave={() => setNear((x) => ({ ...x, pointer: false }))}>
        {backs.length > 1 && <div className="kcm-cv-back" tabIndex={-1}>
          <p id={question}>{still.length === 1 ? "One of these links looks the same as before. Does it still go to the same page?" : `${still.length || backs.length} of these links look the same as before. Do they still go to the same pages?`}</p>
          {still.length ? <button className="kcm-link" aria-describedby={question} {...press((at) => use(new Map(still.map((r) => [r, r.again!.same!])), at))}>Yes, use {still.length > 1 ? "their old addresses" : "its old address"}</button> : <span><Icon name="check" size={14} sw={2} />Filled in</span>}
        </div>}
        {list.current.length > 0 && <ul onKeyDown={next}>{list.current.map((r) => {
          // (one that was filled in, and holds something that isn't an address now)
          if (r.is !== undefined) return row(r, list.current, right(r), typed(r) ?? there.get(keyOf(r)) ?? r.is, (v) => correct(r, v), () => {});
          return row(r, list.current, !left.has(keyOf(r)) && right(r), typed(r) ?? "", (v) => answer(r, v), () => { type(r, ""); fill(r, ""); });
        })}</ul>}
        {had.current.length > 0 && (
          <div className="kcm-cv-had">
            <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); setBack(null); }}>Already filled in<span>{had.current.length}</span><Icon name="chevronDown" size={16} sw={1.75} /></button>
            {open && <>
              {/* (Enter: that's it, and the cursor stays) */}
              <ul aria-label="Already filled in" onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.target.focus(); }}>{had.current.map((r) => row(r, had.current, false, typed(r) ?? r.is!, (v) => correct(r, v), () => { type(r); if (r.is) as(r, ""); }))}</ul>
              {whole && <p className="kcm-d-hint">What’s in the design itself comes back when you bring it in again. If you change that here, change it {canva ? "in Canva" : "where it was made"} too.</p>}
            </>}
          </div>
        )}
      </div>
      {todo.sample.length > 0 && <p className="kcm-cv-sample">Still in it: “{todo.sample.join("”, “")}”. That’s Canva’s example. {canva ? "Change it or take it out in Canva, then bring it in again." : "Change it or take it out: your own address is at the bottom of every email."}</p>}
      {canva && <p className="kcm-d-hint">Made from a template? Its made-up name may still be in there. Look near the bottom.</p>}
    </section>
  );
}
/** Which of several with the same words this is, of all the links in the email: what's before it, in words and as a picture. (Who can't see that is told what it shows, and how far down they are) */
function whichOf(r: Row, links: Row[], said: ReadonlyMap<string, string>): ReactNode {
  const like = links.filter((x) => x.words.toLowerCase() === r.words.toLowerCase() && x.src === r.src), pic = r.src ? undefined : r.pic, shows = pic && said.get(pic), near = r.near?.replace(/[\s.,:;…]+$/, ""), n = `Number ${like.findIndex((x) => x.n === r.n) + 1} of ${like.length} with these words.`;
  if (like.length < 2) return null;
  return <>{near ? `The one after “${near}”.` : pic ? "The one after this picture." : r.words ? n : ""}{pic && <span className="sr-only">{shows && ` The picture shows “${shows}”.`} {n}</span>}</>;
}
function Shot({ src }: { src: string }) {
  const [gone, setGone] = useState(false);
  useEffect(() => setGone(false), [src]);
  return <span className="kcm-cv-shot">{gone ? <Icon name="alert" size={14} sw={1.75} /> : <img src={shown(src)} alt="" loading="lazy" onError={() => setGone(true)} />}</span>;
}
/** One picture and a box for its words: what it is, small, and what it shows. */
function Words({ src, which, value, none, note, onChange, onDone, onNone }: { src: string; /** for whoever can't see it */ which: string; value: string; /** it's been said that it's only there to look nice */ none?: boolean; note?: ReactNode; onChange(v: string): void; onDone(v: string): void; /** it says nothing: only there to look nice */ onNone(): void }) {
  return (
    <div className="kcm-cv-words">
      <Shot src={src} />
      <label><span className="kcm-d-label"><span className="sr-only">{which}</span>What this picture shows</span>
        <input className="kfield" value={value} maxLength={300} placeholder="Two people stretching" onChange={(e) => onChange(e.target.value)} onBlur={() => onDone(value.trim())} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} />
      </label>
      <button type="button" className="kcm-link" aria-pressed={none || undefined} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { if (e.detail < 2) { e.currentTarget.focus({ preventScroll: true }); onNone(); } }}>{none && <Icon name="check" size={12} sw={2} />}It’s only there to look nice</button>
      {/* (under the button: it comes as the box is left, and mustn't push away what's being pressed) */}
      {note && <p className="kcm-d-hint" role="alert">{note}</p>}
    </div>
  );
}
