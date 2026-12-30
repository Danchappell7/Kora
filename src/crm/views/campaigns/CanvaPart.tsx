/* ============================================================
   KANBO CRM — Campaigns: beside an email that was made somewhere else.
   Which design it is, how to change it and bring in what was changed, and
   what's left to do before it can go out: the buttons that go nowhere yet,
   the pictures without words, and the details Canva puts in as an example.
   ============================================================ */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { addressOf } from "../../../../supabase/functions/_shared/campaigns/render";
import type { Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon } from "../../../components/primitives";
import { shown } from "../../data/campaignPicture";
import { RelTime } from "../../kit";
import { LinkField } from "./BlockPanel";
import type { CanvaPickerProps } from "./CanvaPicker";
import { InCanva } from "./InCanva";
import { filledIn, finish, toFinish, type FilledIn, type From, type ToFinish as Todo } from "./mailFile";
import "./designer.css";
import "./canva.css";

/** An email that came in whole. They see the email, and this beside it; the code only when they ask for it. */
export function CanvaPart({ from, html, note, rest, onHtml, onBring, onCode, onBlocks, readOnly }: { from: From; html: string; /** what's taken out of it, when something is */ note?: ReactNode; /** what else is wrong with it */ rest?: Problem[]; onHtml(html: string, what: string): void; onBring(how: Pick<CanvaPickerProps, "latest" | "byFile">): void; onCode(): void; onBlocks(): void; readOnly?: boolean }): JSX.Element {
  const canvas = from.by === "canva" || !!from.id, { id, title } = from;
  return (
    <section className="kcm-cv-side" aria-label="The design">
      <header>
        <h3 tabIndex={-1} data-turned="">{title || "Your design"}</h3>
        <p>{canvas && "Made in Canva. "}{from.by === "canva" ? <>This version is from <RelTime iso={from.at} />.</> : "It came in from a file."}</p>
        {!readOnly && <InCanva design={from} onLatest={() => onBring({ latest: { id: id!, page: from.by === "canva" ? from.page : null, title } })} onFile={() => onBring({ byFile: true })} />}
      </header>
      {!readOnly && <ToFinish {...{ html, onHtml, rest }} canva={canvas} whole />}
      {note}
      {!readOnly && <footer>
        <p>{canvas ? "Its words are changed in Canva. Then bring it in again: what you filled in here comes along." : "Its words are changed where it was made. Then press “Bring in a new file”: what you filled in here comes along."}</p>
        <p>Your address and the unsubscribe link are added at the bottom, so {canvas ? "Canva’s footer" : "a footer of its own"} can go.</p>
        <div><Button size="sm" variant="ghost" onClick={onCode}>Show the code</Button><Button size="sm" variant="ghost" onClick={onBlocks}>Use blocks instead</Button></div>
      </footer>}
    </section>
  );
}

/* ---------------- to finish ---------------- */
interface Row { kind: "links" | "pictures"; n: number; words: string; src?: string; near?: string; pic?: string; /** what it is now, once it's filled in */ is?: string }
const rowsOf = (t: Pick<Todo, "links" | "pictures">): Row[] => [...t.links.map((l): Row => ({ kind: "links", ...l })), ...t.pictures.map((p): Row => ({ kind: "pictures", words: "", ...p }))], keyOf = (r: Row) => r.kind + r.n;
const filledRows = (f: FilledIn): Row[] => rowsOf({ links: f.links.map(({ to, ...l }) => ({ ...l, is: to })), pictures: f.pictures.map(({ alt, ...p }) => ({ ...p, is: alt })) });
const NONE: Todo = { links: [], pictures: [], sample: [] }, NOTHING = { todo: NONE, filled: [] as Row[] };
export const howMany = (t: Todo, rest: Problem[] = []): number => t.links.length + t.pictures.length + (t.sample.length ? 1 : 0) + rest.filter((p) => p.level === "stop").length;

