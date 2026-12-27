/* ============================================================
   KANBO CRM KIT: an attribute with its label.
     side   (panels)  reads as text; click it, or press Enter on it, to edit in place
     stack  (forms)   an input that's always open and tells the form as you go
   ============================================================ */
import { useEffect, useId, useRef, useState } from "react";
import type { Attribute, CrmRecord, Id, LocationValue, NameValue, Row, Value } from "../../../supabase/functions/_shared/crm/types";
import { formatValue, idsIn, isEmpty } from "../../../supabase/functions/_shared/crm/values";
import { useCrm, useRecord, useRecordNames } from "../data/store";
import { Icon } from "../../components/primitives/Icon";
import { AttrIcon } from "./atoms";
import { TextEdit } from "./editText";
import type { ValueFieldProps } from "./types";
import { LocationFields, RatingInput, ValueEditor, isReadOnly, isTyped } from "./ValueEditor";
import { AttrValue, CheckView, ValueView } from "./ValueView";

const INVITE: Partial<Record<Attribute["type"], string>> = { select: "Choose an option", status: "Choose a stage", user: "Choose a teammate", record: "Choose a record", date: "Choose a date", timestamp: "Choose a time", email: "Add an email", phone: "Add a phone number", domain: "Add a website", url: "Add a link", location: "Add a place", rating: "Not rated", number: "Add a number", currency: "Add an amount" };
const invite = (a: Attribute) => a.type === "record" && a.multi ? "Choose records" : a.type === "select" && a.multi ? "Choose options" : a.type === "user" && a.multi ? "Choose teammates" : INVITE[a.type] ?? "Add text";

const NONE: Id[] = [];
/** What a button that opens a value is called: the attribute, then what's chosen, in words. It's drawn as chips and pills beside
 *  the name, or inside the button where nothing is read out, so without this a screen reader hears "Owner" and never who. */
function useSaid(name: string, attr: Attribute, value: Value | null | undefined): string {
  const ctx = useCrm().evalCtx();
  useRecordNames(attr.type === "record" ? idsIn(value) : NONE);      // a linked record's name can come after its id
  const words = isEmpty(value) ? "not set" : formatValue(attr, value, ctx) || "a deleted option";
  return `${name}: ${words.length > 160 ? `${words.slice(0, 159).trimEnd()}…` : words}`;
}

const STOPS = "input:not([type=hidden]):not([hidden]), textarea, select, button, a[href], [tabindex='0'], [contenteditable='true']";
/** Focus goes to the control after (or before) this one in its form or dialog. */
function stepFrom(from: HTMLElement, by: 1 | -1) {
  const home = from.closest("form, [role='dialog']") ?? document.body;
  const all = [...home.querySelectorAll<HTMLElement>(STOPS)].filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && !el.closest("[inert]"));
  (all[all.indexOf(from) + by] ?? from).focus();
}

export function ValueField(p: ValueFieldProps): JSX.Element {
  return p.layout === "stack" ? <StackField {...p} /> : <SideField {...p} />;
}

type ShownProps = Pick<ValueFieldProps, "attr" | "value" | "row" | "recordId" | "onOpenRecord">;
function Shown({ attr, value, row, recordId, onOpenRecord }: ShownProps) {
  // worked-out attributes need the record they belong to; the rest are drawn from the value, which may be ahead of the save
  if (row && isReadOnly(attr)) return <ValueView col={{ attr: attr.id }} row={row} onOpenRecord={onOpenRecord} />;
  return <Since attr={attr} value={value} row={row} recordId={recordId} onOpenRecord={onOpenRecord} />;
}
function Since({ attr, value, row, recordId, onOpenRecord }: ShownProps) {
  const crm = useCrm();
  const since = attr.type === "status" && row ? crm.evalCtx().stageSince?.(row, attr.id) ?? null : null;
  return <AttrValue type={attr.type} attr={attr} value={value} onOpenRecord={onOpenRecord} since={since} recordId={row?.record.id ?? recordId} />;
}
/** A formula or an interaction with only a record id to go on. */
function FromRecord(p: ValueFieldProps) {
  const { record } = useRecord(p.recordId ?? null);
  return <Shown {...p} row={record ? { record: record satisfies CrmRecord, entry: null } satisfies Row : undefined} />;
}

