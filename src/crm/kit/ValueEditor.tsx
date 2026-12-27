/* ============================================================
   KANBO CRM KIT: one attribute's editor, in place. Typed kinds are a field;
   the rest show what's chosen and open a picker from `anchorRef`.
     Enter saves and moves down · Tab saves and moves right (⇧Tab left)
     Escape puts it back as it was · a click away saves
   Whatever is ticked in a list of several is saved once, on the way out.
   ============================================================ */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { flagOf, formatLocation, normalizeValue, parseLocation, splitMulti } from "../../../supabase/functions/_shared/crm/values";
import type { Attribute, LocationValue, Value } from "../../../supabase/functions/_shared/crm/types";
import type { ValueEditorProps } from "../contracts";
import { holdsSeveral, onto } from "../data/several";
import { useCrm } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { useToast } from "../../components/Toast";
import { FieldBubble, Pop, isMac, useCoarse, useEscape } from "./base";
import { DatePane, useDateLeft, useDateWidth, useDayFocus } from "./DatePicker";
import { CountryPicker, TextEdit, countryOfPhone, homeCountry, toCountry, typedForm, type Move } from "./editText";
import { MemberPickBody } from "./MemberPicker";
import { OptionPickBody } from "./OptionPicker";
import { RecordPickBody } from "./RecordPicker";
import { suggestPlaces } from "./places";
import { AttrValue, CheckView, CopyButton } from "./ValueView";

