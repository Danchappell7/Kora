/* ============================================================
   KANBO CRM KIT: finding a record. Searches as you type (the ones you opened
   lately show at once, the server's answer replaces them), ticks several when
   asked, and makes a new one from what you typed.
   ============================================================ */
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { formatValue, isEmpty, normalizeValue } from "../../../supabase/functions/_shared/crm/values";
import type { Attribute, CrmRecord, Id, Value, Values } from "../../../supabase/functions/_shared/crm/types";
import type { Crm, RecordPickerProps } from "../contracts";
import { CrmError } from "../data/backend";
import { useCrm, useRecordNames, useWrong } from "../data/store";
import { noteRecent, useRecents } from "../shell/prefs";
import { Icon } from "../../components/primitives/Icon";
import { mayAddBack } from "./addBack";
import { Pop, plural, rank, useDebounced, usePopLeave } from "./base";
import { RecordAvatar } from "./atoms";
import { useOverlaysMaybe } from "./overlay";
import { PickList, type PickItem } from "./PickList";
import { NEAR_NAMES, useNearNames } from "./useNearNames";

/** Where a record stands: its stage, then what it's worth ("Proposal", "£12,000"). */
export function recordStanding(crm: Pick<Crm, "attrsOf" | "evalCtx">, r: CrmRecord): string[] {
  const attrs = crm.attrsOf({ objectId: r.objectId });
  return (["status", "currency"] as const).flatMap((type) => {
    const a = attrs.find((x) => x.type === type && !isEmpty(r.values[x.id]));
    return (a && formatValue(a, r.values[a.id], crm.evalCtx())) || [];
  });
}
/** What tells two records with one name apart: an address, a website or a phone; for one without (a deal), where it stands. */
export function recordHint(crm: Crm, r: CrmRecord): string {
  const attrs = crm.attrsOf({ objectId: r.objectId });
  for (const type of ["email", "domain", "phone"] as const) {
    for (const a of attrs) if (a.type === type) { const v = r.values[a.id]; const s = Array.isArray(v) ? v[0] : v; if (typeof s === "string" && s) return s; }
  }
  return recordStanding(crm, r).join(" · ");
}
const words = (r: CrmRecord): string => Object.values(r.values).flatMap((v) => typeof v === "string" && v.length < 120 ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === "string" && /[@.]/.test(x)) : []).join(" ");

/** The attribute a record is named by. */
export function nameAttrOf(crm: Crm, objectId: Id): Attribute | undefined {
  const attrs = crm.attrsOf({ objectId }), chosen = crm.object(objectId)?.nameAttribute;
  return (chosen ? attrs.find((a) => a.id === chosen) : undefined) ?? attrs.find((a) => a.type === "name") ?? attrs.find((a) => a.slug === "name") ?? attrs.find((a) => a.type === "text");
}
/** A new record's values from one line of text: an address or a website goes where it belongs. `missing` names what must be filled in elsewhere. */
export function valuesFromText(crm: Crm, objectId: Id, text: string): { values: Values; missing: string[] } {
  const attrs = crm.attrsOf({ objectId }), ctx = crm.evalCtx(), t = text.trim();
  const values: Values = {};
  const put = (a: Attribute | undefined, raw: unknown) => { if (!a) return false; const n = normalizeValue(a, raw, ctx); if (!n.ok || n.value === null) return false; values[a.id] = n.value; return true; };
  const nameAttr = nameAttrOf(crm, objectId);
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? attrs.find((a) => a.type === "email") : undefined;
  const domain = !email && /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?$/i.test(t) ? attrs.find((a) => a.type === "domain") : undefined;
  const nice = (s: string) => s.split(/[._+-]+/).filter(Boolean).map((w) => w[0].toLocaleUpperCase() + w.slice(1)).join(" ");
  if (email && put(email, t)) put(nameAttr, nice(t.split("@")[0]));
  else if (domain && put(domain, t)) put(nameAttr, nice(t.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(".")[0]));
  else put(nameAttr, t);
  // (an object can be named by an email address, a website or an option, which these words may not be: the form asks for it)
  const missing: string[] = nameAttr && values[nameAttr.id] == null && !nameAttr.required ? [nameAttr.title] : [];
  for (const a of attrs) {
    if (!a.required || a.defaultValue != null || values[a.id] != null) continue;
    const first = a.config.options?.find((o) => !o.archived);
    if (a.type === "status" && first) values[a.id] = first.id;
    else if (a.type === "user") values[a.id] = a.multi ? [crm.me.id] : crm.me.id;
    else if (a.type === "checkbox") values[a.id] = false as Value;
    else missing.push(a.title);
  }
  return { values, missing };
}