function SideField(p: ValueFieldProps) {
  const { attr, value, onChange, readOnly, label, hideLabel, error, extra, autoFocus } = p;
  const [editing, setEditing] = useState(false);
  /** what's ticked so far in the open picker, so the row behind it says so before it's saved */
  const [draft, setDraft] = useState<{ v: Value | null } | null>(null);
  const cell = useRef<HTMLDivElement>(null), btn = useRef<HTMLButtonElement>(null);
  const uid = useId();
  const worked = isReadOnly(attr);
  const locked = readOnly || worked;
  const now = editing && draft ? draft.v : value;
  const empty = !worked && isEmpty(now) && attr.type !== "checkbox";
  const close = () => {
    setEditing(false); setDraft(null);
    // (twice: a form that was open over the picker lets go of the focus a moment later)
    for (const ms of [0, 200]) window.setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) btn.current?.focus({ preventScroll: true }); }, ms);
  };
  useEffect(() => { if (autoFocus && !locked) setEditing(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const title = label ?? attr.title;
  const typed = isTyped(attr);
  const said = useSaid(`Edit ${attr.title}`, attr, now);
  return (
    <div className="kck-field" data-layout="side" data-editing={editing || undefined} data-error={error ? "" : undefined}>
      {!hideLabel && <div className="kck-field-label" id={`${uid}l`} title={attr.description || attr.title}><AttrIcon type={attr.type} size={14} /><span>{title}</span>{attr.required && <span className="kck-req" aria-label="required">*</span>}{extra}</div>}
      <div ref={cell} className="kck-field-cell" data-locked={locked || undefined}>
        {attr.type === "checkbox" && !locked
          ? <button ref={btn} type="button" role="checkbox" aria-checked={value === true} aria-label={attr.title} className="kck-check-edit" onClick={() => onChange(value !== true)}><CheckView on={value === true} /></button>
          : attr.type === "rating" && !locked
            ? <RatingInput value={typeof value === "number" ? value : null} label={attr.title} onChange={onChange} />
            : (
              <>
                {/* the whole cell is the button, and Tab reaches it first; links and chips in the value sit above it */}
                {!locked && !(editing && typed) && <button ref={btn} type="button" className="kck-field-hit" aria-label={said} aria-describedby={error ? `${uid}e` : undefined} onClick={() => setEditing(true)} />}
                {editing && typed
                  ? <ValueEditor attr={attr} value={value ?? null} recordId={p.recordId ?? p.row?.record.id} anchorRef={cell} onCancel={close} onCommit={(v) => { close(); onChange(v); }} />
                  : (
                    <div className="kck-field-value">
                      {empty ? <span className="kck-quiet">{locked ? "Empty" : invite(attr)}</span> : p.row || !worked ? <Shown {...p} value={now} /> : <FromRecord {...p} />}
                    </div>
                  )}
                {!locked && !editing && <span className="kck-field-pen" aria-hidden="true"><Icon name="pen" size={14} sw={1.75} /></span>}
                {editing && !typed && <ValueEditor attr={attr} value={value ?? null} recordId={p.recordId ?? p.row?.record.id} anchorRef={cell} faceless onDraft={(v) => setDraft({ v })} onCancel={close} onCommit={(v) => { close(); onChange(v); }} />}
              </>
            )}
      </div>
      {error && <div id={`${uid}e`} className="kck-err" role="alert">{error}</div>}
    </div>
  );
}

function StackField(p: ValueFieldProps) {
  const { attr, value, onChange, readOnly, label, hideLabel, error, extra, autoFocus, onOpenRecord } = p;
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  const id = useId();
  const ctl = useRef<HTMLButtonElement>(null);
  /** typing on the closed field opens it with that letter in */
  const [typed, setTyped] = useState<string | undefined>();
  const [draft, setDraft] = useState<{ v: Value | null } | null>(null);
  const now = open && draft ? draft.v : value;
  const name = useSaid(typeof label === "string" ? label : attr.title, attr, now);
  const shut = (move?: string) => {
    setOpen(false); setTyped(undefined); setDraft(null);
    // (after the picker has gone, or it would take the focus back)
    window.setTimeout(() => { const el = ctl.current; if (el) { if (move === "right" || move === "left") stepFrom(el, move === "right" ? 1 : -1); else if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true }); } }, 0);
  };
  const said = (e: string | null) => { setBad(e); p.onInvalid?.(e); };
  const wrong = error ?? null;
  const locked = readOnly || isReadOnly(attr);
  const recordId = p.recordId ?? p.row?.record.id;
  const control = () => {
    if (locked) return <div className="kck-control" data-locked="">{isEmpty(value) && !isReadOnly(attr) ? <span className="kck-quiet">Empty</span> : p.row || !isReadOnly(attr) ? <Shown {...p} /> : p.recordId ? <FromRecord {...p} /> : <span className="kck-quiet">Kanbo works this out</span>}</div>;
    if (attr.type === "name") return <NameInputs id={id} value={value && typeof value === "object" && !Array.isArray(value) ? value as NameValue : null} onChange={onChange} autoFocus={autoFocus} invalid={!!wrong} />;
    if (isTyped(attr)) return <TextEdit id={id} attr={attr} value={value} look="field" autoFocus={!!autoFocus} nativeTab invalid={!!wrong} describedBy={wrong ? `${id}e` : undefined} onLive={onChange} onError={said} onCommit={onChange} onCancel={() => {}} />;
    if (attr.type === "checkbox") return <label className="kck-checkline"><input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} /><span>{hideLabel ? "Yes" : label ?? attr.title}</span></label>;
    if (attr.type === "rating") return <div className="kck-control kck-control-bare"><RatingInput value={typeof value === "number" ? value : null} label={attr.title} onChange={onChange} /></div>;
    if (attr.type === "location") return <LocationFields value={value && typeof value === "object" && !Array.isArray(value) ? value as LocationValue : null} onChange={onChange} label={attr.title} />;
    return (
      <>
        <button ref={ctl} id={id} type="button" className="kck-control" aria-haspopup="dialog" aria-expanded={open} aria-invalid={!!wrong || undefined} aria-describedby={wrong ? `${id}e` : undefined} autoFocus={autoFocus}
          aria-label={name} onClick={(e) => { if ((e.target as HTMLElement).closest("a")) { e.preventDefault(); } setOpen(true); }}
          onKeyDown={(e) => { if ((e.key === "Backspace" || e.key === "Delete") && !isEmpty(value)) { e.preventDefault(); onChange(null); } else if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); }
            else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) { e.preventDefault(); setTyped(e.key); setOpen(true); } }}>
          <span className="kck-control-value" {...{ inert: "" }}>{isEmpty(now) ? <span className="kck-quiet">{invite(attr)}</span> : <AttrValue type={attr.type} attr={attr} value={now} onOpenRecord={onOpenRecord} />}</span>
          <Icon name={attr.type === "date" || attr.type === "timestamp" ? "calendar" : "chevronDown"} size={14} sw={1.75} />
        </button>
        {open && <ValueEditor attr={attr} value={value ?? null} recordId={recordId} anchorRef={ctl} faceless initialText={typed} onDraft={(v) => setDraft({ v })} onCancel={() => shut()} onCommit={(v, move) => { onChange(v); shut(move); }} />}
      </>
    );
  };
  const own = attr.type === "checkbox" && !hideLabel;
  return (
    <div className="kck-field" data-layout="stack" data-error={wrong || bad ? "" : undefined}>
      {!hideLabel && !own && (
        <div className="kck-field-label">
          {attr.type === "location" || attr.type === "rating" || locked ? <span>{label ?? attr.title}</span> : <label htmlFor={attr.type === "name" ? `${id}first` : id}>{label ?? attr.title}</label>}
          {attr.required && <span className="kck-req" aria-label="required">*</span>}{extra}
        </div>
      )}
      {control()}
      {wrong && <div id={`${id}e`} className="kck-err" role="alert">{wrong}</div>}
      {!wrong && attr.description && <div className="kck-tip">{attr.description}</div>}
    </div>
  );
}

