/* ============================================================
   KANBO CRM — make or change an attribute, of an object or a list.
   A new one starts from what it should hold; everything it can do is on
   one page after that. What a change would do to records already there is
   said before it's saved, not after.
   ============================================================ */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AttrConfig, AttrOption, Attribute, DefaultToken, Id, Value } from "../../../../supabase/functions/_shared/crm/types";
import { ENRICH_FIELDS } from "../../../../supabase/functions/_shared/crm/types";
import { CURRENCIES, currencyLabel, slugify } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon, Segmented, Sheet, Toggle } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Crm, Src } from "../../contracts";
import { aiOff, aiShown, type CrmBackend } from "../../data/backend";
import { useCrm, useRows } from "../../data/store";
import { AttrIcon, ObjectIcon, OptionPill, ValueField, useConfirm } from "../../kit";
import { CrmLink } from "../../router";
import { everyAttr } from "../record/pageConfig";
import { Check, Choices, Field, Note, an, count, escapeTo, lower, objectOfSrc, useSave } from "./bits";
import {
  CAN_DEFAULT, CAN_MULTI, CAN_UNIQUE, backName, clashes, findKinds, freeTitle, holdSeveral, isDerived, kindOf, kindsFor, missing, readableAttrs, relationEffect, relationSentence, selfSentence, valueIn, type Kind,
} from "./attributeModel";
import { AiTry } from "./AiTry";
import { FormulaEditor, FormulaPreview, useFormulaCheck } from "./FormulaEditor";
import { OptionsEditor, finishOptions, optionProblems, optionUse } from "./OptionsEditor";
import "./settings.css";

export interface AttributeDialogProps {
  src: Src; attribute?: Attribute; onClose(): void; onSaved?(attribute: Attribute): void;
  /** a new one, already named or of a kind already chosen */
  start?: { title?: string; kind?: Kind; target?: Id };
  /** the screen behind shows what was added: don't say it as well */
  quiet?: boolean;
}

export function AttributeDialog({ src, attribute, onClose, onSaved, start, quiet }: AttributeDialogProps) {
  const [kind, setKind] = useState<Kind | null>(attribute ? kindOf(attribute) : start?.kind ?? null);
  // what a new one is called and links to, kept while its kind changes
  const [title, setTitle] = useState(start?.title ?? ""), [target, setTarget] = useState<Id>(start?.target ?? "");
  // one filled by AI stays open once it's made, to be tried
  const [made, setMade] = useState<Attribute | null>(null);
  const live = made ?? attribute;
  // the attribute may change under us (someone else, or a merge we ran): always edit the newest one's id
  return kind
    ? <Form key={live?.id ?? kind.id} src={src} attribute={live} kind={kind} startTitle={title} startTarget={target} named={!!start?.title && title === start.title} quiet={quiet} justMade={!!made}
        onBack={live ? undefined : (t) => { setTitle(t); setKind(null); }} onClose={onClose} onSaved={onSaved} onMade={setMade} />
    : <Kinds src={src} title={title} onPick={(k, t, to) => { if (t !== undefined) setTitle(t); setTarget(to ?? ""); setKind(k); }} onClose={onClose} />;
}

/* ------------------------------------------------------------ what should it hold? */

/** Type a name or a kind: "Asking price" and "currency" both get you there. Arrows move, Enter takes the lit one. */
function Kinds({ src, title, onPick, onClose }: { src: Src; title: string; onPick(k: Kind, title?: string, target?: Id): void; onClose(): void }) {
  const crm = useCrm();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const field = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  const on = src.listId ? crm.list(src.listId)?.name : objectOfSrc(crm, src)?.plural;
  const ai = aiShown(crm), found = useMemo(() => findKinds(q, crm.objects.filter((o) => o.enabled), ai), [q, crm.objects, ai]);
  const typed = q.trim();
  const rest = kindsFor(ai).filter((k) => !found.kinds.includes(k));
  const groups = [...(typed ? [{ name: "Best match", kinds: found.kinds }] : []), ...[...new Set(rest.map((k) => k.group))].map((g) => ({ name: g as string, kinds: rest.filter((k) => k.group === g) }))];
  const order = groups.flatMap((g) => g.kinds);
  const lit = typed ? order[Math.min(at, order.length - 1)] : at > 0 ? order[at - 1] : undefined;
  const pick = (k: Kind) => onPick(k, typed && found.named ? typed : undefined, k.type === "record" ? found.target : undefined);
  const move = (by: number) => {
    const n = Math.max(0, Math.min(typed ? order.length - 1 : order.length, at + by));
    setAt(n);
    requestAnimationFrame(() => box.current?.querySelector("[data-lit]")?.scrollIntoView({ block: "nearest" }));
  };
  return (
    <Sheet open onClose={onClose} label="New attribute" title={`New attribute on ${on ?? "this"}`} width={820} initialFocus={field}>
      <input ref={field} className="kfield kcx-full" data-variant="search" placeholder={title ? `What should “${title}” hold?` : "Type its name, such as “Asking price”, or what it holds"} aria-label="Name it, or search kinds of attribute" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") escapeTo(onClose)(e);
          else if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (lit) pick(lit); }
          else if (e.key === "ArrowDown") { e.preventDefault(); move(1); } else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
        }} />
      <div className="kcx-kinds" ref={box}>
        {groups.map((g) => (
          <section key={g.name} aria-label={g.name}>
            <h3 className="kcx-h3">{g.name}</h3>
            <div className="kcx-kind-grid">
              {g.kinds.map((k) => (
                <button key={k.id} type="button" className="kcx-kind" data-lit={k === lit ? "" : undefined} onClick={() => pick(k)}>
                  <KindIcon kind={k} />
                  <span><span className="kcx-kind-title">{k.title}</span><span className="kcx-kind-body">{k.body}</span></span>
                </button>
              ))}
            </div>
          </section>
        ))}
        <p className="sr-only" role="status">{lit ? `${lit.title}. ${lit.body}. Press Enter to choose it.` : ""}</p>
      </div>
    </Sheet>
  );
}
export function KindIcon({ kind: k }: { kind: Kind }) { return <span className="kcx-kind-icon">{k.make.config?.ai ? <Icon name="sparkles" size={16} /> : <AttrIcon type={k.type} size={16} />}</span>; }

