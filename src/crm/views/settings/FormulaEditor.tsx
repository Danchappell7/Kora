/* A formula, checked as it's typed: attributes and functions offered while you write, what's wrong and where, and the answer on real records. */
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { AttrConfig, Attribute, Row, Value } from "../../../../supabase/functions/_shared/crm/types";
import { FORMULA_DOCS, checkFormula, evaluateFormula } from "../../../../supabase/functions/_shared/crm/formula";
import { formatValue } from "../../../../supabase/functions/_shared/crm/values";
import { Icon, Tabs } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { AttrIcon, RecordAvatar } from "../../kit";

type Doc = (typeof FORMULA_DOCS)[number];
type Suggestion = { key: string; insert: string; caret: number; label: string; detail: string; attr?: Attribute };
export const OUTPUT_LABEL: Record<NonNullable<AttrConfig["output"]>, string> = { text: "text", number: "a number", currency: "an amount of money", checkbox: "yes or no", date: "a date", timestamp: "a date and time" };

export type FormulaState = { ok: true; output: NonNullable<AttrConfig["output"]> } | { ok: false; error: string; at?: number };
export function useFormulaCheck(expr: string, attrs: Attribute[], self?: Attribute | null): FormulaState {
  const crm = useCrm();
  return useMemo(() => {
    if (!expr.trim()) return { ok: false, error: "Write the formula." };
    try {
      const r = checkFormula(expr, attrs, crm.evalCtx(), self?.slug);
      return r.ok ? { ok: true, output: r.output ?? "text" } : r;
    } catch { return { ok: false, error: "Kanbo can't read this formula yet." }; }
  }, [expr, attrs, crm, self?.slug]);
}

/** What the caret is in the middle of: "{am" offers attributes, "dat" offers functions. */
export function wordAt(text: string, caret: number): { kind: "attr" | "fn"; from: number; q: string } | null {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf("{");
  if (open > before.lastIndexOf("}")) return { kind: "attr", from: open, q: before.slice(open + 1) };
  // not inside "a text"
  if ((before.replace(/\\"/g, "").match(/"/g) ?? []).length % 2) return null;
  const m = /[A-Za-z][A-Za-z0-9]*$/.exec(before);
  return m ? { kind: "fn", from: caret - m[0].length, q: m[0] } : null;
}

