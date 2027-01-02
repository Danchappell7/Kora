/* ============================================================
   KANBO CRM — Campaigns: rules about people, written as sentences
   ("Joined · in the last · 30 · days"). What can be asked, what isn't
   finished yet and how a rule reads all come from _shared/campaigns/rules.
   Also here: asking for a number that changes as somebody types, and
   keeping the keyboard where it was.
   ============================================================ */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { MOST_RULES, opsFor, ruleFields, ruleProblem, rulesProblem, ruleWords, type RuleField, type RuleValue as Kind } from "../../../../supabase/functions/_shared/campaigns/rules";
import type { CampaignRow, ContactField, Rule, Rules } from "../../../../supabase/functions/_shared/campaigns/types";
import { parseNumber } from "../../../../supabase/functions/_shared/crm/values";
import { formatDay } from "../../../../supabase/functions/_shared/crm/time";
import { people } from "../../../../supabase/functions/_shared/campaigns/words";
import { Button, Icon, IconButton, Sheet } from "../../../components/primitives";
import { CrmError } from "../../data/backend";
import { useCrm, useSide, useWrong } from "../../data/store";
import { Choice, DatePicker, PickList, Pop, useConfirm, type PickItem } from "../../kit";
import { Check, Field, escapeTo } from "../settings/bits";
import "./people.css";

export const NO_RULES: Rules = { join: "and", items: [] };
export const wordsOf = (e: unknown): string => (e instanceof CrmError ? e.message : "Something went wrong on Kanbo’s side. Try again in a moment.");

/** The keyboard put them on it, or a screen reader: not a finger or the mouse. (A box to type in always counts.) */
export const byKeyboard = (el: Element): boolean => { try { return el.matches(":focus-visible"); } catch { return true; } };
/** Does it once nothing's being pressed: when the page moves between a press and its letting go, the press misses. A finger's press
 *  only reaches the page after it's been lifted, so whatever makes the page grow waits a moment (`wait`) as well. */
export function useAfterPress(): (then: () => void, wait?: number) => void {
  const down = useRef(false);
  useEffect(() => {
    const on = (e: Event) => { down.current = e.type === "pointerdown"; }, kinds = ["pointerdown", "pointerup", "pointercancel"];
    for (const k of kinds) window.addEventListener(k, on, true);
    return () => { down.current = false; for (const k of kinds) window.removeEventListener(k, on, true); };
  }, []);
  return useCallback((then, wait = 0) => { const look = () => { if (down.current) window.setTimeout(look, 50); else then(); }; if (wait) window.setTimeout(look, wait); else look(); }, []);
}
const claimed = new WeakMap<Event, HTMLElement>();
/** A press can take its own button away ("Stop", "Untick them"), and the keyboard would be back at the top of everything. In a part of the page with this on it,
 *  it goes to the first thing there that takes it, or to the part itself. Of one inside another, it's the nearest that's still there. */