/* ------------------------------------------------------------ everything about it */

interface Draft { title: string; description: string; config: AttrConfig; multi: boolean; required: boolean; unique: boolean; defaultValue: Value | DefaultToken | null }
const isToken = (v: Draft["defaultValue"]): v is DefaultToken => typeof v === "object" && v !== null && !Array.isArray(v) && "token" in v;

/** A new select opens on an empty option to type into. */
const FIRST_OPTION = "tmp-first";
function firstDraft(a: Attribute | undefined, kind: Kind, currency: string, title = ""): Draft {
  if (a) return { title: a.title, description: a.description, config: structuredClone(a.config), multi: a.multi, required: a.required, unique: a.unique, defaultValue: a.defaultValue };
  const options = kind.make.config?.options;
  return { title, description: "", config: { ...structuredClone(kind.make.config ?? {}), ...(options && !options.length ? { options: [{ id: FIRST_OPTION, title: "", color: "blue" as const }] } : {}), ...(kind.type === "currency" ? { currency } : {}) }, multi: !!kind.make.multi, required: false, unique: false, defaultValue: null };
}

function Form({ src, attribute, kind, startTitle, startTarget, named, quiet, justMade, onBack, onClose, onSaved, onMade }: {
  src: Src; attribute?: Attribute; kind: Kind; startTitle: string; startTarget: Id; /** the name was given on purpose, not guessed at */ named: boolean; quiet?: boolean; justMade: boolean;
  onBack?(title: string): void; onClose(): void; onSaved?(a: Attribute): void; onMade(a: Attribute): void;
}) {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const live = attribute ? crm.attr(attribute.id) ?? attribute : undefined;
  const [first] = useState(() => {
    const d = firstDraft(live, kind, crm.settings.currency, startTitle);
    // "People" holds several of them, "Person" one
    return startTarget && !live && crm.object(startTarget)?.plural.toLowerCase() === startTitle.trim().toLowerCase() ? { ...d, multi: true } : d;
  });
  const [draft, setDraft] = useState<Draft>(first);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set(live ? [] : [FIRST_OPTION]));
  const [aiType, setAiType] = useState<"text" | "number" | "checkbox">(live && (live.type === "number" || live.type === "checkbox") ? live.type : "text");
  const [tried, setTried] = useState(false);
  const [busy, save] = useSave();
  const titleRef = useRef<HTMLInputElement>(null), form = useRef<HTMLFormElement>(null), tryRef = useRef<HTMLDivElement>(null);
  // a name it came with is ready to be typed over
  useEffect(() => { if (!attribute && startTitle && !named) titleRef.current?.select(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  // named already: on to the first thing it still needs
  const [start] = useState<RefObject<HTMLElement>>(() => ({ get current() {
    if (justMade) return tryRef.current;
    const next = !attribute && named ? form.current?.querySelector<HTMLElement>(".kcx-opt-name, .kcx-code, .kcx-target, textarea") : null;
    return next && !(next.classList.contains("kcx-target") && startTarget) ? next : titleRef.current;
  } }));
  const { rows, state } = useRows(src);
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const cfg = (p: Partial<AttrConfig>) => setDraft((d) => ({ ...d, config: { ...d.config, ...p } }));

  const object = objectOfSrc(crm, src);
  const list = src.listId ? crm.list(src.listId) : undefined;
  const type = kind.id === "ai_prompt" ? aiType : kind.type;
  const isNew = !live;
  const siblings = everyAttr(crm.attributes, src);
  const noun = src.listId ? { one: "entry", many: "entries" } : { one: lower(object?.singular ?? "record"), many: lower(object?.plural ?? "records") };
  const counted = state === "ready";

  // ---- relationships ----
  const [target, setTarget] = useState<Id>(live?.config.objects?.[0] ?? startTarget);
  const [twoWay, setTwoWay] = useState(!src.listId);
  const [otherMany, setOtherMany] = useState(true);
  const [otherTitle, setOtherTitle] = useState<string | null>(null);
  const other = crm.object(target);
  const inverse = live?.config.inverse ? crm.attr(live.config.inverse) : undefined;
  // two links between the same two objects need two names over there
  const thereTitles = target ? everyAttr(crm.attributes, { objectId: target }).map((a) => a.title) : [];
  const backTitle = otherTitle ?? (object ? freeTitle(target === object.id ? backName(draft.title, object, otherMany) : otherMany ? object.plural : object.singular, [...thereTitles, ...(target === object.id ? [draft.title] : [])]) : "");
  const pairs = isNew && kind.type === "record" && twoWay && !src.listId && !!other;
  const noPair = pairs && crm.level({ objectId: target }) < 3;

  // ---- the attribute as it would be, for checks, defaults and previews ----
  const title = draft.title.trim();
  const probe: Attribute = useMemo(() => ({
    id: live?.id ?? "new", workspaceId: crm.workspaceId, objectId: src.objectId ?? null, listId: src.listId ?? null, slug: live?.slug ?? slugify(title || "new"), title: title || "Default",
    description: draft.description, type, config: draft.config, multi: draft.multi, required: draft.required, unique: draft.unique, system: !!live?.system, archived: false, defaultValue: null, position: live?.position ?? 0,
  }), [live, crm.workspaceId, src.objectId, src.listId, title, draft, type]);

  const readable = useMemo(() => readableAttrs(src, crm.attrsOf, list?.objectId), [src.objectId, src.listId, crm, list?.objectId]);   // eslint-disable-line react-hooks/exhaustive-deps
  const formula = useFormulaCheck(type === "formula" ? draft.config.expr ?? "" : "0", readable, live);
  // money in gives money out, in the same currency, unless they'd rather have a plain number
  const numeric = type === "formula" && formula.ok && (formula.output === "number" || formula.output === "currency");
  const chosen = draft.config.output === "number" || draft.config.output === "currency" ? draft.config.output : undefined;
  const output = !formula.ok ? undefined : numeric ? chosen ?? formula.output : formula.output;
  const money = numeric && output === "currency";
  const formulaMoney = draft.config.currency ?? readable.find((a) => a.type === "currency" && draft.config.expr?.includes(`{${a.slug}}`))?.config.currency ?? crm.settings.currency;
  const formulaConfig: AttrConfig = useMemo(() => {
    const { currency: _c, display: _d, decimals, ...rest } = draft.config;
    return { ...rest, output, ...(numeric && decimals !== undefined ? { decimals } : {}), ...(money ? { currency: formulaMoney, display: draft.config.display ?? "symbol" } : {}) };
  }, [draft.config, output, numeric, money, formulaMoney]);
  const formulaAttr: Attribute = useMemo(() => ({ ...probe, config: formulaConfig }), [probe, formulaConfig]);

  const use = useMemo(() => (live && (type === "select" || type === "status") ? (counted ? optionUse(rows, live) : null) : undefined), [live, type, counted, rows]);
  const clash = useMemo(() => (live && draft.unique && !live.unique && counted ? clashes(rows, live) : []), [live, draft.unique, counted, rows]);
  const lacking = useMemo(() => (live && draft.required && !live.required && counted ? missing(rows, live) : 0), [live, draft.required, counted, rows]);
  const several = useMemo(() => (live?.multi && !draft.multi && counted ? holdSeveral(rows, live) : 0), [live, draft.multi, counted, rows]);

  // ---- what's still wrong ----
  const twin = title && siblings.find((a) => a.id !== live?.id && a.title.trim().toLowerCase() === title.toLowerCase());
  const problems = {
    title: !title ? "Give it a name." : twin ? `There's already an attribute called ${twin.title}.` : null,
    options: type === "select" || type === "status" ? optionProblems(draft.config.options ?? [], type === "status") : null,
    target: type === "record" && !target ? "Choose what it links to." : null,
    back: !pairs || noPair ? null : !backTitle.trim() ? `Say what it's called on ${lower(other!.plural)}.` : thereTitles.some((t) => t.trim().toLowerCase() === backTitle.trim().toLowerCase()) || (target === object?.id && backTitle.trim().toLowerCase() === title.toLowerCase()) ? `${other!.plural} already have something called ${backTitle.trim()}.` : null,
    formula: type === "formula" && !formula.ok ? formula.error : null,
    prompt: draft.config.ai && draft.config.ai.kind !== "summarize" && !draft.config.ai.prompt.trim() ? (draft.config.ai.kind === "classify" ? "Say how to choose between the options." : "Say what to find or write.") : null,
    unique: clash.length ? "Sort out the shared values first." : null,
    several: several ? `${count(several, noun.one, noun.many)} ${several === 1 ? "holds" : "hold"} more than one value. Leave one in each first.` : null,
  };
  const blocked = Object.values(problems).some(Boolean) || (!!live && draft.unique && !live.unique && !counted);
  const dirty = JSON.stringify(draft) !== JSON.stringify(first) || (isNew && target !== startTarget);

  const close = async () => {
    if (busy) return;
    // the question must not hear the same Escape that asked it
    if (dirty) await new Promise((r) => window.setTimeout(r, 0));
    if (dirty && !(await confirm({ title: isNew ? "Leave without making it?" : "Leave without saving?", body: "What you've changed here will be lost.", action: "Leave", danger: true }))) return;
    onClose();
  };

  /** Saves what's here. The saved attribute, or null when something's still wrong or it couldn't be saved. */
  const store = async (): Promise<Attribute | null> => {
    setTried(true);
    if (blocked) { if (problems.title) titleRef.current?.focus(); else window.setTimeout(() => form.current?.querySelector(".kcx-error")?.scrollIntoView({ block: "center" }), 0); return null; }
    const config: AttrConfig = type === "formula" ? { ...formulaConfig } : { ...draft.config };
    // an option a teammate has added since this was opened stays: records may hold it already
    const known = new Set([...(first.config.options ?? []), ...(draft.config.options ?? [])].map((o) => o.id)), theirs = (live?.config.options ?? []).filter((o) => !known.has(o.id));
    if (config.options) config.options = finishOptions([...config.options, ...theirs], fresh);
    if (type === "record") { config.objects = live?.config.objects ?? [target]; if (isNew) delete config.inverse; }
    // a default that names an option made just now needs the option's final id
    let defaultValue = draft.defaultValue;
    if (config.options && defaultValue !== null && !isToken(defaultValue)) {
      const before = (draft.config.options ?? []).filter((o) => o.title.trim());
      const map = new Map(before.map((o, i) => [o.id, config.options![i]?.id]));
      const alive = (id: string) => { const n = map.get(id); return n && !config.options!.find((o) => o.id === n)?.archived ? n : undefined; };
      defaultValue = Array.isArray(defaultValue) ? defaultValue.map(alive).filter((x): x is string => !!x) : typeof defaultValue === "string" ? alive(defaultValue) ?? null : defaultValue;
      if (Array.isArray(defaultValue) && !defaultValue.length) defaultValue = null;
    }
    const body: Partial<Attribute> = {
      title, description: draft.description.trim(), config, multi: draft.multi, required: draft.required && !isDerived(probe), unique: draft.unique && !src.listId, defaultValue: isDerived(probe) || !CAN_DEFAULT.has(type) ? null : defaultValue,
    };
    // what wasn't touched here isn't sent, so a teammate's change to it since then stands
    if (live) for (const k of ["description", "multi", "required", "unique", "defaultValue", ...(type === "formula" ? [] : ["config" as const])] as const) if (JSON.stringify(draft[k]) === JSON.stringify(first[k])) delete body[k];
    const saved = await save((b: CrmBackend) => b.saveAttribute(
      live ? { id: live.id, ...body } : { ...body, type, objectId: src.objectId ?? null, listId: src.listId ?? null, slug: slugify(title, crm.attributes.filter((a) => (src.listId ? a.listId === src.listId : a.objectId === src.objectId)).map((a) => a.slug)) },
      pairs && !noPair ? { objectId: target, title: backTitle.trim() || object?.plural || "Linked", multi: otherMany } : undefined,
    ));
    if (!saved?.length) return null;
    const out = saved.find((a) => (live ? a.id === live.id : a.title === title && (src.listId ? a.listId === src.listId : a.objectId === src.objectId))) ?? saved[0];
    onSaved?.(out);
    return out;
  };
  const submit = async () => {
    if (live && !dirty) { onClose(); return; }
    const out = await store();
    if (!out) return;
    if (!live && out.config.ai && crm.ai && rows.length) { onMade(out); return; }
    if (live) toast.success(`${title} saved`); else if (!quiet) toast.success(`${title} added to ${list?.name ?? object?.plural ?? "the CRM"}`);
    onClose();
  };
  /** Saved, with the dialog still open on it. */
  const keep = async (): Promise<Attribute | null> => {
    const out = await store();
    if (out) { const now = firstDraft(out, kind, crm.settings.currency); setDraft(now); Object.assign(first, now); setFresh(new Set()); }
    return out;
  };

  const merge = async (from: AttrOption, into: AttrOption) => {
    if (!live) return;
    const hit = rows.filter((r) => { const v = valueIn(r, live); return Array.isArray(v) ? v.includes(from.id) : v === from.id; });
    const yes = await confirm({ title: `Merge ${from.title} into ${into.title}?`, body: hit.length ? `${count(hit.length, noun.one, noun.many)} will move to ${into.title}, and ${from.title} goes for good.` : `Nothing uses ${from.title}, so it simply goes.`, action: "Merge", danger: true });
    if (!yes) return;
    const swap = (v: Value | null | undefined): Value => (Array.isArray(v) ? [...new Set(v.map((x) => (x === from.id ? into.id : x)))] : into.id);
    const ok = await save(async (b) => {
      for (let i = 0; i < hit.length; i += 500) {
        const part = hit.slice(i, i + 500);
        if (live.listId) await b.saveEntries(live.listId, part.map((r) => ({ id: r.entry!.id, values: { [live.id]: swap(valueIn(r, live)) } })));
        else await b.saveRecords(live.objectId!, part.map((r) => ({ id: r.record.id, values: { [live.id]: swap(valueIn(r, live)) } })));
      }
      const now = crm.attr(live.id) ?? live;
      const dv = now.defaultValue === from.id ? into.id : now.defaultValue;
      await b.saveAttribute({ id: live.id, defaultValue: dv, config: { ...now.config, options: (now.config.options ?? []).filter((o) => o.id !== from.id) } });
      return true;
    });
    if (!ok) return;
    const drop = (d: Draft): Draft => ({ ...d, defaultValue: d.defaultValue === from.id ? into.id : d.defaultValue, config: { ...d.config, options: d.config.options?.filter((o) => o.id !== from.id) } });
    setDraft(drop);
    Object.assign(first, drop(first));
    toast.success(`${from.title} merged into ${into.title}`);
  };

  const enrichable = !src.listId && (object?.slug === "people" || object?.slug === "companies") ? (ENRICH_FOR[type] ?? []).filter((f) => !NOT_ON[object!.slug]?.includes(f) || f === draft.config.enrich) : [];

  return (
    <Sheet open onClose={() => { void close(); }} label={live ? `Edit ${live.title}` : "New attribute"} title={live ? live.title : `New attribute on ${list?.name ?? object?.plural ?? "this"}`} width={680} initialFocus={start}
      footer={<>
        {justMade && !dirty ? null : <Button onClick={() => { void close(); }} disabled={busy}>Cancel</Button>}
        <Button variant="primary" loading={busy} onClick={() => { void submit(); }}>{justMade && !dirty ? "Done" : live ? "Save" : draft.config.ai && crm.ai && rows.length ? "Add and try it" : "Add attribute"}</Button>
      </>}>
      <form ref={form} className="kcx-form" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy) { e.preventDefault(); void submit(); } else escapeTo(() => { void close(); })(e); }} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {justMade && <div ref={tryRef} tabIndex={-1} className="kcx-made"><Note><p><strong>{live?.title}</strong> is on {list?.name ?? object?.plural}. See what it says about a few before you fill them all.</p></Note></div>}
        {justMade && live && <AiTry attr={live} rows={rows} ready={counted} dirty={dirty} save={keep} noun={noun} />}
        <p className="kcx-kindline">
          {draft.config.ai ? <Icon name="sparkles" size={16} /> : <AttrIcon type={type} size={16} />}<strong>{kind.title}</strong>{live ? <span>on {list?.name ?? object?.plural}</span> : onBack && <button type="button" className="kcx-link" disabled={busy} onClick={() => onBack(draft.title)}>Change</button>}
          {live && <code className="kcx-slug" title="Its name in formulas, templates and imports">{`{${live.slug}}`}</code>}
        </p>
        {live && !justMade && <p className="kcx-hint">What it holds can't be changed once it's made.{live.system ? " For something else, add a new attribute." : " For another type, add a new attribute, then archive this one."}</p>}
        <Field label="Name" error={tried || twin ? problems.title : null}>
          {(p) => <input {...p} ref={titleRef} className="kfield" value={draft.title} maxLength={80} autoComplete="off" placeholder={PLACEHOLDER[kind.id] ?? "Name"} onChange={(e) => set({ title: e.target.value })} />}
        </Field>
        <Field label="Description" optional hint="Shown when someone points at its name.">
          {(p) => <input {...p} className="kfield" value={draft.description} maxLength={300} onChange={(e) => set({ description: e.target.value })} />}
        </Field>

        {(type === "select" || type === "status") && (
          <div className="kcx-field">
            <span className="kcx-label">{type === "status" ? "Stages" : "Options"}</span>
            <OptionsEditor options={draft.config.options ?? []} onChange={(options) => cfg({ options })} status={type === "status"} fresh={fresh} onFresh={(id) => setFresh((s) => new Set(s).add(id))} use={use} noun={noun} onMerge={live ? (a, b) => { void merge(a, b); } : undefined} busy={busy} />
            {tried && problems.options && <p className="kcx-error" role="alert">{problems.options}</p>}
            {type === "status" && <p className="kcx-hint">Win rates and forecasts read what each stage means. A record past its target days shows in red on boards.</p>}
          </div>
        )}

        {type === "record" && (isNew
          ? <Relation from={object ? { singular: list ? "entry" : object.singular, plural: list ? "Entries" : object.plural } : { singular: "Record", plural: "Records" }} list={!!src.listId} self={!list && target === object?.id ? draft.title.trim() || "This" : null} target={target} onTarget={(id) => { setTarget(id); const o = crm.object(id); if (o && !draft.title.trim()) set({ title: draft.multi ? o.plural : o.singular }); }}
              crm={crm} many={draft.multi} onMany={(multi) => set({ multi })} twoWay={twoWay} onTwoWay={setTwoWay} otherMany={otherMany} onOtherMany={setOtherMany} otherTitle={backTitle} onOtherTitle={setOtherTitle} otherError={tried || otherTitle !== null ? problems.back : null} noPair={noPair} error={tried ? problems.target : null} />
          : <div className="kcx-field">
              <span className="kcx-label">Links to</span>
              <p className="kcx-relation">{(live!.config.objects ?? []).map((id) => crm.object(id)).filter((o) => !!o).map((o) => <span key={o!.id} className="kcx-objname"><ObjectIcon icon={o!.icon} color={o!.color} size={18} />{o!.plural}</span>)}</p>
              {object && other && <Note>{!list && target === object.id ? selfSentence(object, title, inverse?.title ?? "", draft.multi, inverse?.multi ?? true, !!inverse) : relationSentence(list ? { singular: "entry", plural: "Entries" } : object, other, draft.multi, inverse?.multi ?? true, !!inverse)}</Note>}
              {inverse && other && <p className="kcx-hint">On {other.plural} it's called <CrmLink className="kcx-link" to={{ page: "settings", section: "objects", id: other.id }} onClick={onClose}>{inverse.title}</CrmLink>. Both sides stay in step.</p>}
              <Segmented ariaLabel={`Each ${noun.one} has`} value={draft.multi ? "many" : "one"} onChange={(v) => set({ multi: v === "many" })} options={[{ value: "one", label: `One ${lower(other?.singular ?? "record")}` }, { value: "many", label: `Many ${lower(other?.plural ?? "records")}` }]} />
              {problems.several && <p className="kcx-error" role="alert">{problems.several}</p>}
            </div>)}

        {type === "currency" && (
          <div className="kcx-row">
            <Currency value={draft.config.currency ?? crm.settings.currency} onChange={(currency) => cfg({ currency })} hint={live && draft.config.currency !== first.config.currency ? "Amounts keep their numbers; only the currency changes." : undefined} />
            <Field label="Shown as">{(p) => <select {...p} className="kfield" value={draft.config.display ?? "symbol"} onChange={(e) => cfg({ display: e.target.value as AttrConfig["display"] })}><option value="symbol">£1,200</option><option value="code">GBP 1,200</option><option value="name">1,200 British pounds</option><option value="narrow">Shortest symbol</option></select>}</Field>
            <Decimals value={draft.config.decimals} onChange={(decimals) => cfg({ decimals })} onAuto={() => cfg({ decimals: undefined })} />
          </div>
        )}
        {type === "number" && !draft.config.ai && (
          <div className="kcx-row">
            <Decimals value={draft.config.decimals ?? 0} onChange={(decimals) => cfg({ decimals })} />
            {!draft.config.percent && <Check checked={draft.config.grouping !== false} onChange={(grouping) => cfg({ grouping })}>Commas in thousands (12,000)</Check>}
          </div>
        )}
        {(type === "date" || type === "timestamp") && <Check checked={!!draft.config.relative} onChange={(relative) => cfg({ relative })}>Show how long ago or how soon (“3 days ago”)</Check>}

        {type === "formula" && (
          <Field label="Formula">
            {(p) => <>
              <FormulaEditor id={p.id} describedBy={p["aria-describedby"]} expr={draft.config.expr ?? ""} onChange={(expr) => cfg({ expr })} attrs={readable} state={formula} />
              {numeric && (
                <div className="kcx-row">
                  <Field label="Shown as">{(q) => <select {...q} className="kfield" value={money ? "currency" : "number"} onChange={(e) => cfg({ output: e.target.value as "number" | "currency" })}><option value="number">A number</option><option value="currency">An amount of money</option></select>}</Field>
                  {money && <Currency value={formulaMoney} onChange={(currency) => cfg({ currency })} />}
                  <Decimals value={draft.config.decimals} onChange={(decimals) => cfg({ decimals })} onAuto={() => cfg({ decimals: undefined })} />
                </div>
              )}
              {formula.ok && <><span className="kcx-label">On real {noun.many}</span><FormulaPreview attr={formulaAttr} rows={rows} ready={counted} /></>}
            </>}
          </Field>
        )}

        {draft.config.ai && <Ai config={draft.config} onChange={cfg} attrs={readable.filter((a) => a.id !== live?.id)} live={!!live} error={tried ? problems.prompt : null} aiType={kind.id === "ai_prompt" && isNew ? aiType : null} onType={setAiType} />}

        {live?.config.ai && !justMade && crm.ai && <AiTry attr={live} rows={rows} ready={counted} dirty={dirty} save={keep} noun={noun} />}

        {enrichable.length > 0 && !draft.config.ai && (
          <Field label="Fill it automatically" hint="From public details about the person or company. It never writes over what someone typed.">
            {(p) => <select {...p} className="kfield" value={draft.config.enrich ?? ""} onChange={(e) => cfg({ enrich: e.target.value || null })}><option value="">No, people fill it in</option>{enrichable.map((f) => <option key={f} value={f}>With the {ENRICH_WORDS[f]}</option>)}</select>}
          </Field>
        )}

        {!isDerived(probe) && (
          <div className="kcx-toggles">
            {CAN_MULTI.has(type) && type !== "select" && <Toggle label="More than one value" description={type === "user" ? "Several teammates at once" : "Several on one record"} checked={draft.multi} onChange={(multi) => set({ multi, defaultValue: null })} />}
            {type === "select" && live && <Toggle label="More than one option at once" checked={draft.multi} onChange={(multi) => set({ multi, defaultValue: null })} />}
            {problems.several && type !== "record" && <p className="kcx-error" role="alert">{problems.several}</p>}
            {type !== "checkbox" && <Toggle label="Required" description={`${an(noun.one).replace(/^./, (c) => c.toUpperCase())} can't be added without it`} checked={draft.required} onChange={(required) => set({ required })} />}
            {lacking > 0 && <Note tone="warn">{count(lacking, noun.one, noun.many)} {lacking === 1 ? "has" : "have"} no {title ? lower(title) : "value"} yet. {lacking === 1 ? "It stays as it is" : "They stay as they are"}. From now on nobody can add one without it, or clear it.</Note>}
            {!src.listId && CAN_UNIQUE.has(type) && <Toggle label="Unique" description={`No two ${noun.many} can share a value. Imports can find records by it.`} checked={draft.unique} onChange={(unique) => set({ unique })} />}
            {live && draft.unique && !live.unique && !counted && <p className="kcx-hint" role="status">Checking existing {noun.many}…</p>}
            {clash.length > 0 && (
              <Note tone="error">
                <p>{count(clash.length, "value")} {clash.length === 1 ? "is" : "are"} shared, so this can't be unique yet. Merge or change these first:</p>
                <ul className="kcx-clashes">{clash.slice(0, 5).map((c) => <li key={c.value}><strong>{c.value}</strong> {c.records.slice(0, 4).map((r, i) => <span key={r.id}>{i > 0 && ", "}{object ? <CrmLink className="kcx-link" target="_blank" to={{ page: "record", slug: object.slug, id: r.id }}>{r.name}</CrmLink> : r.name}</span>)}{c.records.length > 4 && ` and ${c.records.length - 4} more`}</li>)}</ul>
                {clash.length > 5 && <p>And {count(clash.length - 5, "more value", "more values")}.</p>}
              </Note>
            )}
          </div>
        )}

        {CAN_DEFAULT.has(type) && !isDerived(probe) && !draft.unique && <DefaultValue probe={{ ...probe, config: { ...draft.config, options: draft.config.options?.filter((o) => o.title.trim() && !o.archived) }, required: false }} value={draft.defaultValue} onChange={(defaultValue) => set({ defaultValue })} noun={noun} />}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Sheet>
  );
}