function NameInputs({ id, value, onChange, autoFocus, invalid }: { id: string; value: NameValue | null; onChange(v: NameValue | null): void; autoFocus?: boolean; invalid?: boolean }) {
  // kept as typed (a trailing space matters while typing "Van der …"); what's sent is tidy
  const [first, setFirst] = useState(value?.first ?? ""), [last, setLast] = useState(value?.last ?? "");
  const sent = useRef(value?.full ?? "");
  useEffect(() => { if ((value?.full ?? "") !== sent.current) { sent.current = value?.full ?? ""; setFirst(value?.first || (value?.last ? "" : value?.full ?? "")); setLast(value?.last ?? ""); } }, [value]);
  const put = (f: string, l: string) => {
    setFirst(f); setLast(l);
    const a = f.trim().replace(/\s+/g, " "), b = l.trim().replace(/\s+/g, " "), full = `${a} ${b}`.trim();
    sent.current = full;
    onChange(full ? { first: a, last: b, full } : null);
  };
  // a whole name pasted into the first box goes to both
  const paste = (t: string) => { const w = t.trim().split(/\s+/); if (w.length < 2 || first || last) return false; put(w[0], w.slice(1).join(" ")); return true; };
  return (
    <div className="kck-names">
      <input id={`${id}first`} className="kfield" value={first} placeholder="First" aria-label="First name" autoFocus={autoFocus} aria-invalid={invalid || undefined} autoComplete="off" onChange={(e) => put(e.target.value, last)} onPaste={(e) => { if (paste(e.clipboardData.getData("text"))) e.preventDefault(); }} />
      <input className="kfield" value={last} placeholder="Last" aria-label="Last name" autoComplete="off" onChange={(e) => put(first, e.target.value)} />
    </div>
  );
}