export function useStay<T extends HTMLElement>(): { ref(el: T | null): void; onFocus(e: FocusEvent): void; onBlur(e: FocusEvent): void } {
  const at = useRef<T | null>(null), here = useRef(false), nearer = useRef<HTMLElement | null>(null), off = useRef<(() => void) | null>(null);
  const ref = useCallback((el: T | null) => {
    off.current?.(); off.current = null; at.current = el;
    if (!el) return;
    let t = 0;
    const lost = () => here.current && document.activeElement === document.body, back = () => {
      if (!lost() || nearer.current?.isConnected) return;
      for (const x of [...el.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea"), el]) { x.focus({ preventScroll: true }); if (!lost()) return; }
    };
    // (a moment later: a dialog that's closing gives the keyboard back itself, if what opened it is still there)
    const seen = new MutationObserver(() => { window.clearTimeout(t); t = window.setTimeout(back, 60); });
    seen.observe(el, { childList: true, subtree: true }); seen.observe(document.body, { childList: true });
    off.current = () => { seen.disconnect(); window.clearTimeout(t); };
  }, []);
  return {
    ref,
    onFocus: (e) => { here.current = byKeyboard(e.target as Element); nearer.current = claimed.get(e.nativeEvent) ?? null; if (at.current) claimed.set(e.nativeEvent, at.current); },
    // gone to another window, or to a question in front of the page, they'll be back; gone anywhere else, they've left. (Of a button that React takes away, it says nothing.)
    onBlur: (e) => { const to = e.relatedTarget as Element | null, asked = to?.closest?.("[role=dialog], [role=alertdialog]"); here.current &&= to ? !!asked && !asked.contains(at.current) : document.activeElement === e.target; },
  };
}

/* ------------------------------ a number that's asked for again and again ------------------------------ */
export interface Late<T> { /** the last answer there was; `fresh` says whether it's the answer to what's asked now */ data: T | null; fresh: boolean; working: boolean; error: string | null; /** changes with every answer */ turn: number; again(): void }
/** Asks a moment after `key` changes. Only the answer to the last question counts, however late the others come; until it's here the
 *  old one stays, not fresh. Null: there's nothing to ask. */
export function useLate<T>(key: string | null, ask: () => Promise<T>, wait = 300): Late<T> {
  const [at, setAt] = useWrong<{ key: string | null; data: T | null; error: string | null; turn: number }>({ key: null, data: null, error: null, turn: 0 }, "That didn’t load. Try again.");
  const [asked, setAsked] = useState(0), q = useRef(ask), first = useRef(true);
  q.current = ask;
  useEffect(() => {
    if (key === null) { setAt((x) => ({ key: null, data: null, error: null, turn: x.turn })); return; }
    let on = true;
    const t = window.setTimeout(() => {
      first.current = false;
      Promise.resolve().then(() => q.current()).then(
        (data) => { if (on) setAt((x) => ({ key, data, error: null, turn: x.turn + 1 })); },
        (e) => { if (on) setAt((x) => ({ key, data: null, error: wordsOf(e), turn: x.turn + 1 })); });
    }, first.current ? 0 : wait);
    return () => { on = false; window.clearTimeout(t); };
  }, [key, asked, wait]);
  const again = useCallback(() => { first.current = true; setAt((x) => ({ ...x, key: null, error: null })); setAsked((n) => n + 1); }, []);
  const same = key !== null && at.key === key;
  return { data: at.data, fresh: same && !at.error, working: key !== null && !same, error: same ? at.error : null, turn: at.turn, again };
}

/* ------------------------------ the campaigns a rule can be about ------------------------------ */
type Known = Pick<CampaignRow, "id" | "name">[];
/** Every campaign that ever went out, newest first: nobody can have got the others. Read once, 50 at a time. */
export function useSentCampaigns(wanted: boolean): { campaigns: Known; ready: boolean; error: string | null; reload(): void } {
  const crm = useCrm();
  const s = useSide<Known>(wanted ? "mkt-sent-campaigns" : "mkt-no-campaigns", async () => {
    const all: Known = [];
    if (!wanted) return all;
    for (let before: number | undefined, i = 0; i < 40; i++) {
      const page = await crm.backend.mktCampaigns({ before });
      all.push(...page.filter((c) => c.startedAt).map(({ id, name }) => ({ id, name })));
      if (page.length < 50) break;
      before = page[page.length - 1].id;
    }
    return all;
  });
  return { campaigns: s.data ?? [], ready: s.state === "ready", error: s.state === "error" ? s.error ?? wordsOf(null) : null, reload: s.reload };
}
export const aboutCampaign = (r: Rules | null | undefined): boolean => !!r?.items.some((x) => x.field === "$campaign");

/** The whole of it in one line, for a chip's title and for somebody who can't see the lines: "Joined is in the last 30 days, and Member is yes". */
export function rulesSentence(r: Rules, known: { fields: ContactField[]; campaigns?: Known }): string {
  return r.items.map((x) => ruleWords(x, known)).join(r.join === "or" ? ", or " : ", and ");
}

/* ------------------------------ one rule ------------------------------ */
/** What's usual to start from: a tick box starts at yes, a number of days at 30. The rest is asked. */
const START: Partial<Record<string, string>> = { days: "30", yesno: "true" };
const kindOf = (type: RuleField["type"], op: string): Kind => opsFor(type).find((o) => o.op === op)?.value ?? null;
/** The same rule about something else, or asked another way: what was typed stays while it still means something. */
export function turned(was: Rule | null, wasType: RuleField["type"] | null, f: RuleField, op?: Rule["op"]): Rule {
  const ops = opsFor(f.type), next = ops.find((o) => o.op === (op ?? was?.op)) ?? ops[0], before = was && wasType ? kindOf(wasType, was.op) : null;
  const value = next.value === null ? undefined : before === next.value && was?.value ? was.value : START[next.value];
  return { field: f.key, op: next.op, ...(value === undefined ? {} : { value }) };
}
const GROUPS = { about: "About them", did: "What they’ve done" } as const;
const day = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

function DateValue({ value, label, onChange, fresh }: { value: string | undefined; label: string; onChange(v: string): void; fresh?: boolean }) {
  const [open, setOpen] = useState(false), btn = useRef<HTMLButtonElement>(null), d = day(value);
  useEffect(() => { if (fresh) setOpen(true); }, [fresh]);
  return (
    <>
      <button ref={btn} type="button" className="kck-select kck-select-val" aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${d ? formatDay(d) : "choose a day"}`} onClick={() => setOpen(true)}>
        <span className={d ? undefined : "kck-quiet"}>{d ? formatDay(d) : "Choose a day"}</span><Icon name="chevronDown" size={12} sw={1.75} />
      </button>
      <DatePicker value={d} label={label} anchorRef={btn} open={open} onClose={() => setOpen(false)} onChange={(v) => { if (v) onChange(v.slice(0, 10)); setOpen(false); }} />
    </>
  );
}
function CampaignValue({ value, onChange, fresh }: { value: string | undefined; onChange(v: string): void; fresh?: boolean }) {
  const { campaigns, ready, error, reload } = useSentCampaigns(true), gone = ready && !!value && !campaigns.some((c) => String(c.id) === value);
  if (error) return <span className="kck-quiet">{error} <button type="button" className="kck-link" onClick={reload}>Try again</button></span>;
  if (!ready) return <span className="kck-quiet">Reading the campaigns…</span>;
  if (!campaigns.length) return <span className="kck-quiet">Nothing has been sent yet</span>;
  return <Choice label="Which campaign" value={value ?? ""} autoOpen={fresh && !value} options={[...(gone ? [{ id: value!, label: "One that isn’t here any more" }] : []), ...campaigns.map((c) => ({ id: String(c.id), label: c.name }))]} onChange={onChange} />;
}
function Value({ kind, rule, label, onChange, fresh }: { kind: Kind; rule: Rule; label: string; onChange(r: Rule): void; fresh?: boolean }) {
  const box = useRef<HTMLInputElement>(null), bare: Rule = { field: rule.field, op: rule.op };
  const set = (value: string) => onChange(value === "" ? bare : { ...bare, value });
  useEffect(() => { if (fresh) { box.current?.focus({ preventScroll: true }); box.current?.select(); } }, [fresh]);
  switch (kind) {
    case null: return null;
    case "yesno": return <Choice label={label} value={rule.value ?? ""} options={[{ id: "true", label: "yes" }, { id: "false", label: "no" }]} onChange={set} />;
    case "campaign": return <CampaignValue value={rule.value} onChange={set} fresh={fresh} />;
    case "date": return <DateValue label={label} value={rule.value} onChange={set} fresh={fresh} />;
    case "days": return (
      <span className="kck-range">
        <input ref={box} className="kfield kck-n" data-size="sm" inputMode="numeric" autoComplete="off" aria-label="How many days" value={rule.value ?? ""} onFocus={(e) => e.currentTarget.select()} onChange={(e) => set(e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 3))} />
        <span className="kck-quiet">{rule.value === "1" ? "day" : "days"}</span>
      </span>);
    case "number": return <input ref={box} className="kfield kcm-p-num" data-size="sm" inputMode="decimal" autoComplete="off" aria-label={label} placeholder="Number" value={rule.value ?? ""} onChange={(e) => set(e.target.value)}
      onBlur={(e) => { const n = parseNumber(e.target.value); if (n && String(n.n) !== e.target.value) set(String(n.n)); }} />;
    default: return <input ref={box} className="kfield" data-size="sm" autoComplete="off" spellCheck={false} aria-label={label} placeholder="Type something" value={rule.value ?? ""} maxLength={200} onChange={(e) => set(e.target.value)} />;
  }
}

function Line({ rule, n, all, fields, lead, fresh, strict, onChange, onRemove }: { rule: Rule; n: number; all: RuleField[]; fields: ContactField[]; lead: ReactNode; fresh: boolean; strict?: boolean; onChange(r: Rule): void; onRemove(): void }) {
  const f = all.find((x) => x.key === rule.field), ops = f ? opsFor(f.type) : [], op = ops.find((o) => o.op === rule.op) ?? null;
  const { campaigns, ready } = useSentCampaigns(rule.field === "$campaign");
  const [left, setLeft] = useState(false), id = useId(), after = useAfterPress();
  // a campaign that has gone can only be seen here: what's unfinished is the rule's own to say
  const problem = rule.field === "$campaign" && ready && rule.value && !campaigns.some((c) => String(c.id) === rule.value) ? "That campaign isn’t here any more. Choose another, or take this rule out." : ruleProblem(rule, fields);
  const say = problem && (strict || left || !f) ? problem : null;
  // the sheet grows by a line, and "Show them" would move from under the pointer that's pressing it
  const leave = (e: FocusEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) after(() => setLeft(true), 300); };
  return (
    <div className="kck-cond-line kcm-p-rule" role="group" aria-label={`Rule ${n}`} aria-describedby={say ? id : undefined} data-bad={say ? "" : undefined} onBlur={leave}>
      {lead}
      <div className="kck-cond">
        <div className="kck-cond-in">
          <Choice label="About" value={rule.field} options={[...(f ? [] : [{ id: rule.field, label: "Something that isn’t here any more" }]), ...all.map((x) => ({ id: x.key, label: x.label, group: GROUPS[x.group] }))]}
            onChange={(key) => { const next = all.find((x) => x.key === key); if (next && key !== rule.field) onChange(turned(rule, f?.type ?? null, next)); }} />
          {f && <Choice label="How" value={op?.op ?? ""} options={ops.map((o) => ({ id: o.op, label: o.label }))} onChange={(o) => onChange(turned(rule, f.type, f, o as Rule["op"]))} />}
          {f && op && <Value key={`${f.type}:${op.value}`} kind={op.value} rule={rule} label={`${f.label} ${op.label}`} onChange={onChange} fresh={fresh} />}
        </div>
        <span className="kck-row-tools"><IconButton icon="x" size="sm" label={`Take rule ${n} out`} onClick={onRemove} /></span>
      </div>
      {say && <p id={id} className="kcm-p-rule-bad">{say}</p>}
    </div>
  );
}

/* ------------------------------ all of them ------------------------------ */
export interface RulesEditorProps { value: Rules; onChange(r: Rules): void; fields: ContactField[]; label?: string; /** say what's missing on every line, not only on those they've been to */ strict?: boolean; /** the button that adds one, for whoever wants to put the cursor there */ addRef?: RefObject<HTMLButtonElement> }
export function RulesEditor({ value, onChange, fields, label = "Rules", strict, addRef }: RulesEditorProps) {
  const all = useMemo(() => ruleFields(fields), [fields]);
  const [fresh, setFresh] = useState(-1), [open, setOpen] = useState(false);
  const own = useRef<HTMLButtonElement>(null), btn = addRef ?? own, n = value.items.length;
  const put = (i: number, r: Rule | null) => {
    setFresh(-1);
    onChange({ ...value, items: r ? value.items.map((x, k) => (k === i ? r : x)) : value.items.filter((_, k) => k !== i) });
    if (!r) window.setTimeout(() => btn.current?.focus({ preventScroll: true }), 0);
  };
  const items = useMemo<PickItem[]>(() => all.map((f) => ({ id: f.key, label: f.label, group: GROUPS[f.group] })), [all]);
  return (
    <div className="kck-group-box kcm-p-rules" role="group" aria-label={label}>
      {value.items.map((r, i) => (
        <Line key={i} rule={r} n={i + 1} all={all} fields={fields} fresh={fresh === i} strict={strict} onChange={(x) => put(i, x)} onRemove={() => put(i, null)}
          lead={i === 0 ? <span className="kck-join">Where</span>
            : i === 1 ? <Choice label="How the rules join" className="kck-join" value={value.join} options={[{ id: "and", label: "And" }, { id: "or", label: "Or" }]} onChange={(join) => onChange({ ...value, join })} />
              : <span className="kck-join kck-quiet">{value.join === "and" ? "And" : "Or"}</span>} />
      ))}
      <div className="kck-adders">
        <button ref={btn} type="button" data-autofocus="" className="kck-add" aria-haspopup="dialog" aria-expanded={open} disabled={n >= MOST_RULES} onClick={() => setOpen(true)}><Icon name="plus" size={14} sw={1.75} />{n ? "Add another rule" : "Add a rule"}</button>
        {n >= MOST_RULES && <span className="kck-quiet">That’s as many as there can be.</span>}
        <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label="Add a rule" width={280}>
          <PickList label="What it’s about" placeholder="Search" searchable={items.length > 9} items={items} onTab={() => setOpen(false)}
            onPick={(p) => { const f = all.find((x) => x.key === p.id); setOpen(false); if (f) { setFresh(n); onChange({ ...value, items: [...value.items, turned(null, null, f)] }); } }} />
        </Pop>
      </div>
    </div>
  );
}

/* ------------------------------ rules in a sheet of their own ------------------------------ */
/** How many people the rules match, whether or not they can get anything. Asked only when every rule is finished. */
export function useMatching(rules: Rules, fields: ContactField[]): Late<number> & { problem: string | null } {
  const crm = useCrm(), problem = rules.items.length ? rulesProblem(rules, fields) : "Add at least one rule.";
  const late = useLate(problem ? null : JSON.stringify(rules), async () => (await crm.backend.mktContacts({ rules, limit: 1 })).total ?? 0);
  return { ...late, problem };
}
export function Matching({ late }: { late: ReturnType<typeof useMatching> }) {
  return (
    <p {...useStay<HTMLParagraphElement>()} tabIndex={-1} className="kcm-p-match" role="status" aria-busy={late.working || undefined} data-old={late.working || undefined}>
      {late.error ? <>{late.error} <button type="button" className="kck-link" onClick={late.again}>Try again</button></> : late.data !== null && !late.problem ? <span key={late.turn}>{late.data === 1 ? "1 person matches" : `${people(late.data)} match`}</span> : late.working ? "Counting…" : " "}
    </p>
  );
}

/** Rules somebody makes for one campaign, or an audience they keep. Nothing leaves here until every rule is finished. */
export function RulesSheet({ open, title, start, name: named, fields, keep, go, onDone, onClose }: {
  open: boolean; title: string; start: Rules; /** given: it's an audience, and has to have a name */ name?: string; fields: ContactField[];
  /** offer to keep them as an audience */ keep?: boolean; go: string; onDone(r: Rules, name: string | null): Promise<void> | void; onClose(): void;
}) {
  return open ? <RulesForm key={JSON.stringify(start) + (named ?? "")} {...{ title, start, fields, keep, go, onDone, onClose }} name={named} /> : null;
}
function RulesForm({ title, start, name: named, fields, keep, go, onDone, onClose }: Omit<Parameters<typeof RulesSheet>[0], "open">) {
  const isAudience = named !== undefined;
  const [rules, setRules] = useState(start), [name, setName] = useState(named ?? ""), [kept, setKept] = useState(isAudience), [strict, setStrict] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useWrong();
  const late = useMatching(rules, fields), add = useRef<HTMLButtonElement>(null), nameBox = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null), noName = kept && !name.trim();
  /** to what's missing: the last thing in the first line that isn't finished, which is where its value goes */
  const toMissing = () => requestAnimationFrame(() => { const all = box.current?.querySelector(".kcm-p-rule[data-bad] .kck-cond-in")?.querySelectorAll<HTMLElement>("input, button"); all?.[all.length - 1]?.focus(); });
  const save = async () => {
    if (busy) return;
    if (late.problem || noName) { setStrict(true); if (noName) nameBox.current?.focus(); else if (!rules.items.length) add.current?.focus(); else toMissing(); return; }
    setBusy(true); setError(null);
    try { await onDone(rules, kept ? name.trim() : null); } catch (e) { setError(wordsOf(e)); setBusy(false); }
  };
  const same = JSON.stringify(rules) === JSON.stringify(start) && name === (named ?? ""), ask = useConfirm();
  const leave = async () => { if (!busy && (same || await ask({ title: "Leave these rules?", body: "What you’ve changed here isn’t kept.", action: "Leave them", cancel: "Go on with them" }))) onClose(); };
  const key = (e: KeyboardEvent<HTMLElement>) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } else escapeTo(() => void leave())(e); };
  return (
    <Sheet open onClose={() => void leave()} label={title} title={title} side="center" width={620}
      footer={<div className="kcm-p-foot"><Matching late={late} /><span className="kcm-p-foot-acts"><Button variant="ghost" disabled={busy} onClick={() => void leave()}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => void save()}>{go}</Button></span></div>}>
      <div ref={box} className="kcm-p-form" onKeyDown={key}>
        {isAudience && <Field label="Name" error={strict && noName ? "Give it a name." : null}>{(p) => <input {...p} ref={nameBox} data-autofocus="" className="kfield" value={name} maxLength={200} autoComplete="off" placeholder="Members who haven’t been in a while" onChange={(e) => setName(e.target.value)} />}</Field>}
        <RulesEditor value={rules} onChange={setRules} fields={fields} strict={strict} addRef={add} />
        {strict && !rules.items.length && <p className="kcm-p-error" role="alert">Add at least one rule: with none, it’s nobody.</p>}
        {keep && !isAudience && (
          <div className="kcm-p-keep">
            <Check checked={kept} onChange={setKept}>Keep it as an audience, to use again</Check>
            {kept && <Field label="Name" error={strict && noName ? "Give it a name." : null}>{(p) => <input {...p} ref={nameBox} className="kfield" value={name} maxLength={200} autoComplete="off" onChange={(e) => setName(e.target.value)} />}</Field>}
          </div>
        )}
        {error && <p className="kcm-p-error" role="alert">{error}</p>}
      </div>
    </Sheet>
  );
}