const PLACEHOLDER: Partial<Record<Kind["id"], string>> = { text: "Next step", number: "Seats", currency: "Budget", percent: "Discount", date: "Renewal date", select: "Source", multiselect: "Interests", status: "Stage", user: "Account manager", formula: "Commission", ai_summarize: "In a sentence", ai_classify: "Best fit", ai_research: "Latest news", ai_prompt: "Opening line" };
const ENRICH_FOR: Partial<Record<Attribute["type"], string[]>> = { text: ["description", "job_title"], url: ["linkedin", "twitter", "facebook", "instagram"], location: ["primary_location"], date: ["foundation_date"], select: ["categories", "employee_range"] };
/** what makes no sense to look for: a company has no job title, a person no number of employees */
const NOT_ON: Partial<Record<string, string[]>> = { companies: ["job_title"], people: ["categories", "employee_range", "foundation_date"] };
const ENRICH_WORDS: Record<string, string> = { description: "description", job_title: "job title", linkedin: "LinkedIn page", twitter: "X (Twitter) page", facebook: "Facebook page", instagram: "Instagram page", primary_location: "main location", foundation_date: "date founded", categories: "categories", employee_range: "number of employees" } satisfies Partial<Record<(typeof ENRICH_FIELDS)[number], string>>;

export function Currency({ value, onChange, hint, label = "Currency" }: { value: string; onChange(v: string): void; hint?: string; label?: string }) {
  const common = ["GBP", "EUR", "USD"];
  const rest = CURRENCIES.filter((c) => !common.includes(c));
  return (
    <Field label={label} hint={hint}>
      {(p) => <select {...p} className="kfield" value={value} onChange={(e) => onChange(e.target.value)}>
        <optgroup label="Common">{common.map((c) => <option key={c} value={c}>{currencyLabel(c)}</option>)}</optgroup>
        <optgroup label="All">{(rest.includes(value) || common.includes(value) ? rest : [value, ...rest]).map((c) => <option key={c} value={c}>{currencyLabel(c)}</option>)}</optgroup>
      </select>}
    </Field>
  );
}
function Decimals({ value, onChange, onAuto }: { value: 0 | 1 | 2 | undefined; onChange(v: 0 | 1 | 2): void; /** offers "as many as it needs", which is what no choice means */ onAuto?(): void }) {
  const at = value === undefined ? (onAuto ? "auto" : "0") : (String(value) as "0" | "1" | "2");
  return <div className="kcx-field"><span className="kcx-label">Decimal places</span><Segmented<"auto" | "0" | "1" | "2"> ariaLabel="Decimal places" value={at} onChange={(v) => (v === "auto" ? onAuto?.() : onChange(Number(v) as 0 | 1 | 2))} options={[...(onAuto ? [{ value: "auto" as const, label: "As needed" }] : []), { value: "0", label: "0" }, { value: "1", label: "1" }, { value: "2", label: "2" }]} /></div>;
}