/** Kanbo works these out itself. */
export const isReadOnly = (a: Attribute): boolean => a.type === "formula" || a.type === "interaction" || a.type === "strength";
const TYPED = new Set<Attribute["type"]>(["text", "number", "currency", "url", "name"]);
const LISTED = new Set<Attribute["type"]>(["email", "phone", "domain"]);
export const isTyped = (a: Attribute): boolean => TYPED.has(a.type) || (LISTED.has(a.type) && !a.multi);
const asList = (v: Value | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What an editor leaves behind. A teammate may have changed the cell while it was open: if nothing was done here theirs stands, and of
 *  several, what was ticked and unticked here goes on top of theirs. */
const landing = (attr: Attribute, now: Value | null | undefined, began: Value | null | undefined, v: Value | null): Value | null =>
  (same(v, began) ? now ?? null : holdsSeveral(attr) ? onto(now, began, v) : v);

export type EditorProps = ValueEditorProps & { /** don't draw what's chosen: the caller does */ faceless?: boolean; /** what's chosen so far, before it's saved */ onDraft?(v: Value | null): void };
export function ValueEditor(p: EditorProps): JSX.Element | null {
  const { attr } = p;
  if (isReadOnly(attr)) return <ReadOnlyNote {...p} />;
  if (isTyped(attr)) return <TextEdit attr={attr} value={p.value} initialText={p.initialText} autoFocus={p.autoFocus} anchorRef={p.anchorRef} onCommit={p.onCommit} onCancel={p.onCancel} />;
  switch (attr.type) {
    case "checkbox": return <CheckEdit {...p} />;
    case "rating": return <RatingEdit {...p} />;
    case "email": case "phone": case "domain": return <ListEdit {...p} />;
    case "location": return <LocationEdit {...p} />;
    case "date": case "timestamp": return <WhenEdit {...p} />;
    default: return <PickEdit {...p} />;
  }
}

/** The shell of every editor that floats: what's chosen stays in the cell, the picker opens from it, and one of save or cancel is said once. */
function Floating({ p, draft, children, width, minWidth = 240, focusRef, keep }: {
  p: EditorProps; draft: Value | null; children(finish: (v: Value | null, move?: Move) => void): ReactNode; width?: number | string; minWidth?: number; focusRef?: RefObject<HTMLElement>;
  /** the last word on a click away: what to save, or a message for what couldn't be */ keep?(): Value | null;
}) {
  const own = useRef<HTMLSpanElement>(null), box = useRef<HTMLDivElement>(null);
  const said = useRef(false);
  const latest = useRef(draft);
  latest.current = draft;
  const tellDraft = useRef(p.onDraft); tellDraft.current = p.onDraft;
  const key = JSON.stringify(draft ?? null);
  useLayoutEffect(() => { tellDraft.current?.(latest.current); }, [key]);
  const began = useRef(p.value);
  const finish = (v: Value | null, move?: Move) => {
    if (said.current) return;
    said.current = true;
    const next = landing(p.attr, p.value, began.current, v);
    if (!move && same(next, p.value)) p.onCancel(); else p.onCommit(next, move);
  };
  useEscape(box, () => { if (!said.current) { said.current = true; p.onCancel(); } });
  const calm = useCoarse() && /^(date|timestamp)$/.test(p.attr.type), day = useDayFocus(box);
  return (
    <>
      {/* faceless: the caller shows the value, so this takes no room beside it */}
      <span ref={own} className="kck-face" hidden={p.faceless}>{!p.faceless && <AttrValue type={p.attr.type} attr={p.attr} value={draft} compact />}</span>
      <Pop open anchorRef={p.anchorRef ?? own} onClose={() => finish(keep ? keep() : latest.current)} label={p.attr.title} leaves={p.attr.type === "record"} fitAnchor minWidth={minWidth} width={width} autoFocus={p.autoFocus !== false} initialFocus={calm ? day : focusRef}>
        <div ref={box}>{children(finish)}</div>
      </Pop>
    </>
  );
}

/* ---------------- dates ---------------- */
function WhenEdit(p: EditorProps) {
  const { attr } = p;
  const width = useDateWidth();
  const field = useRef<HTMLInputElement>(null);
  const [when, setWhen] = useState(p.value);        // with a time: what's chosen so far
  const { ref, take } = useDateLeft();
  return (
    <Floating p={p} draft={when} width={width} focusRef={field} keep={() => { const v = take(); return v === undefined ? when : v; }}>
      {(finish) => <DatePane value={typeof when === "string" ? when : null} withTime={attr.type === "timestamp"} clearable={!attr.required} initialText={p.initialText} label={attr.title} inputRef={field} left={ref} onDraft={setWhen} onPick={finish} />}
    </Floating>
  );
}

/* ---------------- options, teammates, records ---------------- */
function PickEdit(p: EditorProps) {
  const { attr } = p;
  const crm = useCrm();
  const field = useRef<HTMLInputElement>(null);
  const several = attr.multi && attr.type !== "status";
  const [ids, setIds] = useState(() => asList(p.value));
  const list = useRef(ids);
  const set = (next: string[]) => { list.current = next; setIds(next); };
  const made = (): Value | null => { const v = list.current; return !v.length ? null : several || attr.type === "record" ? v : v[0]; };
  return (
    <Floating p={p} draft={made()} focusRef={field} width={attr.type === "record" ? "min(360px, calc(100vw - 16px))" : "min(300px, calc(100vw - 16px))"} minWidth={attr.type === "record" ? 300 : 240}>
      {(finish) => {
        const done = () => finish(made());
        const tab = (shift: boolean) => finish(made(), shift ? "left" : "right");
        if (attr.type === "user") return <MemberPickBody multi={several} value={ids} onChange={set} onDone={done} onTab={tab} inputRef={field} initialQuery={p.initialText} />;
        if (attr.type === "record") return <RecordPickBody objectIds={attr.config.objects?.length ? attr.config.objects : crm.objects.filter((o) => o.enabled).map((o) => o.id)} multi={several} value={ids} onChange={set} onDone={done} onTab={tab} inputRef={field} initialQuery={p.initialText} exclude={p.recordId ? [p.recordId] : undefined} allowCreate />;
        return <OptionPickBody attr={attr} multi={several} value={ids} onChange={set} onDone={done} onTab={tab} inputRef={field} initialQuery={p.initialText} />;
      }}
    </Floating>
  );
}

/* ---------------- yes and no, stars ---------------- */
function CheckEdit(p: EditorProps) {
  const btn = useRef<HTMLButtonElement>(null);
  const said = useRef(false);
  const on = p.value === true;
  const say = (v: Value | null, move?: Move) => { if (!said.current) { said.current = true; p.onCommit(v, move); } };
  const cancel = () => { if (!said.current) { said.current = true; p.onCancel(); } };
  useEscape(btn, cancel);
  useLayoutEffect(() => { if (p.autoFocus !== false) btn.current?.focus({ preventScroll: true }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  // typed over the cell: y or 1 ticks it, n or 0 doesn't, a space turns it over
  useEffect(() => {
    const t = p.initialText?.toLowerCase();
    if (!t) return;
    if (/^[y1tx]/.test(t)) say(true); else if (/^[n0f]/.test(t)) say(false); else if (t === " ") say(!on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <button ref={btn} type="button" role="checkbox" aria-checked={on} aria-label={p.attr.title} className="kck-check-edit" onClick={(e) => { e.stopPropagation(); say(!on); }} onBlur={cancel}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") { e.preventDefault(); say(on, "down"); }
        else if (e.key === "Tab") { e.preventDefault(); say(on, e.shiftKey ? "left" : "right"); }
        else if (/^[y1]$/i.test(e.key)) { e.preventDefault(); say(true); }
        else if (/^[n0]$/i.test(e.key)) { e.preventDefault(); say(false); }
      }}><CheckView on={on} /></button>
  );
}

const STAR = "M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z";
/** Five stars by click or key: 1 to 5 sets, 0 or Backspace clears, arrows step. */
export function RatingInput({ value, onChange, onDone, onCancel, label, autoFocus }: { value: number | null; onChange(n: number | null): void; onDone?(n: number | null, move?: Move): void; onCancel?(): void; label: string; autoFocus?: boolean }) {
  const [over, setOver] = useState<number | null>(null);
  const root = useRef<HTMLSpanElement>(null);
  const shown = over ?? value ?? 0;
  useLayoutEffect(() => { if (autoFocus) root.current?.focus({ preventScroll: true }); }, [autoFocus]);
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    const n = /^[0-5]$/.test(e.key) ? Number(e.key) || null : e.key === "Backspace" || e.key === "Delete" ? null : e.key === "ArrowRight" || e.key === "ArrowUp" ? Math.min(5, (value ?? 0) + 1) : e.key === "ArrowLeft" || e.key === "ArrowDown" ? (Math.max(0, (value ?? 0) - 1) || null) : undefined;
    if (n !== undefined) { e.preventDefault(); onChange(n); }
    else if (onDone && e.key === "Enter") { e.preventDefault(); onDone(value, "down"); }
    else if (onDone && e.key === "Tab") { e.preventDefault(); onDone(value, e.shiftKey ? "left" : "right"); }
  };
  return (
    <span ref={root} className="kck-stars kck-stars-edit" role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={5} aria-valuenow={value ?? 0} aria-valuetext={value ? `${value} out of 5` : "Not rated"}
      onKeyDown={onKeyDown} onPointerLeave={() => setOver(null)} onBlur={() => { if (onDone) onDone(value); else onCancel?.(); }}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" tabIndex={-1} aria-label={value === n ? "Clear the rating" : `${n} out of 5`} onPointerMove={() => setOver(n)} onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => { e.stopPropagation(); const v = value === n ? null : n; onChange(v); setOver(null); onDone?.(v); }}>
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" data-on={n <= shown || undefined}><path d={STAR} /></svg>
        </button>
      ))}
    </span>
  );
}
function RatingEdit(p: EditorProps) {
  const [v, setV] = useState<number | null>(() => /^[1-5]$/.test(p.initialText ?? "") ? Number(p.initialText) : p.initialText === "0" ? null : typeof p.value === "number" ? p.value : null);
  const said = useRef(false), box = useRef<HTMLSpanElement>(null), began = useRef(p.value);
  useEscape(box, () => { if (!said.current) { said.current = true; p.onCancel(); } });
  return (
    <span ref={box} className="kck-rating-edit">
      <RatingInput value={v} label={p.attr.title} autoFocus={p.autoFocus !== false} onChange={setV}
        onDone={(n, move) => { if (said.current) return; said.current = true; const next = landing(p.attr, p.value, began.current, n); if (!move && same(next, p.value)) p.onCancel(); else p.onCommit(next, move); }} />
    </span>
  );
}