export interface RecordPickBodyProps {
  objectIds: Id[]; multi?: boolean; value: Id[]; onChange(ids: Id[]): void; allowCreate?: boolean; exclude?: Id[];
  onDone(): void; onTab?(shift: boolean): void; inputRef?: RefObject<HTMLInputElement>; initialQuery?: string; label?: string;
}
export function RecordPickBody({ objectIds, multi, value, onChange, allowCreate, exclude, onDone, onTab, inputRef, initialQuery = "", label }: RecordPickBodyProps) {
  const crm = useCrm();
  const overlays = useOverlaysMaybe(), aside = usePopLeave();
  const [q, setQ] = useState(() => aside?.kept.current.q ?? initialQuery);
  const wait = useDebounced(q.trim(), 140);
  const key = objectIds.join(",");
  const [found, setFound] = useState<{ q: string; rows: CrmRecord[] } | null>(null);
  const [failed, setFailed] = useWrong(null, "That didn’t work. Try again.");
  const [again, setAgain] = useState(0);
  const [creating, setCreating] = useState<string | null>(null);
  const recentIds = useRecents(crm.workspaceId, crm.me.id);
  const recents = useRecordNames(useMemo(() => recentIds.slice(0, 20), [recentIds]));
  const chosen = useRecordNames(value);
  // ticked ones stay on top in the order they were when the picker opened, so nothing jumps under the pointer
  const [first] = useState(value);

  useEffect(() => {
    let live = true;
    setFailed(null);
    crm.backend.search(wait, { objectIds: key ? key.split(",") : undefined, limit: 40 }).then(
      (rows) => { if (live) setFound({ q: wait, rows }); },
      (e: unknown) => { if (live) setFailed(e instanceof CrmError ? e.message : "Search didn't answer. Check your connection and try again."); });
    return () => { live = false; };
  }, [crm.backend, wait, key, again]);

  const similar = useNearNames(q.trim(), found?.q === q.trim() ? found.rows : null, objectIds);

  /** the whole form can open over this, and be waited for */
  const form = !!overlays && !!aside;
  const objects = objectIds.map((id) => crm.object(id)).filter((o): o is NonNullable<typeof o> => !!o?.enabled);
  const noun = objects.length === 1 ? objects[0].plural.toLowerCase() : "records";
  const one = objects.length === 1 ? objects[0].singular.toLowerCase() : "record";
  const items = useMemo<PickItem[]>(() => {
    const out: PickItem[] = [], seen = new Set<Id>(exclude ?? []);
    const query = q.trim();
    const add = (r: CrmRecord | undefined, group?: string, near = false) => {
      if (!r || seen.has(r.id) || (objectIds.length && !objectIds.includes(r.objectId)) || !crm.object(r.objectId)?.enabled) return;
      seen.add(r.id);
      const hint = recordHint(crm, r);
      out.push({ id: r.id, label: r.name || "No name", group, near, on: value.includes(r.id), lead: <RecordAvatar record={r} size={20} />, meta: hint && hint !== r.name ? hint : objects.length > 1 ? crm.object(r.objectId)?.singular : undefined });
    };
    if (!query) {
      for (const id of [...first, ...value]) add(chosen.get(id) ?? crm.peek(id), "Chosen");
      for (const id of recentIds) add(recents.get(id), "Recent");
      for (const r of found?.q === "" ? found.rows : []) add(r, "Recently updated");
    } else {
      if (found?.q === query) for (const r of found.rows) add(r);
      else {
        // while the server thinks: what's already here
        const here = [...recents.values(), ...chosen.values(), ...(found?.rows ?? [])];
        for (const r of here.map((r) => ({ r, s: Math.max(rank(r.name, query), rank(words(r), query) ? 1 : 0) })).filter((x) => x.s).sort((a, b) => b.s - a.s)) add(r.r);
      }
    }
    if (allowCreate && query) {
      // not until the search has answered, or a quick Enter makes a second copy of a record that's already here
      const waiting = !failed && found?.q !== query;
      for (const o of objects) {
        if (crm.level({ objectId: o.id }) < 2) continue;
        const { missing } = valuesFromText(crm, o.id, query);
        out.push({ id: `new:${o.id}`, always: true, label: `Create ${o.singular.toLowerCase()} “${query}”`, lead: <Icon name="plus" size={16} sw={1.75} />, disabled: (!!missing.length && !form) || !!creating || waiting, meta: missing.length ? `${form ? "asks for" : "needs"} ${missing.join(", ")}` : creating === o.id ? <span className="kspin kck-spin" /> : undefined });
      }
    }
    // last, after "Create": they may well mean a new one that's only spelt like it, and Enter does what it always did
    if (query) for (const r of similar.near) add(r, NEAR_NAMES, true);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, found, failed, recents, chosen, value, creating, crm, key, allowCreate, similar.near]);

  const choose = (id: Id) => {
    noteRecent(crm.workspaceId, crm.me.id, id);
    if (multi) onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
    else { onChange([id]); onDone(); }
  };
  const create = async (objectId: Id) => {
    const { values, missing } = valuesFromText(crm, objectId, q);
    if (missing.length) {
      if (!overlays || !aside) return;
      // it needs more than a name: the whole form, with what was typed in it. What's made there is chosen when it closes.
      const { kept } = aside;
      kept.current = { q };
      aside.leave();
      overlays.createRecord({ objectId, values, onCreated: (r) => { kept.current = { q: "", made: [...(kept.current.made ?? []), r.id] }; } });
      return;
    }
    setCreating(objectId);
    try {
      if (!(await mayAddBack(crm, objectId, values))) { setCreating(null); return; }
      const [r] = await crm.act.saveRecords(objectId, [{ values }]);
      setCreating(null);
      if (r) { setQ(""); choose(r.id); }
    } catch { setCreating(null); /* the store has said why; what was typed stays */ }
  };
  useEffect(() => {
    const made = aside?.kept.current.made;
    if (!aside || !made?.length) return;
    aside.kept.current = {};
    for (const id of made) noteRecent(crm.workspaceId, crm.me.id, id);
    if (multi) onChange([...new Set([...value, ...made])]);
    else { onChange(made.slice(-1)); onDone(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const retry = failed && <span className="kck-failed" role="alert">{failed} <button type="button" className="kck-link" onClick={() => setAgain((n) => n + 1)}>Try again</button></span>;
  return (
    <PickList
      label={label ?? `Choose ${multi ? noun : `a ${one}`}`} placeholder={`Search ${noun}`} items={items} query={q} onQuery={setQ} multi={multi} inputRef={inputRef}
      loading={!failed && (found?.q !== q.trim())}
      onPick={(i) => { if (i.id.startsWith("new:")) void create(i.id.slice(4)); else if (!multi && value[0] === i.id) onDone(); else choose(i.id); }}
      onSubmit={onDone}
      onTab={(shift, i) => { if (i && !i.id.startsWith("new:") && !value.includes(i.id)) choose(i.id); if (onTab) onTab(shift); else onDone(); }}
      onKey={(e) => { if (e.key === "Backspace" && !q && multi && value.length) { e.preventDefault(); onChange(value.slice(0, -1)); } }}
      empty={retry ? retry : similar.waiting ? "" : q.trim() ? `No ${noun} match “${q.trim()}”` : `Type to find ${noun}${allowCreate ? ", or to add one" : ""}`}
      footer={retry && items.length ? retry : value.length ? <><span>{multi ? `${plural(value.length, one, noun)} chosen` : ""}</span><button type="button" className="kck-link" onClick={() => { onChange([]); if (!multi) onDone(); }}>{multi ? "Clear all" : "Clear"}</button></> : undefined}
    />
  );
}

export function RecordPicker({ objectIds, multi, value, onChange, anchorRef, open, onClose, allowCreate }: RecordPickerProps) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <Pop open={open} anchorRef={anchorRef} onClose={onClose} label="Choose records" leaves initialFocus={field} fitAnchor minWidth={300} width="min(360px, calc(100vw - 16px))">
      {open && <RecordPickBody objectIds={objectIds} multi={multi} value={value} onChange={onChange} allowCreate={allowCreate} onDone={onClose} inputRef={field} />}
    </Pop>
  );
}