function DefaultValue({ probe, value, onChange, noun }: { probe: Attribute; value: Draft["defaultValue"]; onChange(v: Draft["defaultValue"]): void; noun: { one: string } }) {
  const token = isToken(value) ? value.token : null;
  const word = probe.type === "user" ? { token: "me" as const, label: "Whoever adds it" } : probe.type === "date" || probe.type === "timestamp" ? { token: "today" as const, label: probe.type === "date" ? "The day it's added" : "The moment it's added" } : null;
  return (
    <div className="kcx-field">
      <span className="kcx-label">Starts as<span className="kcx-optional"> (optional)</span></span>
      {word && <Check checked={token === word.token} onChange={(on) => onChange(on ? { token: word.token } : null)}>{word.label}</Check>}
      {!token && <ValueField attr={{ ...probe, title: "Default value" }} layout="stack" hideLabel value={isToken(value) ? null : value} onChange={onChange} />}
      <p className="kcx-hint">What a new {noun.one} gets when nobody fills this in.</p>
    </div>
  );
}

/* ------------------------------------------------------------ relationships */

function Relation({ from, list, self, target, onTarget, crm, many, onMany, twoWay, onTwoWay, otherMany, onOtherMany, otherTitle, onOtherTitle, otherError, noPair, error }: {
  from: { singular: string; plural: string }; list: boolean; /** it links to its own kind: what this side is called, as the two would read the same */ self: string | null; target: Id; onTarget(id: Id): void; crm: Crm; many: boolean; onMany(v: boolean): void;
  twoWay: boolean; onTwoWay(v: boolean): void; otherMany: boolean; onOtherMany(v: boolean): void; otherTitle: string; onOtherTitle(v: string): void; otherError: string | null; /** they can't change the other object, so it can only be one way */ noPair: boolean; error: string | null;
}) {
  const other = crm.object(target);
  const two = twoWay && !list && !noPair;
  const near = self ? `“${self}” holds` : `Each ${lower(from.singular)} has`, far = self ? `“${otherTitle.trim() || "The other side"}” holds` : `Each ${lower(other?.singular ?? "")} has`;
  const effect = other && two && !self ? relationEffect(from, other, many, otherMany) : null;
  return (
    <div className="kcx-field">
      <fieldset className="kcx-targets">
        <legend className="kcx-label">Links to</legend>
        {crm.objects.filter((o) => o.enabled).map((o) => (
          <button key={o.id} type="button" className="kcx-target" aria-pressed={o.id === target} onClick={() => onTarget(o.id)}><ObjectIcon icon={o.icon} color={o.color} size={20} />{o.plural}</button>
        ))}
      </fieldset>
      {error && <p className="kcx-error" role="alert">{error}</p>}
      {other && (
        <div className="kcx-relate">
          <div className="kcx-relate-side">
            <span className="kcx-label">{near}</span>
            <Segmented ariaLabel={near} value={many ? "many" : "one"} onChange={(v) => onMany(v === "many")} options={[{ value: "one", label: `One ${lower(other.singular)}` }, { value: "many", label: `Many ${lower(other.plural)}` }]} />
          </div>
          {!list && (noPair ? <p className="kcx-hint">To show it on {lower(other.plural)} too, you need full access to {lower(other.plural)}.</p> : <Toggle label={self ? "Show it from the other side too" : `Show it on ${lower(other.plural)} too`} description="Change either side and the other follows" checked={twoWay} onChange={onTwoWay} />)}
          {two && (
            <>
              <div className="kcx-relate-side">
                <span className="kcx-label">{far}</span>
                <Segmented ariaLabel={far} value={otherMany ? "many" : "one"} onChange={(v) => onOtherMany(v === "many")} options={[{ value: "one", label: `One ${lower(from.singular)}` }, { value: "many", label: `Many ${lower(from.plural)}` }]} />
              </div>
              <Field label={self ? "What the other side is called" : `Its name on ${lower(other.plural)}`} error={otherError}>{(p) => <input {...p} className="kfield" value={otherTitle} maxLength={80} onChange={(e) => onOtherTitle(e.target.value)} />}</Field>
            </>
          )}
          <div className="kcx-relate-say" role="status">
            <Icon name="link" size={16} />
            <div><p>{self ? selfSentence(from, self, otherTitle, many, otherMany, two) : relationSentence(from, other, many, otherMany, two)}</p>{effect && <p className="kcx-hint">{effect}</p>}{list && <p className="kcx-hint">Lists link one way: the {lower(other.singular)} doesn't show it.</p>}</div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ filled by AI */

const AI_PROMPT: Record<NonNullable<AttrConfig["ai"]>["kind"], { label: string; placeholder: string; optional?: boolean }> = {
  summarize: { label: "Anything it should focus on", placeholder: "What they do and why they came to us", optional: true },
  classify: { label: "How to choose", placeholder: "Hot if they've replied in the last two weeks and have a budget. Otherwise warm or cold." },
  research: { label: "What to find out", placeholder: "Has this company raised money in the last year? How much, and from whom?" },
  prompt: { label: "What to write", placeholder: "One friendly opening line for an email, based on their role and company." },
};
function Ai({ config, onChange, attrs, live, error, aiType, onType }: { live: boolean; config: AttrConfig; onChange(p: Partial<AttrConfig>): void; attrs: Attribute[]; error: string | null; aiType: "text" | "number" | "checkbox" | null; onType(t: "text" | "number" | "checkbox"): void }) {
  const ai = config.ai!, crm = useCrm(), off = aiOff(crm);
  const p0 = AI_PROMPT[ai.kind];
  const useful = attrs.filter((a) => a.type !== "interaction" && a.type !== "strength" && !a.archived);
  const chosen = new Set(ai.inputs);
  return (
    <>
      {off && <Note>{off} You can set this up now, then fill it in once it's ready.</Note>}
      {!off && ai.kind === "research" && !crm.settings.aiWeb && <Note>It reads each company's own website. To search the rest of the web too, {crm.isAdmin ? <>turn on “Research on the web” in <CrmLink className="kcx-link" to={{ page: "settings", section: "data" }}>Settings, under Data</CrmLink></> : "an admin can turn on “Research on the web” in Settings, under Data"}.</Note>}
      {aiType && <Choices label="The answer is" value={aiType} onChange={onType} options={[{ value: "text", title: "Text" }, { value: "number", title: "A number" }, { value: "checkbox", title: "Yes or no" }]} />}
      <Field label={p0.label} optional={p0.optional} error={error}>
        {(p) => <textarea {...p} className="kfield" rows={3} maxLength={2000} placeholder={p0.placeholder} value={ai.prompt} onChange={(e) => onChange({ ai: { ...ai, prompt: e.target.value } })} />}
      </Field>
      <fieldset className="kcx-field kcx-inputs">
        <legend className="kcx-label">What it reads</legend>
        <p className="kcx-hint">{chosen.size ? `Only ${count(chosen.size, "attribute")} below.` : "Everything on the record. Choose some to keep it to those."}</p>
        <div className="kcx-help-attrs">
          {useful.map((a) => <button key={a.id} type="button" className="kcx-chip" aria-pressed={chosen.has(a.id)} onClick={() => onChange({ ai: { ...ai, inputs: chosen.has(a.id) ? ai.inputs.filter((x) => x !== a.id) : [...ai.inputs, a.id] } })}><AttrIcon type={a.type} size={14} />{a.title}</button>)}
        </div>
      </fieldset>
      {!off && <p className="kcx-hint">It fills in when you ask: {live ? "below, or from a table by selecting records" : "once it's made you can try it on a few records, then fill the rest from here or from a table"}. It uses your workspace's AI allowance.</p>}
      {ai.kind === "classify" && !!config.options?.filter((o) => o.title.trim()).length && <p className="kcx-pills">{config.options.filter((o) => o.title.trim() && !o.archived).map((o) => <OptionPill key={o.id} option={o} />)}</p>}
    </>
  );
}