export function FormulaEditor({ expr, onChange, attrs, state, id, describedBy }: { expr: string; onChange(v: string): void; attrs: Attribute[]; state: FormulaState; id: string; describedBy?: string }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const uid = useId();
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [closed, setClosed] = useState(true);
  const [help, setHelp] = useState<"attrs" | "fns">("attrs");
  const [find, setFind] = useState("");
  const want = useRef<number | null>(null);
  useLayoutEffect(() => { if (want.current !== null && area.current) { area.current.focus(); area.current.setSelectionRange(want.current, want.current); setCaret(want.current); want.current = null; } }, [expr]);

  const usable = useMemo(() => attrs.filter((a) => !a.archived), [attrs]);
  const word = closed ? null : wordAt(expr, caret);
  const suggestions = useMemo<Suggestion[]>(() => {
    if (!word) return [];
    const q = word.q.toLowerCase();
    if (word.kind === "attr") return usable.filter((a) => a.title.toLowerCase().includes(q) || a.slug.includes(q)).slice(0, 8).map((a) => ({ key: a.id, insert: `{${a.slug}}`, caret: a.slug.length + 2, label: a.title, detail: `{${a.slug}}`, attr: a }));
    if (q.length < 2) return [];
    return FORMULA_DOCS.filter((d) => d.name.toLowerCase().startsWith(q) && /^[a-z]/i.test(d.name)).slice(0, 8).map((d) => ({ key: d.name, insert: `${d.name}(`, caret: d.name.length + 1, label: d.signature, detail: d.description }));
  }, [word, usable]);
  const on = Math.min(active, suggestions.length - 1);

  const put = (text: string, from: number, to: number, at = text.length) => { want.current = from + at; onChange(expr.slice(0, from) + text + expr.slice(to)); setClosed(true); };
  const take = (s: Suggestion) => { if (!word) return; const end = word.kind === "attr" && expr[caret] === "}" ? caret + 1 : word.kind === "fn" && expr[caret] === "(" ? caret + 1 : caret; put(s.insert, word.from, end, s.caret); };
  const insert = (text: string, at?: number) => { const el = area.current; const from = el && document.activeElement !== document.body ? el.selectionStart : expr.length; put(text, from, el ? el.selectionEnd : expr.length, at); };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!suggestions.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setActive((on + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); take(suggestions[on]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setClosed(true); }
  };
  const track = () => { const el = area.current; if (el) setCaret(el.selectionStart); };
  const f = find.trim().toLowerCase();
  const fns = FORMULA_DOCS.filter((d) => !f || `${d.name} ${d.description}`.toLowerCase().includes(f));
  const groups = [...new Set(fns.map((d) => d.group))];

  return (
    <div className="kcx-formula">
      <div className="kcx-formula-box">
        <textarea ref={area} id={id} className="kfield kcx-code" rows={3} spellCheck={false} autoCapitalize="off" autoCorrect="off" value={expr} placeholder="{value} * 0.2" aria-describedby={[describedBy, !state.ok && expr.trim() ? `${uid}-say` : ""].filter(Boolean).join(" ") || undefined}
          aria-invalid={!state.ok && !!expr.trim() ? true : undefined} role="combobox" aria-expanded={suggestions.length > 0} aria-controls={`${uid}-s`} aria-autocomplete="list" aria-activedescendant={suggestions.length ? `${uid}-s${on}` : undefined}
          onChange={(e) => { onChange(e.target.value); setCaret(e.target.selectionStart); setClosed(false); setActive(0); }} onKeyDown={onKey} onKeyUp={track} onClick={track} onBlur={() => setClosed(true)} />
        {suggestions.length > 0 && (
          <ul id={`${uid}-s`} role="listbox" aria-label="Suggestions" className="kcx-suggest">
            {suggestions.map((s, i) => (
              <li key={s.key} id={`${uid}-s${i}`} role="option" aria-selected={i === on} onMouseDown={(e) => { e.preventDefault(); take(s); }} onMouseEnter={() => setActive(i)}>
                {s.attr && <AttrIcon type={s.attr.type} size={14} />}<span className="kcx-suggest-name">{s.label}</span><span className="kcx-suggest-detail">{s.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p id={`${uid}-say`} className="kcx-formula-say" data-ok={state.ok || undefined} role="status">
        {state.ok ? <><Icon name="check" size={14} />Works. It gives {OUTPUT_LABEL[state.output]}.</>
          : !expr.trim() ? <>Type &#123; for an attribute, or start a function's name.</>
          : <><Icon name="alert" size={14} />{state.error}{state.at !== undefined && <button type="button" className="kcx-link" onClick={() => { const el = area.current; if (el) { el.focus(); el.setSelectionRange(state.at!, Math.min(expr.length, state.at! + 1)); } }}>Show me where</button>}</>}
      </p>
      <div className="kcx-formula-help">
        <Tabs label="Formula help" size="sm" value={help} onChange={(v) => setHelp(v as "attrs" | "fns")} items={[{ id: "attrs", label: "Attributes" }, { id: "fns", label: "Functions" }]}
          trailing={<input className="kfield kcx-help-find" data-size="sm" data-variant="search" placeholder="Search" aria-label="Search formula help" value={find} onChange={(e) => setFind(e.target.value)} />} />
        <div className="kcx-help-list">
          {help === "attrs"
            ? <div className="kcx-help-attrs">{usable.filter((a) => !f || `${a.title} ${a.slug}`.toLowerCase().includes(f)).map((a) => <button key={a.id} type="button" className="kcx-chip" title={`{${a.slug}}`} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(`{${a.slug}}`)}><AttrIcon type={a.type} size={14} />{a.title}</button>)}</div>
            : groups.map((g) => <div key={g}><h4 className="kcx-help-group">{g}</h4>{fns.filter((d) => d.group === g).map((d) => <FnLine key={d.name} doc={d} onUse={() => insert(/^[a-z]/i.test(d.name) ? `${d.name}(` : ` ${d.name} `)} />)}</div>)}
        </div>
      </div>
    </div>
  );
}
function FnLine({ doc, onUse }: { doc: Doc; onUse(): void }) {
  return (
    <button type="button" className="kcx-fn" onMouseDown={(e) => e.preventDefault()} onClick={onUse}>
      <code>{doc.signature}</code><span>{doc.description}</span><code className="kcx-fn-eg">{doc.example}</code>
    </button>
  );
}

/** The formula's answer on a few real records. */
export function FormulaPreview({ attr, rows, ready }: { attr: Attribute; rows: Row[]; ready: boolean }) {
  const crm = useCrm();
  const lines = useMemo(() => {
    const ctx = crm.evalCtx();
    const at = { ...ctx, attrs: new Map(ctx.attrs).set(attr.id, attr) };
    const all = rows.slice(0, 200).map((row) => { let v: Value | null = null; try { v = evaluateFormula(attr, row, at); } catch { /* shown as empty */ } return { row, v }; });
    // records with an answer say more than empty ones
    const pick = [...all.filter((x) => x.v !== null), ...all.filter((x) => x.v === null)].slice(0, 5);
    return pick.map(({ row, v }) => ({ row, text: v === null ? "" : formatValue(attr, v, at) }));
  }, [crm, attr, rows]);
  if (!rows.length) return <p className="kcx-hint">{ready ? "Add a record to see the answer here." : "Loading records to try it on…"}</p>;
  return (
    <table className="kcx-mini" aria-label="The formula on real records">
      <tbody>{lines.map(({ row, text }) => <tr key={row.entry?.id ?? row.record.id}><th scope="row"><span className="kcx-rowname"><RecordAvatar record={row.record} size={16} />{row.record.name || "No name"}</span></th><td className="kcx-num">{text || <span className="kcx-empty">Empty</span>}</td></tr>)}</tbody>
    </table>
  );
}