/** What's left to do in an email made of code. What they type is in the email once they leave the field; what's done stays where it is until they've left the list, so nothing moves under the cursor. Under it, closed, is what's been filled in, here or by whoever made it: where each button goes is looked at before it's sent, and put right here. */
export function ToFinish({ html, onHtml, canva, whole, rest = [] }: { html: string; onHtml(html: string, what: string): void; /** it was made in Canva, and that's where its words are changed */ canva?: boolean; /** it came in whole, and can come in again */ whole?: boolean; /** what no box can put right, in words */ rest?: Problem[] }): JSX.Element {
  const { todo, filled } = useMemo(() => { try { return html.trim() ? { todo: toFinish(html), filled: filledRows(filledIn(html)) } : NOTHING; } catch { return NOTHING; } }, [html]), rows = rowsOf(todo), left = new Set(rows.map(keyOf)), many = howMany(todo, rest);
  const [draft, setDraft] = useState<Record<string, string | undefined>>({}), [near, setNear] = useState({ keys: false, pointer: false }), [open, setOpen] = useState(false), [back, setBack] = useState<string | null>(null);
  const list = useRef(rows), had = useRef(filled), mine = useRef(html), turn = useRef(0), head = useRef<HTMLHeadingElement>(null);
  // changed from somewhere else (an undo, a newer version of it): it's another list, and what was half typed for the old one is nobody's
  if (html !== mine.current) { mine.current = html; turn.current++; list.current = rows; had.current = filled; } else if (!near.keys && !near.pointer) { list.current = rows; had.current = filled; }
  const put = (r: Row, value: string) => {
    const next = finish(mine.current, { [r.kind]: new Map([[r.n, value]]) });
    if (next !== mine.current) { mine.current = next; onHtml(next, r.is ? (r.kind === "links" ? "changing a link" : "changing what a picture shows") : r.kind === "links" ? "filling in a link" : "describing a picture"); }
  };
  const ownOf = (r: Row) => `${turn.current}.${keyOf(r)}`, type = (r: Row, v?: string) => { setDraft((d) => ({ ...d, [ownOf(r)]: v })); setBack((b) => (b === ownOf(r) ? null : b)); };
  // Enter: that's it, and on to the next that's empty (an address that isn't one keeps the cursor, and says why)
  const next = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement) || document.activeElement === e.target) return;
    const all = [...e.currentTarget.querySelectorAll("input")], i = all.indexOf(e.target);
    ([...all.slice(i + 1), ...all.slice(0, i)].find((x) => !x.value.trim() && !x.closest("[data-done]")) ?? head.current)?.focus();
  };
  /** One that's been filled in is changed, not taken away: left empty, it's as it was, and that's said. */
  const correct = (r: Row, v: string) => {
    type(r);
    if (!v && r.is) setBack(ownOf(r)); else if (v !== r.is && v !== addressOf(r.is)) as(r, v);
  };
  const as = (r: Row, v: string) => { had.current = had.current.map((x) => (keyOf(x) === keyOf(r) ? { ...x, is: v } : x)); put(r, v); };
  const links = [...rows, ...filled].filter((r) => r.kind === "links").sort((a, b) => a.n - b.n), said = new Map(filled.filter((r) => r.kind === "pictures" && r.is).map((r) => [r.src!, r.is!]));
  const row = (r: Row, all: Row[], tick: boolean, value: string, say: (v: string) => void, none: () => void) => {
    const pics = all.filter((x) => x.kind === "pictures"), note = back === ownOf(r), link = r.kind === "links", pic = r.src ?? r.pic, which = link && whichOf(r, links, said);
    // (all of an address that doesn't fit in its box: the end of it is what's looked at)
    const long = link && r.is && r.is.length > (pic ? 26 : 34) && <span className="kcm-cv-to" aria-hidden="true">{r.is.replace(/^https?:\/\//, "")}</span>;
    return (
      <li key={keyOf(r)} data-done={tick || undefined} data-draft={(!tick && value !== (r.is ?? "")) || undefined}>
        {!link ? <Words src={r.src!} which={pics.length > 1 ? `Picture ${pics.indexOf(r) + 1}. ` : ""} value={value} none={r.is === "" && !value} note={note && "The old words are back. If it needs none, press “It’s only there to look nice”."} onChange={(v) => type(r, v)} onDone={say} onNone={none} />
          : <div className={pic ? "kcm-cv-words" : undefined}>{pic && <Shot src={pic} />}
            <LinkField label={r.words ? `Where “${r.words}” goes` : r.src ? "Where this picture goes" : "Where the link without words goes"} hint={note ? <span role="alert">It has to go somewhere, so the old address is back.</span> : long ? <>{long}{which}</> : which} value={value} onChange={(v) => type(r, v)} onDone={say} />
          </div>}
        {tick && <Icon name="check" size={14} sw={2} />}
      </li>
    );
  };
  return (
    <section className="kcm-cv-todo" aria-label="To finish">
      <h3 ref={head} tabIndex={-1}>To finish{many > 0 && <span className="kcm-cv-count" aria-hidden="true">{many}</span>}</h3>
      <p role="status" className={many ? "sr-only" : "kcm-cv-ok"}>{many ? `${many} left` : <><Icon name="check" size={14} sw={2} />Nothing left to finish.</>}</p>
      {rest.map((p) => <p key={p.message} className="kcm-d-problem" data-level={p.level}><Icon name="alert" size={14} sw={1.75} /><span>{p.message}</span></p>)}
      <div className="kcm-cv-lists" onFocus={() => setNear((x) => ({ ...x, keys: true }))} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setNear((x) => ({ ...x, keys: false })); }}
        onPointerEnter={() => setNear((x) => ({ ...x, pointer: true }))} onPointerLeave={() => setNear((x) => ({ ...x, pointer: false }))}>
        {list.current.length > 0 && <ul onKeyDown={next}>{list.current.map((r) => {
          // (passing by an empty box says nothing. Emptied again, it's to do again)
          const done = !left.has(keyOf(r));
          return row(r, list.current, done, draft[ownOf(r)] ?? "", (v) => { if (v || done) put(r, v); }, () => { type(r, ""); put(r, ""); });
        })}</ul>}
        {had.current.length > 0 && (
          <div className="kcm-cv-had">
            <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); setBack(null); }}>Already filled in<span>{had.current.length}</span><Icon name="chevronDown" size={16} sw={1.75} /></button>
            {open && <>
              {/* (Enter: that's it, and the cursor stays) */}
              <ul aria-label="Already filled in" onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.target.focus(); }}>{had.current.map((r) => row(r, had.current, false, draft[ownOf(r)] ?? r.is!, (v) => correct(r, v), () => { type(r); if (r.is) as(r, ""); }))}</ul>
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
  const like = links.filter((x) => x.words.toLowerCase() === r.words.toLowerCase() && x.src === r.src), pic = r.src ? undefined : r.pic, shows = pic && said.get(pic), n = `Number ${like.findIndex((x) => x.n === r.n) + 1} of ${like.length} with these words.`;
  if (like.length < 2) return null;
  return <>{r.near ? `The one after “${r.near}”.` : pic ? "The one after this picture." : r.words ? n : ""}{pic && <span className="sr-only">{shows && ` The picture shows “${shows}”.`} {n}</span>}</>;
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
      <button type="button" className="kcm-link" aria-pressed={none || undefined} onClick={onNone}>{none && <Icon name="check" size={12} sw={2} />}It’s only there to look nice</button>
      {/* (under the button: it comes as the box is left, and mustn't push away what's being pressed) */}
      {note && <p className="kcm-d-hint" role="alert">{note}</p>}
    </div>
  );
}
