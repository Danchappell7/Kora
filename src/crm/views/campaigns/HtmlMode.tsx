/* ============================================================
   KANBO CRM — Campaigns: an email that was made somewhere else, as code. The
   code on one side, what people will get on the other. What can't go in an
   email (scripts, forms) is taken out as it's sent, and said here in words;
   the code itself is never rewritten under the cursor. One that came in whole,
   out of Canva or a file, is shown as the email it is, with what's left to
   finish beside it (CanvaPart.tsx).
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import { cleanEmailHtml } from "../../../../supabase/functions/_shared/campaigns/email";
import type { Brand, ContactField, Content, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon, Segmented } from "../../../components/primitives";
import { useDebounced } from "../../kit/base";
import { tokenParts, tokenWords } from "../../kit/tokens";
import { tokensOf } from "./blocks";
import { CanvaPart, type Half, howMany, ToFinish } from "./CanvaPart";
import type { CanvaPickerProps } from "./CanvaPicker";
import { tooLong } from "./DesignerHtml";
import { canvaTrouble, codeOf, fromOf, MAIL_FILES, toFinish, type ToFinish as Todo, withCode } from "./mailFile";
import { EmailPreview } from "./Preview";

/** How another one comes in: what was dropped or chosen, the latest of this one, or a newer file of it. Nothing: they choose. */
export type Bring = Pick<CanvaPickerProps, "files" | "latest" | "byFile">;

