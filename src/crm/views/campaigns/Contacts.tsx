/* ============================================================
   KANBO CRM — Campaigns, Contacts: everybody a campaign could go to and
   what each has said, apart from the CRM's own People. Finding them,
   one of them beside the list, importing them, unsubscribing them, and
   taking them away as a file.
   ============================================================ */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { rulesProblem } from "../../../../supabase/functions/_shared/campaigns/rules";
import type { Brand, CampaignSetup, ContactField, ContactRow, ContactsAsk, ContactsShow, FieldType, Rules } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { useToast } from "../../../components/Toast";
import { Button, EmptyState, IconButton, Pill, Sheet } from "../../../components/primitives";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { PHONE } from "../../../lib/breakpoints";
import { chunk, lazyComponent } from "../../../lib/lazyLoad";
import { useCrm, useWrong } from "../../data/store";
import { Choice, Menu, RelTime, Skeleton, useConfirm } from "../../kit";
import { cx, useDebounced } from "../../kit/base";
import { download, fileName, toCsv } from "../../lib/csv";
import { go, useCrmRoute } from "../../router";
import { Field, Note } from "../settings/bits";
import { AddToList, ContactPanel, SayNo, brandsOf, standing, stopped, theirName } from "./ContactPanel";
import { ImportStrip } from "./importJob";
import { NO_RULES, RulesSheet, aboutCampaign, rulesSentence, useSentCampaigns, useStay, wordsOf } from "./Rules";
import "./people.css";

const ImportContacts = lazyComponent(chunk(() => import("./ImportContacts")), (m) => m.ImportContacts, "ImportContacts");

/* ------------------------------ a long list, a hundred at a time ------------------------------ */
const PAGE = 100;
export interface PeopleRead { rows: ContactRow[] | null; total: number | null; /** what's shown answers what's asked */ fresh: boolean; error: string | null; more: boolean; moreBusy: boolean; readMore(): void; again(): void; put(id: number, row: ContactRow | null): void }
/** Reads the people somebody asked for. An answer that comes after the next question is dropped; the old rows stay, greyed, until then. */
export function usePeople(ask: Omit<ContactsAsk, "after" | "limit"> | null): PeopleRead {
  const crm = useCrm(), toast = useToast(), key = ask ? JSON.stringify(ask) : null;
  const [s, setS] = useWrong<{ key: string | null; rows: ContactRow[] | null; total: number | null; more: boolean; error: string | null }>({ key: null, rows: null, total: null, more: false, error: null }, "That didn’t load. Try again.");
  const [round, setRound] = useState(0), [moreBusy, setMoreBusy] = useState(false), run = useRef(0);
  useEffect(() => {
    const mine = ++run.current;
    setMoreBusy(false);
    if (!key) return;
    crm.backend.mktContacts({ ...(JSON.parse(key) as ContactsAsk), limit: PAGE }).then(
      (p) => { if (mine === run.current) setS({ key, rows: p.rows, total: p.total, more: p.rows.length >= PAGE && (p.total === null || p.total > p.rows.length), error: null }); },
      (e) => { if (mine === run.current) setS((x) => ({ ...x, key, error: wordsOf(e) })); });
    return () => { run.current++; };
  }, [crm.backend, key, round]);
  const readMore = useCallback(async () => {
    const last = s.rows?.[s.rows.length - 1], mine = run.current;
    if (!last || !s.key || moreBusy) return;
    setMoreBusy(true);
    try {
      const p = await crm.backend.mktContacts({ ...(JSON.parse(s.key) as ContactsAsk), after: last.id, limit: PAGE });
      if (mine === run.current) setS((x) => ({ ...x, rows: [...(x.rows ?? []), ...p.rows], more: p.rows.length >= PAGE }));
    } catch (e) { if (mine === run.current) toast.error(wordsOf(e)); } finally { if (mine === run.current) setMoreBusy(false); }
  }, [crm.backend, s.rows, s.key, moreBusy, toast]);
  const again = useCallback(() => { setS((x) => ({ ...x, error: null })); setRound((n) => n + 1); }, []);
  const put = useCallback((id: number, row: ContactRow | null) => setS((x) => (!x.rows ? x : row ? { ...x, rows: x.rows.map((r) => (r.id === id ? row : r)) } : { ...x, rows: x.rows.filter((r) => r.id !== id), total: x.total === null ? null : x.total - 1 })), []);
  return { rows: s.rows, total: s.total, fresh: s.key === key && !s.error, error: s.key === key ? s.error : null, more: s.more, moreBusy, readMore: () => void readMore(), again, put };
}