/* ---------------- several addresses, numbers or websites ---------------- */
const ONE: Partial<Record<Attribute["type"], string>> = { email: "email address", phone: "phone number", domain: "website" };
function ListEdit(p: EditorProps) {
  const { attr } = p;
  const crm = useCrm();
  const { error: tell } = useToast();
  const [all, setAll] = useState(() => asList(p.value));
  const [text, setText] = useState(p.initialText ?? "");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const first = useRef(all.length === 0);          // nothing here yet: one Enter is enough
  const unread = useRef(false);         // the one being changed can't be read as it stands
  // a second number is most likely from the same country as the first
  const [country, setCountry] = useState(() => countryOfPhone(attr.type === "phone" ? all[0] ?? "" : "", homeCountry()));
  const field = useRef<HTMLInputElement>(null), errId = useId();
  const what = ONE[attr.type] ?? "value", a = /^[aeiou]/.test(what) ? "an" : "a";
  const single = useMemo<Attribute>(() => ({ ...attr, multi: false }), [attr]);
  /** what's typed joins the list; an unreadable one says so and stays */
  const add = (t = text): { list: string[]; ok: boolean } => {
    if (!t.trim()) return { list: all, ok: true };
    const next = [...all], bad: string[] = []; let why = "";
    const parts = splitMulti(attr, t).filter((x) => x.trim());
    for (const part of parts) {
      const r = normalizeValue(single, part, { ...crm.evalCtx(), country });
      if (r.ok) { const v = r.value; if (typeof v === "string" && !next.includes(v)) next.push(v); } else { bad.push(part.trim()); why = r.error; }
    }
    // none of it could be read: it stays as it was typed, and is spoken of whole
    if (bad.length > 1 && bad.length === parts.length) { const whole = normalizeValue(single, [t.trim()], { ...crm.evalCtx(), country }); if (!whole.ok) why = whole.error; bad.splice(0, bad.length, t); }
    setAll(next); setText(bad.join(", ")); setError(bad.length ? why : null);
    return { list: next, ok: !bad.length };
  };
  const value = (l: string[]): Value | null => (l.length ? l : null);
  // up from the empty box reaches the list: arrows move, Enter changes one, Backspace takes it away
  const rows = useRef<HTMLUListElement>(null);
  const onRows = (e: KeyboardEvent) => {
    const at = e.target as HTMLElement;
    if (!at.matches(".kck-multi-val")) return;
    const line = [...at.closest("ul")!.children].indexOf(at.closest("li")!);
    if (e.key === "ArrowUp" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); if (line > 0) main(line); return; }
    const each = [...(rows.current?.querySelectorAll<HTMLElement>(".kck-multi-val") ?? [])], i = each.indexOf(at);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); (each[i + (e.key === "ArrowUp" ? -1 : 1)] ?? (e.key === "ArrowUp" ? at : field.current))?.focus(); }
    else if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); setAll((l) => l.filter((_, k) => k !== line)); field.current?.focus(); }
  };
  /** to the front, which is what makes it the main one; the cursor goes with it */
  const [moved, setMoved] = useState("");
  const main = (i: number) => { setAll((l) => [l[i], ...l.filter((_, k) => k !== i)]); setMoved(`${typedForm(single, all[i])} is now the main one`); window.setTimeout(() => rows.current?.querySelector<HTMLElement>(".kck-multi-val")?.focus(), 0); };
  return (
    <Floating p={p} draft={value(all)} focusRef={field} minWidth={300} width="min(340px, calc(100vw - 16px))"
      keep={() => {
        const r = add();
        if (!r.ok) tell(`“${text.trim()}” isn't ${a} ${what}, so it wasn't added.`);
        else if (editing !== null && unread.current) tell(`Kanbo couldn't read that as ${a} ${what}, so ${typedForm(single, all[editing])} stays as it was.`);
        return value(r.list);
      }}>
      {(finish) => (
        <div className="kck-multi">
          {all.length > 0 && (
            <ul ref={rows} aria-label={attr.title} onKeyDown={onRows}>
              {all.map((v, i) => (
                <li key={v} className="kck-multi-row">
                  {editing === i
                    ? <TextEdit attr={single} value={v} look="field" onError={(e) => { unread.current = !!e; }} onCancel={() => { unread.current = false; setEditing(null); field.current?.focus(); }}
                        onCommit={(n) => { unread.current = false; setEditing(null); setAll((l) => typeof n === "string" ? l.map((x, k) => (k === i ? n : x)).filter((x, k, a) => a.indexOf(x) === k) : l.filter((_, k) => k !== i)); field.current?.focus(); }} />
                    : <button type="button" className="kck-multi-val" onClick={() => setEditing(i)} aria-label={`Edit ${typedForm(single, v)}`}>{typedForm(single, v)}</button>}
                  {editing !== i && (
                    <span className="kck-multi-tools">
                      {i === 0 ? all.length > 1 && <span className="kck-tag">Main</span>
                        : <button type="button" className="kck-tool kck-tool-text" onClick={() => main(i)} aria-label={`Make ${typedForm(single, v)} the main one`} aria-keyshortcuts={isMac ? "Meta+ArrowUp" : "Control+ArrowUp"} title={isMac ? "⌘↑ on the row does the same" : "Ctrl+↑ on the row does the same"}>Make main</button>}
                      <CopyButton text={typedForm(single, v)} what={what} />
                      <button type="button" className="kck-tool" aria-label={`Remove ${typedForm(single, v)}`} onClick={() => { setAll((l) => l.filter((x) => x !== v)); field.current?.focus(); }}><Icon name="x" size={14} sw={1.75} /></button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div className="kck-multi-add">
            {attr.type === "phone" && <CountryPicker compact value={country} label="Country code" onPick={(c) => { if (!c) return; setText(toCountry(text, country, c)); setCountry(c); setError(null); field.current?.focus(); }} />}
            <input ref={field} className="kfield" value={text} aria-label={`Add ${a} ${what}`} placeholder={`Add ${a} ${what}`} aria-invalid={!!error || undefined} aria-describedby={error ? errId : undefined} autoComplete="off" spellCheck={false}
              inputMode={attr.type === "email" ? "email" : attr.type === "phone" ? "tel" : "url"}
              onChange={(e) => { const t = e.target.value; setText(t); setError(null); if (attr.type === "phone") setCountry((c) => countryOfPhone(t, c)); }}
              onPaste={(e) => { const t = e.clipboardData.getData("text"); if (/[\n;,]/.test(t.trim())) { e.preventDefault(); add(t); } }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") { e.preventDefault(); if (!text.trim() || first.current || e.metaKey || e.ctrlKey) { const r = add(); if (r.ok) finish(value(r.list), "down"); } else add(); }
                else if ((e.key === "," || e.key === ";") && text.trim()) { e.preventDefault(); add(); }
                else if (e.key === "Tab" && (!e.shiftKey || !all.length)) { e.preventDefault(); const r = add(); if (r.ok) finish(value(r.list), e.shiftKey ? "left" : "right"); }
                else if (e.key === "Backspace" && !text && all.length) { e.preventDefault(); setEditing(all.length - 1); }
                else if (e.key === "ArrowUp" && !text && all.length) { e.preventDefault(); rows.current?.querySelector<HTMLElement>("li:last-child .kck-multi-val")?.focus(); }
              }} />
          </div>
          {error ? <div id={errId} className="kck-err" role="alert">{error}</div> : <div className="kck-tip">{first.current ? "Enter saves. A comma adds another." : all.length > 1 ? "Enter adds it, Enter again saves. The first is the main one." : "Enter adds it, Enter again saves"}</div>}
          <span className="kck-sr" aria-live="polite">{moved}</span>
        </div>
      )}
    </Floating>
  );
}

/* ---------------- a place ---------------- */
const PLACE: { key: Exclude<keyof LocationValue, "country">; label: string }[] = [{ key: "line1", label: "Address" }, { key: "city", label: "City" }, { key: "region", label: "County or state" }, { key: "postcode", label: "Postcode" }];
export function LocationFields({ value, onChange, focusRef, initialText, onEnter, label = "Place", onLast, onPlace }: { value: LocationValue | null; onChange(v: LocationValue | null): void; focusRef?: RefObject<HTMLInputElement>; initialText?: string; onEnter?(): void; label?: string; onLast?(): void; /** Enter on one of the towns offered */ onPlace?(v: LocationValue | null): void }) {
  const [whole, setWhole] = useState(() => initialText ?? (value ? formatLocation(value) : ""));
  const put = (l: LocationValue | null) => { const clean = Object.fromEntries(Object.entries(l ?? {}).filter(([, v]) => typeof v === "string" && v.trim())) as LocationValue; onChange(Object.keys(clean).length ? clean : null); };
  useEffect(() => { if (initialText) put(parseLocation(initialText)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const part = (k: keyof LocationValue, v: string | null) => { const next = { ...(value ?? {}), [k]: v ?? undefined }; put(next); setWhole(formatLocation(Object.fromEntries(Object.entries(next).filter(([, x]) => x)) as LocationValue)); };
  // towns to choose from while the first words go in; the last line keeps what was typed
  const uid = useId();
  const [offer, setOffer] = useState<LocationValue[]>(() => (initialText ? suggestPlaces(initialText) : [])), [cur, setCur] = useState(0);
  const typed = (t: string) => { setWhole(t); put(t.trim() ? parseLocation(t) : null); setOffer(suggestPlaces(t)); setCur(0); };
  const choose = (i: number) => { const at = offer[i]; setOffer([]); if (at) { put(at); setWhole(formatLocation(at)); } return at; };
  const keys = (e: KeyboardEvent) => {
    if (!offer.length || e.nativeEvent.isComposing) return;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0, n = offer.length + 1;
    if (step) { e.preventDefault(); setCur((c) => (c + step + n) % n); }
    else if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); const at = choose(cur); if (onPlace) onPlace(at ?? value); }
    else if (e.key === "Tab" && !e.shiftKey) choose(cur);
  };
  const enter = (e: KeyboardEvent) => { if (e.key === "Enter" && onEnter && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(); } };
  return (
    <div className="kck-place" onKeyDown={enter}>
      <input ref={focusRef} className="kfield" value={whole} placeholder="Shoreditch, London, UK" aria-label={`${label}, typed or pasted`} autoComplete="off" spellCheck={false} onChange={(e) => typed(e.target.value)} onKeyDown={keys} onBlur={() => setOffer([])}
        role="combobox" aria-expanded={offer.length > 0} aria-controls={`${uid}l`} aria-autocomplete="list" aria-activedescendant={offer.length ? `${uid}${cur}` : undefined} />
      {offer.length > 0 && (
        <div id={`${uid}l`} className="kck-place-offer" role="listbox" aria-label="Places" onMouseDown={(e) => e.preventDefault()}>
          {[...offer, null].map((at, i) => (
            <div key={i} id={`${uid}${i}`} role="option" aria-selected={cur === i} className="kck-opt" data-active={cur === i || undefined} onPointerMove={() => setCur(i)} onClick={() => choose(i)}>
              {at ? <><span className="kck-flag" aria-hidden="true">{flagOf(at.country ?? "")}</span><span className="kck-place-name">{formatLocation(at)}</span></> : <span className="kck-place-name kck-quiet">Keep “{whole.trim()}”</span>}
            </div>
          ))}
        </div>
      )}
      <div className="kck-place-parts">
        {PLACE.map(({ key, label: l }) => <label key={key}><span>{l}</span><input className="kfield" data-size="sm" value={value?.[key] ?? ""} autoComplete="off" onChange={(e) => part(key, e.target.value)} /></label>)}
        <div className="kck-place-country" onKeyDown={(e) => { if (e.key === "Tab" && !e.shiftKey && onLast) { e.preventDefault(); onLast(); } else if (e.key === "Enter") e.stopPropagation(); }}><span>Country</span><CountryPicker value={value?.country} onPick={(c) => part("country", c)} /></div>
      </div>
    </div>
  );
}
function LocationEdit(p: EditorProps) {
  const [v, setV] = useState<LocationValue | null>(() => (p.value && typeof p.value === "object" && !Array.isArray(p.value) ? p.value as LocationValue : null));
  const field = useRef<HTMLInputElement>(null);
  return (
    <Floating p={p} draft={v} focusRef={field} width="min(320px, calc(100vw - 16px))">
      {(finish) => <LocationFields value={v} onChange={setV} focusRef={field} initialText={p.initialText} label={p.attr.title} onEnter={() => finish(v, "down")} onPlace={(at) => finish(at, "down")} onLast={() => finish(v, "right")} />}
    </Floating>
  );
}

/* ---------------- what Kanbo works out ---------------- */
function ReadOnlyNote(p: EditorProps) {
  const own = useRef<HTMLSpanElement>(null);
  const gone = useRef(p.onCancel);
  gone.current = p.onCancel;
  useEffect(() => { const t = window.setTimeout(() => gone.current(), 4000); return () => window.clearTimeout(t); }, []);
  useEscape(own, p.onCancel);
  useLayoutEffect(() => { if (p.autoFocus !== false) own.current?.focus({ preventScroll: true }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const text = p.attr.type === "formula" ? "A formula works this out. Change the formula in the attribute's settings." : "Kanbo fills this in from email and calendar, so it can't be edited.";
  return (
    <span ref={own} className="kck-face" tabIndex={-1} onBlur={p.onCancel} onKeyDown={(e) => { e.stopPropagation(); e.preventDefault(); p.onCancel(); }}>
      {!p.faceless && <AttrValue type={p.attr.type} attr={p.attr} value={p.value} compact />}
      <FieldBubble anchorRef={p.anchorRef ?? own} tone="info">{text}</FieldBubble>
    </span>
  );
}
