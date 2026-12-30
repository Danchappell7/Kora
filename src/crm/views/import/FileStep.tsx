/* Step 1: a file dropped, chosen or pasted; how it was read; which row names the columns. */
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { CrmList, CrmObject, ImportKind } from "../../../../supabase/functions/_shared/crm/types";
import { Button, Icon, IconButton, Meter } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { go } from "../../router";
import { DELIMITERS, ENCODINGS, toCsv, download, type Delimiter, type Encoding } from "../../lib/csv";
import { Field, Note, count, lower, nf, useSave } from "../settings/bits";
import { IMPORTABLE, type ImportEnv } from "./engine";
import { fromList, guessObject, namesIts } from "./guess";
import { listFor, listNameOf } from "./lists";
import { FIELDS } from "./activity";
import { printOf, type Carry } from "./drafts";
import type { Left } from "./job";
import { MAX_ROWS, openFile, openText, otherSheet, reread, tableOf, type Source } from "./source";

const size = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Rows being pasted, kept above the step: choosing what they are builds the page again, and mustn't lose them. */
export interface Pasting { /** null: not pasting */ text: string | null; set(t: string | null): void; /** the drop-down was just used, so it's where the keyboard goes on from */ chose: { current: boolean } }

export function FileStep({ kind = "records", object, list, source, onSource, onNext, looking, unfinished, carry, pasting: paste }: { pasting: Pasting; /** notes and tasks go on records of any object */ kind?: ImportKind; object?: CrmObject; list?: CrmList; source: Source | null; onSource(s: Source | null): void; onNext(): void; looking: boolean; unfinished: { left: Left; onCarryOn(): void; onForget(): void } | null; /** a draft, or one that stopped part way: its file is asked for again */ carry?: Carry | null }) {
  const crm = useCrm();
  const [reading, setReading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false), pasting = paste.text !== null, text = paste.text ?? "";
  const pick = useRef<HTMLInputElement>(null), stop = useRef<AbortController | null>(null), what = useRef<HTMLSelectElement>(null);
  useEffect(() => { if (paste.chose.current) what.current?.focus({ preventScroll: true }); paste.chose.current = false; }, [paste.chose]);
  useEffect(() => () => stop.current?.abort(), []);
  // what was pressed to bring the rows in has gone: go on from the file, not from the top of the page
  const card = useRef<HTMLDivElement>(null), had = useRef(!!source);
  useEffect(() => { if (source && !had.current && (!document.activeElement || document.activeElement === document.body)) card.current?.focus({ preventScroll: true }); had.current = !!source; }, [source]);

  const envOf = (x: CrmObject): ImportEnv => ({ object: x, listId: null, attrs: crm.attrsOf({ objectId: x.id }), listAttrs: [], attrsOf: (id) => crm.attrsOf({ objectId: id }), objectOf: (id) => crm.object(id), members: crm.members, me: crm.me.id, currency: crm.settings.currency, tz: "UTC" });
  /** What the rows are: the records they're from, when it's a file that came out of this CRM, or what its columns say. */
  const kindOf = async (s: Source): Promise<{ objectId: string; listId: string | null } | null> => {
    if (s.header < 0) return null;
    const t = tableOf(s), at = t.headers.findIndex((h) => /^record id$/i.test(h));
    const ids = at < 0 ? [] : t.rows.map((r) => r[at]).filter((x) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x)).slice(0, 20);
    if (ids.length) {
      const home = await crm.backend.recordsById(ids).then((r) => r[0]?.objectId, () => undefined);
      if (home && objects.some((o) => o.id === home)) {
        // a list's export holds the list's own columns
        const own = new Set(crm.attrsOf({ objectId: home }).map((a) => a.title.toLowerCase())), said = new Set(t.headers.map((h) => h.toLowerCase()));
        const fit = lists.filter((l) => l.objectId === home).map((l) => ({ l, n: crm.attrsOf({ listId: l.id }).filter((a) => said.has(a.title.toLowerCase()) && !own.has(a.title.toLowerCase())).length })).sort((a, b) => b.n - a.n)[0];
        return { objectId: home, listId: fit && fit.n >= 2 ? fit.l.id : null };
      }
    }
    const o = guessObject(t, objects, envOf);
    // a list from somewhere else, and there's one of its name here
    const same = o && fromList(t.headers) ? lists.find((l) => l.objectId === o.id && l.name.trim().toLowerCase() === listNameOf(s.name).toLowerCase()) : undefined;
    if (o && same) return { objectId: o.id, listId: same.id };
    // someone chose the list: "Company, Stage" is a row of it as much as it's a deal
    if (list && object && o?.id !== object.id && namesIts(t, { ...envOf(object), listId: list.id, listAttrs: crm.attrsOf({ listId: list.id }) })) return null;
    return o && { objectId: o.id, listId: null };
  };
  const into = (k: { objectId: string; listId: string | null }) => go(k.listId ? { page: "import", listId: k.listId } : { page: "import", objectSlug: crm.object(k.objectId)?.slug }, { replace: true });
  const found = (s: Source, k: Awaited<ReturnType<typeof kindOf>>) => {
    const { looksLike: _was, ...rest } = s;
    if (kind !== "records") { onSource(rest); return; }
    // somewhere was chosen before the file was: it stays, but say so when the file looks like something else
    if (object && !source?.guessed) { onSource({ ...rest, ...(k && (k.objectId !== object.id || (k.listId && k.listId !== list?.id)) ? { looksLike: k } : {}) }); return; }
    onSource({ ...rest, ...(k || source?.guessed ? { guessed: true } : {}) });
    if (k) into(k);
  };
  const read = async (work: (o: { signal: AbortSignal; onProgress(n: number): void }) => Promise<Source>) => {
    stop.current?.abort();
    const control = new AbortController();
    stop.current = control;
    setError(null); setReading(0);
    try { const s = await work({ signal: control.signal, onProgress: setReading }); const k = kind === "records" ? await kindOf(s) : null; if (!control.signal.aborted) { found(s, k); paste.set(null); } }
    catch (e) { if ((e as Error).name === "AbortError") return; setError(e instanceof Error && e.message ? e.message : "That file couldn't be read."); }
    if (stop.current === control) setReading(null);
  };
  const take = (files: FileList | null) => { const f = files?.[0]; if (f) void read((o) => openFile(f, o)); };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); };

  const objects = crm.objects.filter((o) => o.enabled && crm.level({ objectId: o.id }) >= 2).sort((a, b) => a.position - b.position);
  const lists = crm.lists.filter((l) => !l.archived && crm.level({ listId: l.id }) >= 2 && objects.some((o) => o.id === l.objectId));
  const sample = () => {
    if (kind !== "records") { download(`${kind === "notes" ? "Notes" : "Tasks"} to import.csv`, toCsv([[...FIELDS[kind].map((f) => f.label), "Contact email", "Company website", "Deal name"]], { bom: true }), "text/csv;charset=utf-8"); return; }
    const attrs = [...(list ? crm.attrsOf({ listId: list.id }) : []), ...crm.attrsOf({ objectId: object!.id })].filter((a) => IMPORTABLE.has(a.type));
    download(`${list?.name ?? object!.plural} to import.csv`, toCsv([attrs.map((a) => a.title)], { bom: true }), "text/csv;charset=utf-8");
  };
  const place = kind !== "records" ? `t:${kind}` : list ? `l:${list.id}` : object ? `o:${object.slug}` : "", ready = kind !== "records" || !!object;
  // carrying on: is it the same file as before?
  const part = carry && carry.imp.status !== "draft" ? carry.plan.through + 1 : 0;
  const again = useMemo(() => { if (!carry || !source || source.header >= source.rows.length) return null; const t = tableOf(source); return { same: printOf(t) === carry.plan.print, rows: t.rows.length, columns: t.headers.filter((h) => carry.plan.headers.some((x) => x.toLowerCase() === h.toLowerCase())).length }; }, [carry, source]);
  const rows = source ? Math.min(MAX_ROWS, source.rows.length - source.header - 1) : 0;
  const unseen = source?.unseen ?? [], hidden = source?.hidden?.size ? source.nums.slice(source.header + 1).slice(0, rows).filter((n) => source.hidden!.has(n)).length : 0;

  return (
    <div className="kcx-form kcx-step">
      <Field label="Import into" hint={source?.guessed && object ? (list ? `Going by the file, these are from the list ${list.name}. Change it if they aren't.` : `Going by the file, these are ${lower(object.plural)}. Change it if they aren't.`) : undefined}>
        {(p) => (
          <select {...p} ref={what} className="kfield kcx-narrow" value={place} disabled={!!carry} onChange={(e) => { const [k, v] = [e.target.value.slice(0, 1), e.target.value.slice(2)]; paste.chose.current = (k === "t") !== (kind !== "records") || kind !== "records"; if (source) onSource({ ...source, guessed: false, looksLike: undefined }); if (v) go(k === "t" ? { page: "import", tab: v as "notes" | "tasks" } : k === "l" ? { page: "import", listId: v } : { page: "import", objectSlug: v }, { replace: true }); }}>
            {!ready && <option value="">Choose what these rows are</option>}
            <optgroup label="Objects">{objects.map((o) => <option key={o.id} value={`o:${o.slug}`}>{o.plural}</option>)}</optgroup>
            {lists.length > 0 && <optgroup label="Lists (the records go in too)">{lists.map((l) => <option key={l.id} value={`l:${l.id}`}>{l.name}, {lower(crm.object(l.objectId)?.plural ?? "")}</option>)}</optgroup>}
            <optgroup label="On records that are here already"><option value="t:notes">Notes</option><option value="t:tasks">Tasks</option></optgroup>
          </select>
        )}
      </Field>

      {carry && !source && (
        <Note><p>Choose “{carry.imp.name}” again to carry on. {part ? `The first ${nf(part)} of its ${count(carry.plan.rows, "row")} are in already, and won't be sent twice.` : "Your choices for it are kept."} Kanbo never keeps a file's rows, so it needs the file itself.</p></Note>
      )}
      {unfinished && !source && !carry && (
        <Note tone="warn">
          <p>“{unfinished.left.name}” stopped with {count(unfinished.left.rows.length, "row")} of {nf(unfinished.left.total)} still to go into {lower(unfinished.left.listId ? crm.list(unfinished.left.listId)?.name ?? "the list" : crm.object(unfinished.left.objectId)?.plural ?? "the CRM")}. You see them checked again before anything is saved.{!unfinished.left.options.match && " Its last few rows may be in already, so look for them first."}</p>
          <div className="kcx-acts"><Button size="sm" variant="primary" onClick={unfinished.onCarryOn}>Carry on</Button><Button size="sm" variant="ghost" onClick={unfinished.onForget}>Forget it</Button></div>
        </Note>
      )}
      {!source && !pasting && (
        <div className="kcx-drop" data-over={over || undefined} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
          <Icon name="archive" size={24} sw={1.5} />
          <p><strong>Drop a CSV or Excel file here</strong></p>
          <p className="kcx-hint">Up to {nf(MAX_ROWS)} rows, from a spreadsheet, Attio, HubSpot, Pipedrive or another CRM.</p>
          <div className="kcx-acts"><Button variant="primary" loading={reading !== null} onClick={() => pick.current?.click()}>Choose a file</Button><Button onClick={() => { paste.set(""); setError(null); }}>Paste rows</Button></div>
          {ready && <button type="button" className="kcx-link" onClick={sample}>Get an empty CSV with the right columns</button>}
        </div>
      )}
      <input ref={pick} type="file" className="sr-only" tabIndex={-1} accept=".csv,.tsv,.txt,.xlsx,.xlsm,text/csv,text/tab-separated-values,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" aria-label="Choose a CSV or Excel file" onChange={(e) => { take(e.target.files); e.target.value = ""; }} />

      {pasting && (
        <>
          <Field label="Paste rows" hint="Copy them from a spreadsheet, with the row of column names.">{(p) => <textarea {...p} className="kfield kcx-paste" rows={10} autoFocus spellCheck={false} value={text} placeholder={"Name\tEmail\nPriya Shah\tpriya@example.com"} onChange={(e) => paste.set(e.target.value)} />}</Field>
          <div className="kcx-acts"><Button variant="primary" loading={reading !== null} disabled={!text.trim()} onClick={() => { void read((o) => openText(text, o)); }}>Use these rows</Button><Button variant="ghost" onClick={() => paste.set(null)}>Choose a file instead</Button></div>
        </>
      )}
      {reading !== null && reading > 0 && reading < 1 && <Meter label="Reading the file" value={Math.round(reading * 100)} showValue />}
      {error && <Note tone="error">{error}</Note>}

      {source && (
        <>
          <div ref={card} tabIndex={-1} className="kcx-filecard">
            <Icon name="notes" size={16} /><span><strong>{source.name}</strong><span>{source.size > 0 && `${size(source.size)}, `}{count(rows, "row")}</span></span>
            {source.sheets && source.sheets.length > 1 && <label className="kcx-mini-field"><span>Sheet</span><select className="kfield" data-size="sm" value={source.sheet} onChange={(e) => { const n = Number(e.target.value); void read((o) => otherSheet(source, n, o)); }}>{source.sheets.map((x, i) => <option key={i} value={i}>{x}</option>)}</select></label>}
            {source.bytes && !source.sheets && <label className="kcx-mini-field"><span>Letters</span><select className="kfield" data-size="sm" value={source.encoding} onChange={(e) => { void read((o) => reread(source, { encoding: e.target.value as Encoding }, o)); }}>{ENCODINGS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select></label>}
            {!source.sheets && <label className="kcx-mini-field"><span>Split at</span><select className="kfield" data-size="sm" value={source.delimiter} onChange={(e) => { void read((o) => reread(source, { delimiter: e.target.value as Delimiter }, o)); }}>{DELIMITERS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}</select></label>}
            <IconButton icon="x" size="sm" label="Choose another file" onClick={() => { onSource(null); setError(null); }} />
          </div>
          {unseen.length > 0 && <Note tone="warn">Excel hides {unseen.length === 1 ? "a sheet" : count(unseen.length, "sheet")} in this workbook, {unseen.slice(0, 3).map((n) => `“${n}”`).join(", ")}{unseen.length > 3 ? " and more" : ""}, so Kanbo hasn't read {unseen.length === 1 ? "it" : "them"}. If there's anything on {unseen.length === 1 ? "it" : "one"} that you want, unhide it in Excel, save, and choose the file again.</Note>}
          {hidden > 0 && <Note tone="warn">Excel hides {nf(hidden)} of these rows, because of a filter perhaps. {hidden === 1 ? "It's in the file all the same, so it'd come in too. If it shouldn't" : "They're in the file all the same, so they'd come in too. If they shouldn't"}, copy what you can see into a new file, and choose that.</Note>}
          {source.cut && <Note tone="warn">This file has more than {nf(MAX_ROWS)} rows. The first {nf(MAX_ROWS)} are here; split the rest into another file.</Note>}
          {again && carry && (again.same ? <Note><p>That's the one. {part ? `Kanbo carries on from row ${nf(part + 1)}.` : "Your choices are back."}</p></Note>
            : <Note tone="warn"><p>This isn't the file from last time: that one had {count(carry.plan.rows, "row")} and this has {nf(again.rows)}. {again.columns ? "Your choices still go to the columns with the same names." : "None of its columns have the same names, so you'd choose again."}{part ? " It starts from its first row, as a new import. Rows that are in already are matched, as you chose." : ""}</p></Note>)}
          {source.looksLike && object && (() => {
            const k = source.looksLike, to = k.listId ? crm.list(k.listId)?.name : lower(crm.object(k.objectId)?.plural ?? "");
            return to ? <Note tone="warn"><p>These look like {k.listId ? <>rows from the list {to}</> : to}, and they're going into {list?.name ?? lower(object.plural)}.</p><div className="kcx-acts"><Button size="sm" onClick={() => { onSource({ ...source, looksLike: undefined }); into(k); }}>Import into {to}</Button></div></Note> : null;
          })()}
          {kind === "records" && object && !list && !carry && fromList(tableOf({ ...source, rows: source.rows.slice(0, source.header + 2) }).headers) && <OwnList key={source.name} source={source} object={object} lists={lists} onMade={(l) => { onSource({ ...source, guessed: false, looksLike: undefined }); into({ objectId: object.id, listId: l.id }); }} />}
          <HeaderPicker source={source} onHeader={(header) => onSource({ ...source, header })} />
          {rows === 0 && <Note tone="error">There are no rows under the one you chose. Choose a row further up, or say there are no column names.</Note>}
          <div className="kcx-step-foot"><span /><Button variant="primary" size="lg" iconRight="arrowRight" disabled={!ready || rows === 0 || reading !== null} loading={looking} onClick={onNext}>{ready ? "Next: columns" : "Choose what to import into"}</Button></div>
        </>
      )}
    </div>
  );
}

/** A list's own export: what it says about each place in the list needs a list to go in. */
function OwnList({ source, object, lists, onMade }: { source: Source; object: CrmObject; lists: CrmList[]; onMade(l: CrmList): void }) {
  const crm = useCrm(), [busy, save] = useSave(), [name, setName] = useState(() => listNameOf(source.name));
  const make = () => { if (name.trim()) void save((b) => listFor(b, crm.lists, object, name)).then((l) => { if (l) onMade(l); }); };
  return (
    <Note>
      <p>This file is from a list. Put it in a list here, and what it says about each place in the list is kept, even where one {lower(object.singular)} is in it twice. {lists.some((l) => l.objectId === object.id) ? "Choose one of your lists above, or make one now." : "Make one now, or carry on without."}</p>
      <div><form className="kcx-acts" onSubmit={(e) => { e.preventDefault(); make(); }}>
        <input className="kfield kcx-narrow" aria-label="Name of the new list" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" loading={busy} disabled={!name.trim()}>Make this list</Button>
      </form></div>
    </Note>
  );
}

function HeaderPicker({ source, onHeader }: { source: Source; onHeader(n: number): void }) {
  const head = source.rows.slice(0, 8);
  const width = Math.min(30, Math.max(...head.map((r) => r.length)));
  return (
    <div className="kcx-field">
      <span className="kcx-label" id="kcx-hdr">Which row has the column names?</span>
      <div className="kcx-scroll">
        <table className="kcx-grid" aria-labelledby="kcx-hdr">
          <tbody>
            {head.map((r, i) => (
              <tr key={i} data-header={i === source.header || undefined} data-above={i < source.header || undefined} onClick={() => onHeader(i)}>
                <td className="kcx-grid-pick"><input type="radio" name="kcx-header" checked={i === source.header} onChange={() => onHeader(i)} aria-label={`Row ${i + 1}: ${r.filter(Boolean).slice(0, 4).join(", ")}`} /></td>
                {Array.from({ length: width }, (_, c) => <td key={c}>{(r[c] ?? "").slice(0, 80)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <label className="kcx-check"><input type="radio" name="kcx-header" checked={source.header === -1} onChange={() => onHeader(-1)} /><span>None of them. The first row is already data.</span></label>
    </div>
  );
}