function Stands({ c, brands, brandId }: { c: ContactRow; brands: Brand[]; brandId: number | null }) {
  const off = stopped(c), one = brandId ?? (brands.length === 1 ? brands[0].id : null);
  if (off) return <Pill tone={off.tone}>{off.words}</Pill>;
  if (one !== null) { const s = standing(c, one); return <Pill tone={s.tone}>{s.words}</Pill>; }
  const said = brands.filter((b) => c.brands[b.id]);
  if (!said.length) return <Pill tone="warn">Hasn’t agreed</Pill>;
  if (brands.every((b) => c.brands[b.id] === "unsubscribed")) return <Pill tone="neutral">Unsubscribed</Pill>;
  return <span className="kcm-p-stands">{said.map((b) => { const yes = c.brands[b.id] === "subscribed"; return <Pill key={b.id} tone={yes ? "ok" : "neutral"} icon={yes ? "check" : "x"} title={`${b.name}: ${yes ? "can get emails" : "unsubscribed"}`}><span className="kck-sr">{yes ? "Can get emails from " : "Unsubscribed from "}</span>{b.name}</Pill>; })}</span>;
}

/** The people themselves. `acts`: what can be done with the ones that are ticked. */
export function PeopleList({ people: p, setup, brandId = null, label, onOpen, acts, empty }: { people: PeopleRead; setup: CampaignSetup; brandId?: number | null; label: string; onOpen(id: number): void; acts(ids: number[], rows: ContactRow[], clear: () => void): JSX.Element; empty: JSX.Element }) {
  const brands = brandsOf(setup), [on, setOn] = useState<ReadonlySet<number>>(new Set()), last = useRef<number | null>(null), rows = p.rows;
  const stay = useStay<HTMLDivElement>();
  // the last of them takes "Show more" away with it: on to the first of the ones that came
  const body = useRef<HTMLTableSectionElement>(null), more = useRef(0);
  useEffect(() => { if (more.current && rows && rows.length > more.current) { if (!p.more && document.activeElement === document.body) body.current?.rows[more.current]?.querySelector<HTMLElement>(".kcm-p-person button")?.focus(); more.current = 0; } }, [rows, p.more]);
  // somebody who isn't in the list any more isn't ticked either
  const ticked = useMemo(() => (rows && on.size ? rows.filter((r) => on.has(r.id)) : []), [rows, on]), all = !!rows?.length && ticked.length === rows.length;
  const tickAll = () => setOn(new Set(rows!.map((r) => r.id)));
  const tick = (i: number, shift: boolean) => {
    const id = rows![i].id, next = new Set(on), yes = !on.has(id), from = shift && last.current !== null ? rows!.findIndex((r) => r.id === last.current) : i;
    for (let k = Math.min(from < 0 ? i : from, i); k <= Math.max(from < 0 ? i : from, i); k++) if (yes) next.add(rows![k].id); else next.delete(rows![k].id);
    last.current = id; setOn(next);
  };
  return (
    <div {...stay} className="kcm-p-list">
      {p.error && <Note tone="error">{p.error} <button type="button" className="kck-link" onClick={p.again}>Try again</button></Note>}
      {!rows && !p.error && <Skeleton rows={8} label="Reading the people" />}
      {rows && <div className="kcm-p-bar" data-on={ticked.length ? "" : undefined}>
        <span role="status" className="kcm-p-total">{ticked.length ? `${num(ticked.length)} ticked` : p.total === null ? "" : people(p.total)}</span>
        {ticked.length > 0 && <span className="kcm-p-bar-acts">{acts(ticked.map((r) => r.id), ticked, () => setOn(new Set()))}{!all && <Button size="sm" variant="ghost" className="kcm-p-all" onClick={tickAll}>Tick all {num(rows.length)}</Button>}<Button size="sm" variant="ghost" onClick={() => setOn(new Set())}>Untick them</Button></span>}
      </div>}
      {rows && (!rows.length ? empty : (
        <table className="kcm-p-table" aria-label={label} aria-busy={!p.fresh || undefined} data-old={p.fresh ? undefined : ""}>
          <thead><tr>
            <th className="kcm-p-tick"><label><input type="checkbox" aria-label={all ? "Untick everybody shown" : "Tick everybody shown"} checked={all} ref={(el) => { if (el) el.indeterminate = !all && ticked.length > 0; }} onChange={() => (all ? setOn(new Set()) : tickAll())} /></label></th>
            <th scope="col">Person</th><th scope="col">Emails</th><th scope="col">Last opened</th><th scope="col">Last clicked</th><th scope="col">Added</th>
          </tr></thead>
          <tbody ref={body}>
            {rows.map((c, i) => {
              const name = theirName(c);
              return (
                <tr key={c.id} data-on={on.has(c.id) || undefined} onClick={(e) => { if (!(e.target as HTMLElement).closest("button, input, a, label") && !window.getSelection()?.toString()) onOpen(c.id); }}>
                  <td className="kcm-p-tick"><label><input type="checkbox" aria-label={`Tick ${name}`} checked={on.has(c.id)} onChange={() => {}} onClick={(e) => tick(i, e.shiftKey)} /></label></td>
                  <td className="kcm-p-person"><button type="button" onClick={() => onOpen(c.id)}>{name}</button>{name !== c.email && <span>{c.email}</span>}</td>
                  <td data-th="Emails"><Stands c={c} brands={brands} brandId={brandId} /></td>
                  <td data-th="Last opened">{c.lastOpenAt ? <RelTime iso={c.lastOpenAt} /> : <span className="kck-quiet">Not yet</span>}</td>
                  <td data-th="Last clicked">{c.lastClickAt ? <RelTime iso={c.lastClickAt} /> : <span className="kck-quiet">Not yet</span>}</td>
                  <td data-th="Added"><RelTime iso={c.createdAt} mode="date" /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
      {rows && p.more && <Button size="sm" loading={p.moreBusy} onClick={() => { more.current = rows.length; p.readMore(); }}>Show more</Button>}
    </div>
  );
}

/* ------------------------------ what's missing before anything can go ------------------------------ */
/** Nothing can be sent for a brand until the people who've unsubscribed from it are in. This says so, and what to do about it. */
export function NoesMissing({ setup, reload, onBring }: { setup: CampaignSetup; reload(): void; onBring?(): void }) {
  const crm = useCrm(), confirm = useConfirm(), toast = useToast(), missing = brandsOf(setup).filter((b) => !b.noesIn);
  if (!missing.length || !setup.contacts) return null;
  const nobody = async (b: Brand) => {
    if (!(await confirm({ title: `Has nobody ever unsubscribed from ${b.name}?`, body: <>Only say so if it has never sent marketing email before, from here or from anywhere else. If it has, somebody will have unsubscribed, and importing them is what stops you writing to them again. Your name is kept with this.</>, action: "Nobody ever has" }))) return;
    try { await crm.backend.mktSaveBrand(b.id, { noneSaidNo: true }); toast.success("Noted"); reload(); } catch (e) { toast.error(wordsOf(e)); }
  };
  return (
    <Note tone="warn">
      <p>Nothing can be sent for {missing.map((b) => b.name).join(" or ")} until the people who’ve unsubscribed are in. The place you sent email from before has a list of them.</p>
      <p className="kcm-p-note-acts">
        {onBring && <button type="button" className="kck-link" onClick={onBring}>Import that list</button>}
        {setup.can === "admin" ? missing.map((b) => <button key={b.id} type="button" className="kck-link" onClick={() => void nobody(b)}>{missing.length > 1 ? `Nobody has ever unsubscribed from ${b.name}…` : "Nobody has ever unsubscribed…"}</button>) : <span>If there has never been one, an owner or an admin here can say so.</span>}
      </p>
    </Note>
  );
}

/* ------------------------------ as a file ------------------------------ */
const STATE = { ok: "", bounced: "Address doesn’t work", complained: "Reported spam", blocked: "Never to be emailed", moved: "" } as const;
/** Every column there is, named so that Kanbo knows them again: what comes out here can be imported again, and whoever unsubscribed stays so. */
export function contactsCsv(rows: ContactRow[], setup: Pick<CampaignSetup, "brands" | "fields">): string {
  const brands = setup.brands.filter((b) => !b.archivedAt || rows.some((r) => r.brands[b.id])), day = (t: string | null) => (t ? t.slice(0, 10) : "");
  return toCsv([
    ["Email", "First name", "Last name", ...setup.fields.map((f) => f.label), ...brands.map((b) => `Agreed to emails from ${b.name}`), "Stopped everything", "Can’t be emailed because", "Last emailed", "Last opened", "Last clicked", "Added"],
    ...rows.map((r) => [r.email, r.firstName, r.lastName, ...setup.fields.map((f) => { const v = r.attrs[f.key]; return v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v); }),
      ...brands.map((b) => ({ subscribed: "yes", unsubscribed: "no" })[r.brands[b.id]] ?? ""), r.stopped ? "yes" : "", STATE[r.state], day(r.lastSentAt), day(r.lastOpenAt), day(r.lastClickAt), day(r.createdAt)]),
  ], { bom: true });
}
const EXPORT = 5000;
function useDownload(setup: CampaignSetup) {
  const crm = useCrm(), toast = useToast(), turn = useRef(0), [got, setGot] = useState<number | null>(null);
  useEffect(() => () => { turn.current++; }, []);
  const run = async (what: "all" | "said_no") => {
    const mine = ++turn.current;
    setGot(0);
    try {
      const all: ContactRow[] = [];
      for (let after: number | null = null; ;) {                     // the whole of it first: half a list of people who unsubscribed is worse than none
        const page: ContactRow[] = await crm.backend.mktExportContacts(what, after);
        if (mine !== turn.current) return;
        all.push(...page); setGot(all.length);
        if (page.length < EXPORT) break;
        after = page[page.length - 1].id;
      }
      if (!all.length) { toast.toast(what === "all" ? "There’s nobody to download yet" : "Nobody has unsubscribed"); return; }
      download(fileName(what === "all" ? "Contacts" : "People who unsubscribed", "csv", new Date().toISOString().slice(0, 10)), contactsCsv(all, setup), "text/csv;charset=utf-8");
      toast.success(`${people(all.length)} downloaded`);
    } catch (e) { toast.error(`Nothing was downloaded. ${wordsOf(e)}`); } finally { if (mine === turn.current) setGot(null); }
  };
  const items = setup.can === "write" ? [] : [{ id: "all", label: "Everybody", icon: "users" as const, onSelect: () => void run("all") }, { id: "no", label: "Everybody who’s unsubscribed", icon: "x" as const, onSelect: () => void run("said_no") }];
  return { items, busy: got === null ? null : <span className="kcm-p-getting" role="status">Getting them ready: {num(got)}{setup.contacts > EXPORT ? ` of ${num(setup.contacts)}` : ""} <button type="button" className="kck-link" onClick={() => { turn.current++; setGot(null); }}>Stop</button></span> };
}

/* ------------------------------ what's kept about people ------------------------------ */
const TYPES: { id: FieldType; label: string }[] = [{ id: "text", label: "Words" }, { id: "number", label: "A number" }, { id: "date", label: "A date" }, { id: "checkbox", label: "Yes or no" }];
function Fields({ setup, reload, onClose }: { setup: CampaignSetup; reload(): void; onClose(): void }) {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), stay = useStay<HTMLDivElement>();
  const [label, setLabel] = useState(""), [type, setType] = useState<FieldType>("text"), [busy, setBusy] = useState(false), [bad, setBad] = useState<{ /** "": the new one */ key: string; words: string } | null>(null);
  const save = async (f: ContactField) => { setBusy(true); setBad(null); try { await crm.backend.mktSaveField(f); reload(); return true; } catch (e) { setBad({ key: f.key, words: wordsOf(e) }); return false; } finally { setBusy(false); } };
  const add = async () => { if (!label.trim()) { setBad({ key: "", words: "Give it a name." }); return false; } const ok = await save({ key: "", label: label.trim(), type }); if (ok) setLabel(""); return ok; };
  const drop = async (f: ContactField) => {
    if (!(await confirm({ title: `Delete “${f.label}”?`, body: "What it says about everybody goes with it, and it can’t be undone.", action: "Delete it", danger: true }))) return;
    setBad(null);
    try { await crm.backend.mktDeleteField(f.key); toast.success(`“${f.label}” is deleted`); reload(); } catch (e) { setBad({ key: f.key, words: wordsOf(e) }); }
  };
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label="Fields" title="Fields" width={480} footer={<Button variant="primary" disabled={busy} onClick={() => { if (!label.trim()) onClose(); else void add().then((ok) => { if (ok) onClose(); }); }}>Done</Button>}>
      <div {...stay} className="kcm-p-form">
        <p className="kcm-p-hint">What you keep about people besides their name and address: to choose who gets a campaign, and to put in one. A file you import can make new ones.</p>
        {setup.fields.length > 0 && <ul className="kcm-p-fields">{setup.fields.map((f) => <FieldLine key={f.key} f={f} bad={bad?.key === f.key ? bad.words : null} onSave={(l) => save({ ...f, label: l })} onDrop={() => void drop(f)} />)}</ul>}
        <form className="kcm-p-newfield" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Field label="New field" error={bad?.key === "" ? bad.words : null}>{(p) => <input {...p} className="kfield" value={label} maxLength={80} autoComplete="off" placeholder="Joined" onChange={(e) => { setLabel(e.target.value); setBad(null); }} />}</Field>
          <Choice label="What it holds" value={type} options={TYPES} onChange={(x) => setType(x)} />
          <Button type="submit" loading={busy}>Add it</Button>
        </form>
      </div>
    </Sheet>
  );
}
function FieldLine({ f, bad, onSave, onDrop }: { f: ContactField; bad: string | null; onSave(label: string): Promise<boolean>; onDrop(): void }) {
  const [t, setT] = useState(f.label);
  useEffect(() => setT(f.label), [f.label]);
  const send = () => { const n = t.trim(); if (!n) setT(f.label); else if (n !== f.label) void onSave(n).then((ok) => { if (!ok) setT(f.label); }); };
  return (
    <li><input className="kfield" data-size="sm" aria-label={`Name of ${f.label}`} value={t} maxLength={80} onChange={(e) => setT(e.target.value)} onBlur={send} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
      <span className="kck-quiet">{TYPES.find((x) => x.id === f.type)?.label}</span><IconButton icon="trash" size="sm" label={`Delete ${f.label}`} onClick={onDrop} />{bad && <p className="kcm-p-error" role="alert">{bad}</p>}</li>
  );
}

/* ------------------------------ the page ------------------------------ */
const SHOW: { id: ContactsShow; label: string }[] = [{ id: "all", label: "Everybody" }, { id: "can_get", label: "Can get emails" }, { id: "said_no", label: "Unsubscribed" }, { id: "never_said", label: "Haven’t agreed" }, { id: "cant_reach", label: "Can’t be reached" }];
export function Contacts({ setup, reload, openId }: { setup: CampaignSetup; reload(): void; openId?: number }): JSX.Element {
  const route = useCrmRoute(), importing = route.page === "campaigns" && route.id === "import";
  if (importing) return <Suspense fallback={<Skeleton rows={6} label="Loading" />}><ImportContacts setup={setup} reload={reload} /></Suspense>;
  return <Everybody setup={setup} reload={reload} openId={openId} />;
}
export const bringIn = (): void => go({ page: "campaigns", tab: "contacts", id: "import" });

function Everybody({ setup, reload, openId }: { setup: CampaignSetup; reload(): void; openId?: number }) {
  const [text, setText] = useState(""), [show, setShow] = useState<ContactsShow>("all"), [brandId, setBrandId] = useState<number | null>(null), [rules, setRules] = useState<Rules | null>(null);
  const [open, setOpen] = useState<number | null>(openId ?? null), [sheet, setSheet] = useState<"no" | "rules" | "fields" | null>(null), [no, setNo] = useState<{ emails: string[]; clear(): void } | null>(null), [menu, setMenu] = useState<"more" | "down" | null>(null);
  const page = useStay<HTMLDivElement>(), tools = useStay<HTMLSpanElement>(), moreBtn = useRef<HTMLButtonElement>(null), downBtn = useRef<HTMLButtonElement>(null), rulesBtn = useRef<HTMLButtonElement>(null), phone = useMediaQuery(PHONE), down = useDownload(setup), find = useDebounced(text.trim(), 250), brands = brandsOf(setup), lost = rules ? rulesProblem(rules, setup.fields) : null;
  useEffect(() => { if (openId) setOpen(openId); }, [openId]);
  // rules about a field somebody has deleted since: said, and nobody's shown as if they matched
  const ask = useMemo(() => (lost ? null : { ...(find ? { find } : {}), show, brandId, rules }), [find, show, brandId, rules, lost]);
  const p = usePeople(ask), { campaigns } = useSentCampaigns(aboutCampaign(rules)), crm = useCrm();
  const filtered = !!text.trim() || show !== "all" || !!rules, clear = () => { setText(""); setShow("all"); setRules(null); }, none = !setup.contacts && !filtered && p.fresh && !p.rows?.length;
  const close = () => { setOpen(null); if (openId) go({ page: "campaigns", tab: "contacts" }, { replace: true }); };
  const changed = () => { p.again(); reload(); };
  return (
    <div {...page} className="kcm-p-page">
      <ImportStrip reload={changed} />
      <NoesMissing setup={setup} reload={reload} onBring={bringIn} />
      {!none && (
        <div className="kcm-p-tools">
          <input className="kfield kcm-p-find" data-size="sm" data-variant="search" type="search" placeholder="Find a name or an address" aria-label="Find a name or an address" value={text} onChange={(e) => setText(e.target.value)} />
          <Choice label="Show" value={show} options={SHOW} onChange={(x) => setShow(x)} />
          {brands.length > 1 && <Choice label="For which brand" value={brandId === null ? "" : String(brandId)} options={[{ id: "", label: "Any brand" }, ...brands.map((b) => ({ id: String(b.id), label: b.name }))]} onChange={(v) => setBrandId(v ? Number(v) : null)} />}
          <Button ref={rulesBtn} size="sm" variant="ghost" icon="sliders" onClick={() => setSheet("rules")}>{rules ? "Change the rules" : "Rules"}</Button>
          <span {...tools} className="kcm-p-tools-end">
            {down.busy ?? (!phone && down.items.length > 0 && <Button ref={downBtn} variant="secondary" size="sm" iconRight="chevronDown" aria-haspopup="menu" aria-expanded={menu === "down"} onClick={() => setMenu("down")}>Download</Button>)}
            <Menu anchorRef={downBtn} open={menu === "down"} onClose={() => setMenu(null)} label="Download" align="end" items={down.items} />
            <Button size="sm" onClick={() => setSheet("no")}>Unsubscribe people…</Button>
            <IconButton ref={moreBtn} icon="more" size="sm" label="More" aria-haspopup="menu" aria-expanded={menu === "more"} onClick={() => setMenu("more")} />
            <Menu anchorRef={moreBtn} open={menu === "more"} onClose={() => setMenu(null)} label="More" align="end" items={[...(phone && !down.busy ? down.items.map((x) => ({ ...x, label: `Download ${x.label.toLowerCase()}` })) : []), { id: "fields", label: "Fields…", icon: "list" as const, divider: phone && down.items.length > 0, onSelect: () => setSheet("fields") }]} />
            <Button size="sm" variant="primary" icon="plus" onClick={bringIn}>Import contacts</Button>
          </span>
        </div>
      )}
      {rules && <p className={cx("kcm-p-where", lost && "kcm-p-error")} role={lost ? "alert" : undefined}>{lost ?? rulesSentence(rules, { fields: setup.fields, campaigns })} <button type="button" className="kck-link" onClick={() => { setRules(null); rulesBtn.current?.focus({ preventScroll: true }); }}>Take the rules off</button></p>}
      {none ? (
        <EmptyState title="Nobody here yet" body="Import the people who’ve agreed to hear from you, and the ones who’ve unsubscribed. They stay here, apart from the People in your CRM." action={<><Button variant="primary" icon="plus" onClick={bringIn}>Import contacts</Button><Button variant="ghost" onClick={() => setSheet("no")}>Unsubscribe people…</Button></>} />
      ) : lost ? null : (
        <PeopleList people={p} setup={setup} brandId={brandId} label="Contacts" onOpen={setOpen}
          empty={<EmptyState size="sm" title={filtered ? "Nobody matches that" : "Nobody here yet"} action={filtered ? <Button onClick={clear}>Show everybody</Button> : undefined} />}
          acts={(ids, rows, untick) => <><AddToList setup={setup} ids={ids} label="Add to a list…" onDone={() => { untick(); reload(); }} /><Button size="sm" onClick={() => setNo({ emails: rows.map((r) => r.email), clear: untick })}>Unsubscribe them…</Button></>} />
      )}
      {open !== null && <ContactPanel id={open} setup={setup} reload={reload} onClose={close} onChanged={(id, row) => { p.put(id, row); if (!row) reload(); }} />}
      {sheet === "no" && <SayNo setup={setup} brandId={brandId} onClose={() => setSheet(null)} onDone={changed} />}
      {no && <SayNo setup={setup} brandId={brandId} who={{ emails: no.emails, name: people(no.emails.length) }} onClose={() => setNo(null)} onDone={() => { no.clear(); changed(); }} />}
      {sheet === "fields" && <Fields setup={setup} reload={reload} onClose={() => setSheet(null)} />}
      <RulesSheet open={sheet === "rules"} title="People who match" start={rules ?? NO_RULES} fields={setup.fields} keep go="Show them" onClose={() => setSheet(null)}
        onDone={async (r, name) => { if (name) { await crm.backend.mktSaveAudience({ name, kind: "rules", rules: r }); reload(); } setRules(r); setSheet(null); }} />
    </div>
  );
}