export function HtmlMode({ content, brand, fields, onHtml, onBack, onBring, coding, onCoding, toDo, problems = NONE, readOnly, device, onDevice, narrow }: {
  content: Content; brand: Brand | null; fields: ContactField[]; onHtml(html: string, what: string, tag?: string): void; /** to blocks */ onBack(): void; /** another one, out of Canva or a file */ onBring(how?: Bring): void;
  /** they asked for the code of one that came in whole */ coding: boolean; onCoding(on: boolean): void; /** they pressed “Show me” at something that isn't right yet */ toDo: boolean; /** what the checks say of it */ problems?: Problem[]; readOnly?: boolean; device: "desktop" | "phone"; onDevice(d: "desktop" | "phone"): void; narrow: boolean;
}) {
  const html = content.html ?? "", settled = useDebounced(content, 300), from = fromOf(html), made = from && !coding ? from : null;
  const [bad, setBad] = useState<string | null>(null), [side, setSide] = useState<"code" | "look">("code"), [part, setPart] = useState<"todo" | "look">("look"), [todo, setTodo] = useState(false), [led, setLed] = useState(false), [live, setLive] = useState(false);
  const root = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null), had = useRef(false), half: Half = useRef(null);
  const { removed, swapped, left, still } = useMemo(() => { const h = settled.html ?? ""; try { return h.trim() ? { ...cleanEmailHtml(h), left: toFinish(h), still: canvaTrouble(h) } : NOTHING; } catch { return NOTHING; } }, [settled.html]);
  // what has no box to put it right in. (The checklist says all of it, but on a phone that's another page. What's still at Canva has to come in again, whatever else there is)
  const rest = still || !(from || narrow) ? NONE : problems.filter((p) => !p.box && (narrow || p.level === "stop"));
  // (what there was to finish stays in its place once it's done)
  const many = howMany(left, rest); had.current = !!html.trim() && (had.current || many > 0 || rest.length > 0);
  // a click in the email takes the keys there, which is no leaving
  useEffect(() => { const off = () => { if (!document.hasFocus()) setLive(false); }; window.addEventListener("blur", off); return () => window.removeEventListener("blur", off); }, []);
  // (once it's open the keys go to the first box that's empty; on a phone, where that would bring up the keyboard, to the top)
  useEffect(() => { if (toDo) { setPart("todo"); setTodo(true); setLed(true); } }, [toDo]);
  useEffect(() => {
    if (!led) return;
    setLed(false);
    const at = root.current?.querySelector(".kcm-cv-todo"), box = narrow ? null : at?.querySelector<HTMLElement>("li:not([data-done]) input");
    (box ?? at?.querySelector<HTMLElement>("h3"))?.focus(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [led]);
  const write = (v: string) => { const bad = tooLong(v); setBad(bad && `${bad} Nothing was changed.`); if (!bad) onHtml(withCode(html, v), "changing the HTML", "html"); };
  const canvas = from && (from.by === "canva" || !!from.id), note = <div role="status">{removed.length > 0 && (
    <div className="kcm-d-out"><p><Icon name="alert" size={14} sw={1.75} /><b>Taken out before it’s sent</b></p><ul>{removed.map((r) => <li key={r}>{canvas ? r.replace(/the old platform’s/i, "Canva’s") : r}</li>)}</ul><Names swapped={swapped} fields={fields} /></div>
  )}</div>;
  const code = !made && (
    <section className="kcm-d-code" aria-label="The code" hidden={narrow && side === "look"}>
      <header>
        <h3>Your HTML</h3>
        {/* (one that came in whole has its ways on beside the email) */}
        {from ? <Button size="sm" variant="ghost" onClick={() => onCoding(false)}>Hide the code</Button>
          : !readOnly && <><Button size="sm" variant="ghost" onClick={() => file.current?.click()}>Open a file</Button><Button size="sm" variant="ghost" onClick={() => onBring()}>Choose from Canva</Button><Button size="sm" variant="ghost" onClick={onBack}>Use blocks instead</Button></>}
        <input ref={file} type="file" multiple accept={MAIL_FILES} hidden tabIndex={-1} aria-hidden="true" onChange={(e) => { const files = [...(e.target.files ?? [])].map((f) => ({ file: f, path: f.name })); e.target.value = ""; if (files.length) onBring({ files }); }} />
      </header>
      {still && <p className="kcm-d-problem" data-level="stop" role="alert"><Icon name="alert" size={14} sw={1.75} /><span>{still}</span></p>}
      {!readOnly && had.current && (
        <div className="kcm-cv-bar">
          <button type="button" aria-expanded={todo} onClick={() => setTodo(!todo)}>To finish{many > 0 && <span className="kcm-cv-count">{many}</span>}<Icon name="chevronDown" size={16} sw={1.75} /></button>
          {todo && <ToFinish {...{ html, onHtml, rest, half }} canva={!!canvas} whole={!!from} />}
        </div>
      )}
      {from && !readOnly && <p className="kcm-d-hint">What you change in the code doesn’t come along when it’s brought in again. If anything in it has changed by then, Kanbo asks again where its buttons go, with the old addresses one press away.</p>}
      <textarea className="kfield" aria-label="The email’s HTML" spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" placeholder={"Paste the email’s HTML here, or drop the file.\n\nUse {{first_name|there}} for a name. Kanbo adds the unsubscribe links at the bottom."} readOnly={readOnly} value={codeOf(html)} onChange={(e) => write(e.target.value)} />
      {bad && <p className="kcm-d-problem" data-level="stop" role="alert"><Icon name="alert" size={14} sw={1.75} /><span>{bad}</span></p>}
    </section>
  );
  const away = narrow && (made ? part === "todo" && !readOnly : side === "code");
  return (
    <div ref={root} className="kcm-d-html" data-made={made ? "" : undefined} data-narrow={narrow || undefined}>
      {narrow && !(made && readOnly) && <div className="kcm-d-html-side" tabIndex={-1} data-turned={made ? "" : undefined}>{made
        ? <Segmented ariaLabel="Show" value={part} onChange={setPart} options={[{ value: "look", label: "The email" }, { value: "todo", label: many ? `To finish (${many})` : "To finish" }]} />
        : <Segmented ariaLabel="Show" value={side} onChange={setSide} options={[{ value: "code", label: "Code" }, { value: "look", label: "What people get" }]} />}</div>}
      {narrow && !made && note}
      {code}
      {made && (!narrow || away) && <CanvaPart {...{ from: made, html, note, rest, half, onHtml, onBring, onBlocks: onBack, readOnly }} onCode={() => onCoding(true)} />}
      <section className="kcm-d-look" aria-label="What people get" hidden={away}>
        {!narrow && <header><h3>What people get</h3><Segmented ariaLabel="Look at it on" value={device} onChange={onDevice} options={[{ value: "desktop", label: "Computer" }, { value: "phone", label: "Phone" }]} /></header>}
        {!narrow && !made && note}
        {html.trim() ? <div className="kcm-d-look-in" data-live={live || undefined} onPointerMove={() => setLive(true)} onWheel={() => setLive(true)} onPointerLeave={() => setLive(false)}><EmailPreview content={settled} brand={brand} fields={fields} device={narrow ? "phone" : device} /></div> : <p className="kcm-d-nothing">What people will see shows here.</p>}
      </section>
    </div>
  );
}

const NONE: Problem[] = [];
const NOTHING: { removed: string[]; swapped: { was: string; now: string }[]; left: Todo; still: string | null } = { removed: [], swapped: [], left: { links: [], pictures: [], sample: [] }, still: null };
/** Another tool's tag for a name, and which of ours is there instead: whoever pasted it knows if that's right. */
function Names({ swapped, fields }: { swapped: { was: string; now: string }[]; fields: ContactField[] }) {
  const tokens = useMemo(() => tokensOf(fields), [fields]), each = useMemo(() => [...new Map(swapped.map((s) => [`${s.was}>${s.now}`, s])).values()], [swapped]);
  if (!each.length) return null;
  const says = (now: string) => { const p = tokenParts(now).find((x) => x.token); return p?.token ? `${tokens.some((t) => t.token === p.token) ? tokenWords(p.token, tokens) : p.token}${p.fallback ? `, or “${p.fallback}”` : ""}` : now; };
  return <ul className="kcm-d-names">{each.slice(0, 8).map((s) => <li key={`${s.was}>${s.now}`}><code>{s.was}</code> is now {says(s.now)}</li>)}{each.length > 8 && <li>And {each.length - 8} more</li>}</ul>;
}
