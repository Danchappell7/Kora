/* ============================================================
   KANBO CRM — Campaigns, importing contacts. A file at a time: what it
   is, what its columns are, how they agreed, what will happen; then it
   runs by itself (importJob). Nothing is chosen for anybody that says
   somebody agreed, and whatever says they unsubscribed is kept.
   Leaving the page loses nothing: the files and the answers wait here.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FocusEvent, type ReactNode } from "react";
import { asBefore, besides, change as changeColumn, forBrand, nameFields, partsOf, proves, sameColumns, toAsk, type Answers, type Ask, type Column, type For, type Look, type Part, type Sorted, type Verdict } from "../../../../supabase/functions/_shared/campaigns/columns";
import type { Basis, Brand, CampaignSetup, ContactSource, SourceMeans } from "../../../../supabase/functions/_shared/campaigns/types";
import { num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { formatDay } from "../../../../supabase/functions/_shared/crm/time";
import { useToast } from "../../../components/Toast";
import { Button, EmptyState, Icon, Meter } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { RelTime, useConfirm } from "../../kit";
import { download, fileName, toCsv } from "../../lib/csv";
import { CrmLink, go } from "../../router";
import { Check, Choices, Field, Note } from "../settings/bits";
import { halfIn, stopsAll } from "./campaignModel";
import { DayField, brandsOf } from "./ContactPanel";
import { ColumnsStep, colId, counted } from "./ImportContacts.columns";
import { MOST_ROWS, headersOf, lookThrough, openSheet, sortThrough, typedIn, type Sheet } from "./ImportContacts.read";
import { TYPED, doneOf, imports, isLive, sayJob, totalOf, useImports, type ImportJob, type JobPart } from "./importJob";
import { byKeyboard, useAfterPress, useStay, wordsOf } from "./Rules";
import "./people.css";

type Step = "what" | "columns" | "agreed" | "check";
type How = Basis | "unsure";
interface Waiting { file: File; /** null: the first with anything on it */ sheet: number | null; label: string }
interface Agreement { file: string; how: How | ""; dated: string; /** they don't know the day */ noDay: boolean; told: string; /** not bought or rented */ own: boolean }
interface Draft extends Agreement {
  id: number; sheet: Sheet; look: Look; columns: Column[]; step: Step; means: SourceMeans | ""; brandId: number | null;
  /** its own name or columns say they said no, and somebody has said that they agreed all the same */ sure?: boolean; /** columns that are files of their own by now */ apart?: number[]; /** the brand its columns were read and answered for */ readFor?: number | null;
  /** "": none; "new"; or its id */ list: string; listName: string; against?: "no" | "out"; roles?: "in" | "out"; lists?: "no" | "out"; undated?: "yes" | "neither";
}
interface Desk { queue: Waiting[]; draft: Draft | null; trouble: { label: string; why: string } | null; /** which of the files chosen this is */ n: number; said: { columns: Column[]; brandId: number | null }[]; last: Agreement | null }
const CLEAR: Desk = { queue: [], draft: null, trouble: null, n: 0, said: [], last: null };
/** What was on the desk when somebody went to look at something else: one a workspace and person. */
const desks = new Map<string, Desk>();
export const clearDesks = (): void => desks.clear();
/** Files that were chosen and haven't been gone through are only in this tab, so reloading or closing it asks first. (Over to Kanbo and back keeps them. That's asked by an event of its own, which isn't the browser's.) */
const leaving = (e: BeforeUnloadEvent): void => { if (e.isTrusted) { e.preventDefault(); e.returnValue = ""; } };
let made = 0;

const STEPS: Record<Step, string> = { what: "What it is", columns: "Columns", agreed: "How they agreed", check: "Check" };
/** One company with several brands: a no to one is a no to all. (With one brand, it's better named.) */
const everyBrand = (setup: CampaignSetup) => setup.oneCompany && brandsOf(setup).length > 1;
/** A file of clicks with no day in it still has to say when. */
const needsDay = (d: Draft) => d.means === "seen" && !d.columns.some((c) => c.means === "seen_at");
/** Its name or its columns say it's full of people who said no, and it's coming in as people who agreed. */
const against = (d: Draft) => d.means === "people" && (d.look.guess?.means === "said_no" || d.look.guess?.means === "never");
const stepsOf = (d: Draft): Step[] => (d.means === "people" || needsDay(d) ? ["what", "columns", "agreed", "check"] : ["what", "columns", "check"]);

export function ImportContacts({ setup, reload }: { setup: CampaignSetup; reload(): void }): JSX.Element {
  const crm = useCrm(), slot = `${crm.workspaceId}:${crm.me.id}`, jobs = useImports(), brands = brandsOf(setup);
  const [desk, setDesk] = useState<Desk>(() => desks.get(slot) ?? CLEAR), [share, setShare] = useState(0), top = useRef<HTMLHeadingElement>(null);
  useEffect(() => { desks.set(slot, desk); window[[...desks.values()].some((x) => x.draft || x.queue.length) ? "addEventListener" : "removeEventListener"]("beforeunload", leaving); }, [slot, desk]);
  const { draft: d, queue, trouble } = desk, next = !d && !trouble ? queue[0] : undefined, fields = useRef(setup.fields);
  fields.current = setup.fields;

  // the next file, as soon as the desk is clear
  useEffect(() => {
    if (!next) return;
    const stop = new AbortController(), o = { signal: stop.signal };
    setShare(0);
    (async () => {
      const sheet = await openSheet(next.file, next.sheet, { ...o, onProgress: (n) => setShare(n * 0.8) }), look = await lookThrough(sheet, fields.current, { ...o, onProgress: (n) => setShare(0.8 + n * 0.2) });
      if (stop.signal.aborted) return;
      setDesk((x) => ({ ...x, n: x.n + 1, draft: fresh(sheet, look, x, brands), queue: [...(next.sheet === null ? sheet.sheets.slice(sheet.sheet + 1).map((s, i) => ({ file: next.file, sheet: sheet.sheet + 1 + i, label: `${next.file.name}, ${s}` })) : []), ...x.queue.slice(1)] }));
    })().catch((e: unknown) => {
      if (stop.signal.aborted || (e as Error)?.name === "AbortError") return;
      const why = e instanceof Error && e.message ? e.message : "That file couldn’t be read.";
      // a workbook's empty sheets are nobody's business
      setDesk((x) => (next.sheet !== null && /^There’s nothing in it/.test(why) ? { ...x, queue: x.queue.slice(1) } : { ...x, n: x.n + 1, trouble: { label: next.label, why }, queue: x.queue.slice(1) }));
    });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next]);

  const over = jobs.filter((j) => !isLive(j)).length, was = useRef(over);
  useEffect(() => { if (over > was.current) reload(); was.current = over; }, [over, reload]);
  // a new step is a new page to whoever's listening to it
  const at = d ? `${d.id}:${d.step}` : next ? `reading ${next.label}` : "", stood = useRef(at);
  useEffect(() => { if (stood.current !== at) requestAnimationFrame(() => top.current?.focus()); stood.current = at; }, [at]);

  const take = (files: Iterable<File> | null) => { const all = files ? [...files] : []; if (all.length) setDesk((x) => ({ ...x, n: x.queue.length || x.draft ? x.n : 0, trouble: null, queue: [...x.queue, ...all.map((file) => ({ file, sheet: null, label: file.name }))] })); };
  const put = useCallback((patch: Partial<Draft>) => setDesk((x) => (x.draft ? { ...x, draft: { ...x.draft, ...patch } } : x)), []);
  const done = useCallback((keep?: Pick<Desk, "said" | "last">) => setDesk((x) => ({ ...x, ...keep, draft: null })), []);

  if (!brands.length) return (
    <EmptyState title="Say who they’d hear from first" body="People agree to hear from somebody by name. Make a brand, then import the people who’ve agreed to hear from it, and the ones who’ve unsubscribed." action={setup.can === "admin" ? <Button variant="primary" onClick={() => go({ page: "campaigns", tab: "settings" })}>Open Settings</Button> : <p className="kcm-p-hint">An owner or an admin can make one under Settings.</p>} />
  );
  const live = jobs.filter(isLive), busy = !!d || !!next;
  return (
    <div className="kcm-p-page kcm-p-in">
      <div className="kcm-p-bar kcm-p-one"><CrmLink to={{ page: "campaigns", tab: "contacts" }} className="kcm-p-back"><Icon name="arrowLeft" size={14} sw={1.75} />Contacts</CrmLink></div>
      {busy ? live.map((j) => <p key={j.id} className="kcm-p-where" role={j.state === "stuck" ? "alert" : undefined}>{sayJob(j)}</p>) : null}
      {d ? <Steps key={d.id} d={d} put={put} done={done} desk={desk} setup={setup} brands={brands} top={top} reload={reload} onNext={(file) => setDesk((x) => ({ ...x, queue: [{ file, sheet: null, label: file.name }, ...x.queue] }))} />
        : next ? (
          <section className="kcm-p-reading" aria-busy="true">
            <h2 className="kcm-p-h2" ref={top} tabIndex={-1} role="status">Reading {next.label}</h2>
            <Meter value={share * 100} tone="accent" height={6} label={`Reading ${next.label}`} />
            <Button size="sm" variant="ghost" onClick={() => setDesk((x) => ({ ...x, queue: x.queue.slice(1) }))}>{queue.length > 1 ? "Leave this file out" : "Stop"}</Button>
          </section>
        ) : (
          <>
            <h2 className="kcm-p-h2" ref={top} tabIndex={-1}>Import contacts</h2>
            {trouble && (
              <Note tone="error"><p><strong>{trouble.label}</strong> can’t be imported. {trouble.why}</p>
                {queue.length > 0 && <p><button type="button" className="kck-link" onClick={() => setDesk((x) => ({ ...x, trouble: null }))}>Go on to {queue[0].label}</button></p>}</Note>
            )}
            {jobs.length > 0 && <ul className="kcm-p-jobs">{[...jobs].reverse().map((j) => <Job key={j.id} j={j} setup={setup} reload={reload} onClosed={() => top.current?.focus({ preventScroll: true })} />)}</ul>}
            <Drop onFiles={take} first={!jobs.length} />
            <Needs setup={setup} brands={brands} />
            <Before setup={setup} reload={reload} jobs={jobs} />
          </>
        )}
    </div>
  );
}

function fresh(sheet: Sheet, look: Look, desk: Desk, brands: Brand[]): Draft {
  const had = desk.said.find((x) => sameColumns(look.columns, x.columns)), g = look.guess?.means;
  // what it is, is only ever filled in when that's a no, or nothing at all
  return { id: ++made, sheet, look, columns: had ? asBefore(look.columns, had.columns) : look.columns, readFor: had?.brandId, step: "what", means: g === "said_no" || g === "never" || g === "seen" ? g : "", brandId: brands.length === 1 ? brands[0].id : null, file: sheet.name, how: "", dated: "", noDay: false, told: "", own: false, list: "", listName: "" };
}

/* ------------------------------ choosing the files ------------------------------ */
function Drop({ onFiles, first }: { onFiles(f: Iterable<File> | null): void; first: boolean }) {
  const [over, setOver] = useState(false), pick = useRef<HTMLInputElement>(null), box = useRef<HTMLTextAreaElement>(null), way = useRef<HTMLButtonElement>(null);
  const [text, setText] = useState<string | null>(null), [bad, setBad] = useState(false);
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); onFiles(e.dataTransfer.files); };
  const typed = () => { if (!text?.includes("@")) { setBad(true); box.current?.focus(); return; } const now = new Date(); onFiles([typedIn(text, formatDay(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`))]); };
  const shut = () => { setText(null); setBad(false); window.setTimeout(() => way.current?.focus(), 0); };
  useEffect(() => { if (text === "") box.current?.focus(); }, [text === ""]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (text !== null) return (
    <form className="kcm-p-form kcm-p-typed" onSubmit={(e) => { e.preventDefault(); typed(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); typed(); } else if (e.key === "Escape" && !text.trim()) shut(); }}>
      <Field label="Names and addresses" hint="One person to a line, such as: Ada Lovelace, ada@acme.example. Lines copied from a spreadsheet work too: copy the line that names the columns with them." error={bad ? "Put at least one address in." : null}>{(p) => <textarea {...p} ref={box} className="kfield" rows={6} spellCheck={false} autoCapitalize="off" value={text} onChange={(e) => { setText(e.target.value); setBad(false); }} />}</Field>
      <div className="kcm-p-acts"><Button type="submit" variant="primary">Go on</Button><Button variant="ghost" onClick={shut}>Cancel</Button></div>
    </form>
  );
  return (
    <div className="kcm-p-drop" data-over={over || undefined} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
      <p><strong>Drop CSV or Excel files here</strong></p>
      <p className="kcm-p-hint">From the place you send email from now, or a list of your own. Several at once if you like, up to {num(MOST_ROWS)} lines each. Choose them as they came: opening one in Excel first can spoil it.</p>
      <Button variant={first ? "primary" : "secondary"} onClick={() => pick.current?.click()}>Choose files</Button>
      <button ref={way} type="button" className="kck-link" onClick={() => setText("")}>Only a few? Type or paste them</button>
      <input ref={pick} type="file" multiple hidden accept=".csv,.tsv,.txt,.xlsx,.xlsm,text/csv" aria-label="Files" onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
    </div>
  );
}

/* ------------------------------ what's in, and what's still missing ------------------------------ */
const inNow = (setup: CampaignSetup, is: (s: ContactSource) => boolean) => setup.sources.filter((s) => !s.offAt && (s.rowsTotal === null ? s.rowsDone > 0 || s.kind === "door" : s.rowsDone > 0 && s.rowsDone >= s.rowsTotal) && is(s));
function Needs({ setup, brands }: { setup: CampaignSetup; brands: Brand[] }) {
  const never = inNow(setup, (s) => s.means === "never").length > 0, seen = inNow(setup, (s) => s.means === "seen").length > 0, tick = <Icon name="check" size={14} sw={2} />;
  const line = (key: string, ok: boolean, what: string, say: ReactNode, must = false) => <li key={key} data-ok={ok || undefined} data-must={must && !ok ? "" : undefined}><span className="kcm-p-need-mark" aria-hidden="true">{ok ? tick : null}</span><span><strong>{what}</strong><span className="kck-sr">{ok ? ": in." : ": not in yet."}</span> <span className="kcm-p-need-say">{say}</span></span></li>;
  return (
    <section className="kcm-p-needs" aria-labelledby="kcm-p-needs">
      <h3 id="kcm-p-needs">What to import from the place you send from now</h3>
      {brands.map((b) => {
        const lists = inNow(setup, (s) => s.means === "said_no" && (setup.oneCompany || s.brandId === b.id)), some = inNow(setup, (s) => s.means === "people" && s.brandId === b.id).length > 0;
        return (
          <div key={b.id}>
            {brands.length > 1 && <h4>{b.name}</h4>}
            <ul>
              {line("p", some, "Everybody who gets its emails", some ? "They’re in. Import them again whenever the list has grown." : "With every column there is: Kanbo works out what they are.")}
              {line("n", b.noesIn, "Everybody who’s unsubscribed", b.noneSaidNoAt ? "Somebody here has said nobody ever has." : b.noesIn ? `${people(Math.max(lists.reduce((n, s) => n + (s.counts.saidNo ?? 0), 0), ...lists.map((s) => s.rowsDone)))} so far. While you still send from there too, import the latest before each campaign.` : `Not yet. Nothing can be sent for ${b.name} until they’re in.${lists.some((s) => s.brandId !== b.id) ? " If your brands shared one list, import the same file for this one too." : ""}`, true)}
            </ul>
          </div>
        );
      })}
      <div>
        {brands.length > 1 && <h4>For every brand</h4>}
        <ul>
          {line("x", never, "Addresses that bounced, and people who reported spam", never ? "They’re in." : "Not yet. Writing to them again is what gets everybody else’s email put in the spam folder.")}
          {line("c", seen, "Who’s clicked in the last few months", seen ? "They’re in." : "Not yet, and you can do without. It lets you start with the people most likely to read.")}
        </ul>
      </div>
    </section>
  );
}

/* ------------------------------ one file, step by step ------------------------------ */
/** In the middle: at the edge it would be under the bar that says "Go on". */
const goTo = (el: HTMLElement | null | undefined): void => { el?.scrollIntoView?.({ block: "center" }); el?.focus({ preventScroll: true }); };
function Steps({ d, put, done, desk, setup, brands, top, reload, onNext }: { d: Draft; put(p: Partial<Draft>): void; done(keep?: Pick<Desk, "said" | "last">): void; desk: Desk; setup: CampaignSetup; brands: Brand[]; top: React.RefObject<HTMLHeadingElement>; reload(): void; /** a file to go through after this one */ onNext(f: File): void }) {
  const crm = useCrm(), confirm = useConfirm(), steps = stepsOf(d), at = steps.indexOf(d.step), brand = brands.find((b) => b.id === d.brandId), many = desk.n + desk.queue.length;
  const [bad, setBad] = useState<string | null>(null), [asks, setAsks] = useState<Ask[] | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [wide, setWide] = useState(false);
  const lines = d.sheet.rows.length - d.sheet.head - 1, empty = !d.columns.some((c) => c.means === "email");
  const forWhom: For | undefined = d.means === "people" && brand ? { brand: brand.name, others: setup.brands.filter((b) => b.id !== brand.id).map((b) => b.name) } : undefined, still = d.step === "columns" && asks ? toAsk(d.columns, forWhom) : [];
  const to = (step: Step) => { setBad(null); setAsks(null); setError(null); put({ step }); };
  // clear of the bar at the bottom (people.css says by how much): of a box to type in, a browser only sees to it that the cursor is on the screen
  const after = useAfterPress(), inView = ({ target: el }: FocusEvent<HTMLElement>) => { if (byKeyboard(el) && !el.closest(".kcm-p-stepfoot")) after(() => { if (document.activeElement === el) el.scrollIntoView?.({ block: "nearest" }); }); };
  const change = (p: Partial<Draft>) => { setBad(null); put(p); };
  const out = async () => { if (at > 0 && !(await confirm({ title: `Leave ${d.sheet.name} out?`, body: "Nobody in it is imported, and what you’ve said about it is forgotten.", action: "Leave it out", cancel: "Keep going" }))) return; done(); };

  /** "Subscribed" and "Unsubscribed", with people under each: the second list goes the way of any other file, and its name says what it is. */
  const apart = (c: Column) => {
    const theirs = d.sheet.rows.slice(d.sheet.head + 1).map((r) => [(r[c.at] ?? "").trim()]).filter(([x]) => x);
    onNext(new File([toCsv([["Email"], ...theirs])], `${d.sheet.name.replace(/\.[a-z]{3,4}\b/i, "")}, ${c.header}`, { type: "text/csv" }));
    put({ columns: changeColumn(d.columns, c.at, "out"), apart: [...(d.apart ?? []), c.at] });
  };

  /** Says what's missing, and goes there. */
  const miss = (what: string) => {
    setBad(what);
    requestAnimationFrame(() => { const p = document.querySelector(".kcm-p-steps [role=alert]"); goTo((p?.closest(".kcx-field") ?? p?.previousElementSibling)?.querySelector<HTMLElement>("input, select, textarea, button")); });
  };
  const on = async () => {
    if (d.step === "what") {
      if (!d.means) return miss("means");
      if ((d.means === "people" || d.means === "said_no") && !brand) return miss("brand");
      if (against(d) && !d.sure) {
        if (!(await confirm({ title: "Did these people really agree?", body: `${d.look.guess!.why} If that’s right, and you import them as people who agreed, they’ll get email they’ve asked not to have.`, danger: true, action: "They agreed", cancel: "Go back" }))) return;
        put({ sure: true });
      }
      // another brand: our own download has a yes and a no for each, and whose any other file's are is asked again. The rest of what they've said stays
      if (brand && d.readFor !== brand.id) put({ readFor: brand.id, columns: (d.look.from === "Kanbo" ? forBrand(d.look.columns, brand.name, setup.oneCompany, d.columns) : d.columns).map((c) => (c.counts ? { ...c, counts: undefined } : c)) });
      return to("columns");
    }
    if (d.step === "columns") {
      const left = toAsk(d.columns, forWhom);
      if (left.length) { setAsks(left); requestAnimationFrame(() => goTo(document.getElementById(colId(Math.max(0, left[0].at)))?.querySelector<HTMLElement>("[data-ask] .kck-select, input[type=radio], .kck-select"))); return; }
      return to(steps[at + 1]);
    }
    const w = wants(d, setup);
    if (w) return miss(w);
    to("check");
  };
  const started = useRef(false);
  const start = async (sorted: Sorted, a: Omit<Answers, "file">) => {
    if (started.current) return;
    started.current = true; setBusy(true); setError(null);
    let columns = d.columns, new_ = false;
    try {
      const keys = new Map<number, string>();
      for (const c of d.columns) if (c.means === "field" && c.field && !c.field.key) {
        const f = { ...c.field, label: c.field.label.trim() }, key = await crm.backend.mktSaveField(f);
        keys.set(c.at, key); new_ = true; columns = columns.map((x) => (x.at === c.at ? { ...x, field: { ...f, key } } : x));
      }
      const audienceId = d.means !== "people" || !d.list ? null : d.list === "new" ? await crm.backend.mktSaveAudience({ name: d.listName.trim(), kind: "list", rules: null }) : Number(d.list);
      if (d.list === "new" && audienceId) { new_ = true; put({ list: String(audienceId) }); }      // (made once, even if what comes next fails)
      nameFields(sorted, d.columns, keys);
      await imports.start(crm, d.sheet.name, partsOf(sorted, { ...a, file: d.sheet.name, audienceId }), leftOut(sorted, a, d.sheet.name.startsWith(TYPED)));
      done({ said: [{ columns, brandId: d.brandId }, ...desk.said.filter((x) => !sameColumns(x.columns, columns))].slice(0, 10), last: d.means === "people" && d.how ? { file: d.sheet.name, how: d.how, dated: d.dated, noDay: d.noDay, told: d.told, own: d.own } : desk.last });
    } catch (e) { if (columns !== d.columns) put({ columns }); setError(wordsOf(e)); } finally { started.current = false; setBusy(false); if (new_) reload(); }
  };

  return (
    <section className="kcm-p-steps" aria-labelledby="kcm-p-step" onFocus={inView}>
      <div className="kcm-p-file">
        <Icon name="paperclip" size={16} sw={1.75} />
        <span><strong>{d.sheet.name}</strong><span>{num(lines)} {lines === 1 ? "line" : "lines"}, {num(d.columns.length)} {d.columns.length === 1 ? "column" : "columns"}{d.look.from ? `, from ${d.look.from}` : ""}{many > 1 ? `. File ${num(desk.n)} of ${num(many)}` : ""}</span></span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void out()}>Leave it out</Button>
      </div>
      <ol className="kcm-p-stepper" aria-label="Steps">
        {steps.map((s, i) => <li key={s} data-state={i === at ? "now" : i < at ? "done" : "next"}><button type="button" disabled={i >= at || busy} aria-current={i === at ? "step" : undefined} onClick={() => to(s)}><i aria-hidden="true">{i + 1}</i><span>{s === "agreed" && d.means === "seen" ? "When" : STEPS[s]}</span></button></li>)}
      </ol>
      {d.step === "what" && (
        <>
          <h2 id="kcm-p-step" className="kcm-p-h2" ref={top} tabIndex={-1}>What’s in it?</h2>
          {empty && <Note tone="warn">Kanbo can’t find anybody’s address in it. If there’s nobody in it, leave it out.</Note>}
          {d.sheet.unseen.length > 0 && <Note tone="warn">Excel hides {d.sheet.unseen.length === 1 ? "a sheet" : `${num(d.sheet.unseen.length)} sheets`} in this workbook, {d.sheet.unseen.slice(0, 3).map((n) => `“${n}”`).join(", ")}{d.sheet.unseen.length > 3 ? " and more" : ""}, so Kanbo hasn’t read {d.sheet.unseen.length === 1 ? "it" : "them"}. If there’s anybody on {d.sheet.unseen.length === 1 ? "it" : "one"}, unhide it in Excel, save, and choose the file again.</Note>}
          {d.sheet.hidden > 0 && <Note tone="warn">Excel hides {num(d.sheet.hidden)} of its lines, because of a filter perhaps. They’re in the file all the same, so they’d come in too. If they shouldn’t, copy what you can see into a new file, and choose that.</Note>}
          <What d={d} change={change} brands={brands} setup={setup} bad={bad} />
        </>
      )}
      {d.step === "columns" && (
        <>
          <h2 id="kcm-p-step" className="kcm-p-h2" ref={top} tabIndex={-1}>Is this what its columns are?</h2>
          <p className="kcm-p-where">Kanbo went by their names and what’s in them. Look hardest at the ones that say who agreed and who’s unsubscribed.</p>
          <Heads d={d} setup={setup} put={put} />
          <ColumnsStep key={d.sheet.head} wide={wide} columns={d.columns} fields={setup.fields} means={d.means || "people"} to={forWhom} asks={asks && asks.filter((a) => still.some((x) => x.at === a.at && x.what === a.what))} onChange={(columns) => put({ columns })} apart={d.apart ?? []} onApart={apart} />
        </>
      )}
      {d.step === "agreed" && (
        <>
          <h2 id="kcm-p-step" className="kcm-p-h2" ref={top} tabIndex={-1}>{d.means === "seen" ? "When did they click?" : `How did they agree to hear from ${brand?.name ?? "you"}?`}</h2>
          {d.means === "seen"
            ? <Field label="They’ve all clicked since" hint="The file doesn’t say when, so this day is kept for all of them." error={bad === "dated" ? "Say since when." : bad === "later" ? "That day hasn’t come yet." : null}>{(p) => <DayField id={p.id} label="They’ve all clicked since" none="Choose a day" value={d.dated} onChange={(x) => change({ dated: x })} />}</Field>
            : <Agreed d={d} change={change} brand={brand!} setup={setup} bad={bad} last={desk.last} />}
        </>
      )}
      {d.step === "check" && <h2 id="kcm-p-step" className="kcm-p-h2" ref={top} tabIndex={-1}>What will happen</h2>}
      {d.step === "check"
        ? <CheckStep d={d} put={put} setup={setup} brands={brands} busy={busy} error={error} onBack={() => to(steps[at - 1])} onColumns={() => { setWide(true); to("columns"); }} onStart={start} />
        : (
          <div className="kcm-p-stepfoot">
            {at > 0 ? <Button variant="ghost" onClick={() => to(steps[at - 1])}>Back</Button> : <span />}
            <span className="kcm-p-foot-acts">
              {asks && still.length > 0 && <span className="kcm-p-error" role="alert">{still.length === 1 ? "There’s one thing to say first." : `There are ${num(still.length)} things to say first.`}</span>}
              <Button variant="primary" onClick={() => void on()}>Go on</Button>
            </span>
          </div>
        )}
    </section>
  );
}

const WHAT: { value: SourceMeans; title: string; body(b: string, all: boolean): string }[] = [
  { value: "people", title: "People who’ve agreed to hear from you", body: () => "Or everybody you have. You’ll say how they agreed in a moment, and anybody the file says has unsubscribed is kept as unsubscribed." },
  { value: "said_no", title: "People who’ve unsubscribed", body: (b, all) => `They unsubscribed, or asked you to stop. None of them gets a campaign from ${all ? "any brand here" : b} again, unless they change that themselves. Nobody here can.` },
  { value: "never", title: "Addresses never to write to", body: () => "They bounced, reported spam, or mustn’t be used for some other reason. It holds for every brand, for good." },
  { value: "seen", title: "When people last clicked", body: () => "It adds that day to people who are here already, so that you can start with the ones most likely to read. It adds nobody." },
];
function What({ d, change, brands, setup, bad }: { d: Draft; change(p: Partial<Draft>): void; brands: Brand[]; setup: CampaignSetup; bad: string | null }) {
  const g = d.look.guess, brand = brands.find((b) => b.id === d.brandId), wrong = against(d);
  return (
    <>
      {g && !wrong && <Note tone={g.means ? "info" : "warn"}>{g.why}{g.means && g.means === d.means ? " Change it if that’s not what it is." : ""}</Note>}
      <Choices label="Everybody in it is" value={d.means} onChange={(means) => change({ means, sure: false })} options={WHAT.map((w) => ({ value: w.value, title: w.title, body: w.body(brand?.name ?? "the brand", everyBrand(setup)) }))} />
      {bad === "means" && <p className="kcm-p-error" role="alert">Say what’s in it.</p>}
      {wrong && <Note tone="error">{g!.why} If you import them as people who agreed, they’ll get email they’ve asked not to have.</Note>}
      {brands.length > 1 && (d.means === "people" || d.means === "said_no") && (
        <>
          <Choices label={d.means === "people" ? "Who did they agree to hear from?" : "Who did they unsubscribe from?"} value={d.brandId === null ? "" : String(d.brandId)} onChange={(id) => change({ brandId: Number(id) })} options={brands.map((b) => ({ value: String(b.id), title: b.name }))} />
          {bad === "brand" && <p className="kcm-p-error" role="alert">Choose the brand.</p>}
          {d.means === "said_no" && setup.oneCompany && <p className="kcm-p-hint">Your brands are one company here, so whoever unsubscribes from one unsubscribes from them all.</p>}
        </>
      )}
    </>
  );
}

/** Which line names the columns: the wrong one, and a column that says who unsubscribed has no name to be known by. */
function Heads({ d, setup, put }: { d: Draft; setup: CampaignSetup; put(p: Partial<Draft>): void }) {
  const [open, setOpen] = useState(false), turn = useRef(0), { rows, nums, head } = d.sheet, put2 = async (n: number) => {
    const mine = ++turn.current, sheet = { ...d.sheet, head: n }, look = await lookThrough(sheet, setup.fields), brand = setup.brands.find((b) => b.id === d.brandId);
    if (mine === turn.current) put({ sheet, look, readFor: d.brandId, columns: look.from === "Kanbo" && brand ? forBrand(look.columns, brand.name, setup.oneCompany) : look.columns });
  };
  const said = head < 0 ? "No line in the file names its columns." : `Line ${num(nums[head])} names its columns.`;
  if (!open) return <p className="kcm-p-hint">{said} <button type="button" className="kck-link kcm-p-inline" onClick={() => setOpen(true)}>That’s wrong</button></p>;
  return (
    <Field label="The line that names the columns">{(p) => (
      <select {...p} autoFocus className="kfield kcm-p-narrow" value={head} onChange={(e) => void put2(Number(e.target.value))}>
        <option value={-1}>None: the people start straight away</option>
        {rows.slice(0, 10).map((r, i) => <option key={i} value={i}>{num(nums[i])}: {r.filter((c) => c.trim()).join(", ").slice(0, 80) || "nothing"}</option>)}
      </select>
    )}</Field>
  );
}

/* ------------------------------ how they agreed ------------------------------ */
const HOW: { value: How; title: string; body(b: string): string }[] = [
  { value: "consent", title: "They asked for it", body: (b) => `They ticked a box, filled in a form or said yes to marketing emails from ${b}, by its name. The box wasn’t ticked for them, and they could buy or join without it.` },
  { value: "soft_opt_in", title: "They’re customers", body: (b) => `${b} took their address itself, while selling them something or talking about it. It only writes about things like that, and they could say no then and in every email since. Another company’s customers don’t count, even a sister company’s.` },
  { value: "company", title: "They’re companies", body: () => "Limited companies, limited liability partnerships and public bodies, at a work address. Somebody who works for themselves is a person, so they don’t belong here." },
  { value: "unsure", title: "I’m not sure", body: () => "They’re imported, and none of them gets an email. When you know, import the file again and say so." },
];
const TOLD: Record<Basis, [string, string]> = {
  consent: ["What were they told?", "The words beside the box, or on the form, and where that was. If you don’t have the exact words, say what you know. It’s kept as proof that they agreed."],
  soft_opt_in: ["How was the address taken, and how could they say no?", "Such as: at the till, for the receipt, with a box to tick for no emails. It’s kept as proof."],
  company: ["Where do the addresses come from?", "It’s kept as proof."],
};
/** Every yes in the file brings a day of its own. */
const allDated = (d: Draft) => { const lines = d.sheet.rows.length - d.sheet.head - 1; return d.columns.some((c) => c.means === "agreed_at" && c.filled >= lines); };
/** (a day further on than anybody's: their clock and ours needn't agree) */
const yetToCome = (day: string) => day > new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10);
/** What's missing on this step; null: nothing. */
function wants(d: Draft, setup: CampaignSetup): string | null {
  if (d.dated && yetToCome(d.dated)) return "later";
  if (d.means === "seen") return d.dated ? null : "dated";
  if (!d.how) return "how";
  if (d.list === "new" ? !d.listName.trim() : d.list && !setup.audiences.some((a) => String(a.id) === d.list)) return "list";
  if (d.how === "unsure") return null;
  return !d.dated && !d.noDay && !allDated(d) ? "dated" : d.told.trim().length < 3 ? "told" : !d.own ? "own" : null;
}
function Agreed({ d, change, brand, setup, bad, last }: { d: Draft; change(p: Partial<Draft>): void; brand: Brand; setup: CampaignSetup; bad: string | null; last: Agreement | null }) {
  const lists = setup.audiences.filter((a) => a.kind === "list"), says = d.columns.find((c) => c.means === "agreed_at" && c.filled > 0), basis = d.how && d.how !== "unsure" ? d.how : null, told = basis && TOLD[basis];
  const same = last && !d.how ? last : null;
  return (
    <>
      {d.look.guess?.neither && <Note tone="warn">{d.look.guess.why}</Note>}
      {same && <p className="kcm-p-hint"><button type="button" className="kck-link kcm-p-inline" onClick={() => { change({ how: same.how, dated: same.dated, noDay: same.noDay, told: same.told, own: same.own }); requestAnimationFrame(() => document.querySelector<HTMLElement>(".kcm-p-steps input[type=radio]:checked")?.focus({ preventScroll: true })); }}>The same as {same.file}</button></p>}
      <Choices label="Everybody in it who hasn’t unsubscribed" value={d.how} onChange={(how) => change({ how })} options={HOW.map((h) => ({ value: h.value, title: h.title, body: h.body(brand.name) }))} />
      {bad === "how" && <p className="kcm-p-error" role="alert">Say how they agreed. If you’re not sure, say that.</p>}
      {basis && told && (
        <div className="kcm-p-form kcm-p-proof">
          {allDated(d) ? <p className="kcm-p-hint">The file says when each of them agreed, under “{says!.header}”.</p> : (
            <div className="kcm-p-day">
              <Field label={says ? "When did the others agree?" : "When did they agree?"} hint={says ? `The file says when for ${num(says.filled)} of them, under “${says.header}”. This is for the rest.` : "If it was over months or years, the last day it could have been."} error={bad === "dated" ? "Give a day, or say you don’t know it." : bad === "later" ? "That day hasn’t come yet." : null}>{(p) => <DayField id={p.id} label="When they agreed" none="Choose a day" value={d.dated} onChange={(x) => change({ dated: x, noDay: false })} />}</Field>
              <Check checked={d.noDay} onChange={(on) => change({ noDay: on, ...(on ? { dated: "" } : {}) })}>I don’t know when</Check>
            </div>
          )}
          <Field label={told[0]} hint={told[1]} error={bad === "told" ? "Say what you know, even if it’s only a few words." : null}>{(p) => <textarea {...p} className="kfield" rows={3} maxLength={2000} value={d.told} onChange={(e) => change({ told: e.target.value })} />}</Field>
          <div>
            <Check checked={d.own} onChange={(own) => change({ own })}>None of these addresses was bought, rented or passed on by another company.</Check>
            {bad === "own" && <p className="kcm-p-error" role="alert">Tick this, or leave the file out: people on a bought list haven’t agreed to hear from {brand.name}.</p>}
          </div>
        </div>
      )}
      {d.how && (
        <Field label="Put them on a list" optional error={bad === "list" ? (d.list === "new" ? "Give the list a name." : "That list isn’t here any more. Choose another.") : null}>{(p) => (
          <span className="kcm-p-listpick">
            <select {...p} className="kfield kcm-p-narrow" value={d.list} onChange={(e) => change({ list: e.target.value, ...(e.target.value === "new" && !d.listName ? { listName: d.sheet.name.replace(/\.[a-z]{3,4}\b/i, "").slice(0, 100) } : {}) })}>
              <option value="">No list</option>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              <option value="new">A new list…</option>
            </select>
            {d.list === "new" && <input className="kfield" aria-label="Name of the new list" value={d.listName} maxLength={200} autoComplete="off" onChange={(e) => change({ listName: e.target.value })} />}
          </span>
        )}</Field>
      )}
    </>
  );
}

/* ------------------------------ what will happen ------------------------------ */
const ORDER = ["yes", "neither", "no", "never", "seen"];
/** What one part of a file does, for the people in it. */
function does(p: Pick<Part, "source">, brand: string, all: boolean): { is: string; what: string; more: string } {
  const s = p.source;
  return s.means === "never" ? { is: "never", what: "never to be emailed", more: "Not by any brand here." }
    : s.means === "said_no" ? { is: "no", what: "kept as unsubscribed", more: `From ${all ? "every brand here" : brand}. Only they can change that, so it can’t be undone.` }
      : s.means === "seen" ? { is: "seen", what: "get the day they last clicked", more: "The ones who are here already. Nobody new is added." }
        : s.basis ? { is: "yes", what: "can get emails", more: `From ${brand}. Anybody who’s unsubscribed here before stays unsubscribed.` } : { is: "neither", what: "haven’t agreed", more: "They’re added to your contacts, and get nothing until they agree." };
}
function CheckStep({ d, put, setup, brands, busy, error, onBack, onColumns, onStart }: { d: Draft; put(p: Partial<Draft>): void; setup: CampaignSetup; brands: Brand[]; busy: boolean; error: string | null; onBack(): void; onColumns(): void; onStart(s: Sorted, a: Omit<Answers, "file">): Promise<void> }) {
  const [got, setGot] = useState<{ for: unknown; s: Sorted } | null>(null), [share, setShare] = useState(0), [failed, setFailed] = useState<string | null>(null), [tried, setTried] = useState(false);
  const { sheet, columns, means } = d;
  useEffect(() => {
    const stop = new AbortController();
    setFailed(null); setShare(0);
    sortThrough(sheet, { means: means as SourceMeans, columns }, { signal: stop.signal, onProgress: setShare }).then((s) => { if (!stop.signal.aborted) setGot({ for: columns, s }); }, (e: unknown) => { if (!stop.signal.aborted) setFailed(wordsOf(e)); });
    return () => stop.abort();
  }, [sheet, columns, means]);
  const s = got?.for === columns ? got.s : null, brand = brands.find((b) => b.id === d.brandId), basis = d.how && d.how !== "unsure" ? d.how : null;
  const answers: Omit<Answers, "file"> = { brandId: d.brandId, basis: means === "people" ? basis : null, told: d.told, dated: means === "people" ? (basis && d.dated ? d.dated : null) : means === "seen" ? d.dated || null : null, against: d.against, roles: d.roles, lists: d.lists, undated: d.undated };
  const parts = useMemo(() => (s ? partsOf(s, { ...answers, file: sheet.name }) : []), [s, d.brandId, d.how, d.told, d.dated, d.against, d.roles, d.lists, d.undated]);   // eslint-disable-line react-hooks/exhaustive-deps
  const inAll = useMemo(() => { const all = new Set<string>(); for (const p of parts) for (const r of p.rows) all.add(r.email); return all.size; }, [parts]);
  if (failed) return <><Note tone="error">{failed}</Note><div className="kcm-p-stepfoot"><Button variant="ghost" onClick={onBack}>Back</Button></div></>;
  if (!s) return <div className="kcm-p-reading"><p className="kcm-p-where" role="status">Going through everybody in it</p><Meter value={share * 100} tone="accent" height={6} label="Going through everybody in it" /></div>;

  const name = brand?.name ?? "the brand", quiet = means === "people" && !basis;
  const asks: { id: "against" | "roles" | "lists" | "undated"; n: number; label: string; options: { value: string; title: string; body?: string }[] }[] = [
    { id: "against", n: s.against.length, label: `${people(s.against.length)} in it ${s.against.length === 1 ? "has" : "have"} agreed, going by the file itself. Such as ${eg(s.against)}.`, options: [{ value: "no", title: "They’ve unsubscribed all the same" }, { value: "out", title: "Leave them out", body: "Whatever they’ve said here already stays." }] },
    { id: "lists", n: s.lists.length, label: `${people(s.lists.length)} only left one list in the other place, not all its email. Such as ${eg(s.lists)}.`, options: [{ value: "no", title: "Count them as unsubscribed", body: "The safest, if you don’t know which list it was." }, { value: "out", title: "Leave them out", body: "Whatever they’ve said here already stays." }] },
    { id: "undated", n: basis ? s.undated.length : 0, label: `The file says when the others agreed, and not for ${people(s.undated.length)}. Such as ${eg(s.undated)}.`, options: [{ value: "yes", title: "They agreed too" }, { value: "neither", title: "They haven’t agreed", body: "They’re added, and get nothing." }] },
    { id: "roles", n: basis ? s.roles.length : 0, label: `${num(s.roles.length)} ${s.roles.length === 1 ? "address reaches" : "addresses reach"} a job rather than a person, and those are quick to report spam. Such as ${eg(s.roles)}.`, options: [{ value: "out", title: "Leave them out" }, { value: "in", title: "Import them", body: "They asked for it themselves." }] },
  ];
  const open = asks.filter((a) => a.n && !d[a.id]), needsBrand = s.saidNo.length > 0 && !brand;
  const badCsv = () => { const at = new Map(sheet.nums.map((n, i) => [n, i])); download(fileName(`${sheet.name.replace(/\.[a-z]{3,4}$/i, "")}, lines left out`, "csv", new Date().toISOString().slice(0, 10)), toCsv([["Line", "Why", ...headersOf(sheet).map((h, i) => h || `Column ${i + 1}`)], ...s.bad.map((b) => [b.line, b.why, ...(sheet.rows[at.get(b.line) ?? -1] ?? [])])], { bom: true }), "text/csv;charset=utf-8"); };
  const begin = () => { if (open.length || needsBrand) { setTried(true); requestAnimationFrame(() => goTo(document.querySelector<HTMLElement>(".kcm-p-ask[data-ask] input"))); return; } void onStart(s, answers); };
  // the first noes a brand gets are what lets it send, and they needn't be all of them: a file of people may only have one, in a note
  const first = means === "people" && brand && !brand.noesIn ? (s.saidNo.length ? "some" : "none") : null;
  return (
    <>
      {!parts.length ? <Note tone="warn">Nobody in it can be imported.</Note> : (
        <dl className="kcm-p-parts">{parts.map((p) => ({ p, x: does(p, name, everyBrand(setup)) })).sort((a, b) => ORDER.indexOf(a.x.is) - ORDER.indexOf(b.x.is)).map(({ p, x }) => <div key={x.is} data-is={x.is}><dt>{x.what}</dt><dd><strong>{num(p.rows.length)}</strong></dd><p>{x.more}</p></div>)}</dl>
      )}
      {means === "people" && parts.length > 0 && <Went columns={columns} rows={s.rows} noes={s.saidNo.length + s.never.length > 0} onColumns={onColumns} />}
      {means === "people" && s.signs.length > 0 && (
        <Note tone="error">
          <p>{s.signs.length === 1 ? "A line in it says" : `${num(s.signs.length)} lines in it say`} that somebody has unsubscribed, or can’t be emailed, and Kanbo can’t tell who: {s.signs.slice(0, 3).map((x, i) => <span key={x.line}>{i ? ", " : ""}{sheet.name.startsWith(TYPED) ? "" : `line ${num(x.line)}, `}“{x.value.slice(0, 60)}”</span>)}{s.signs.length > 3 ? ` and ${num(s.signs.length - 3)} more` : ""}.</p>
          <p>If {s.signs.length === 1 ? "it’s" : "one’s"} a heading for the people below it, they’d be imported as people who agreed. Leave this file out, and put them in one of their own.</p>
        </Note>
      )}
      {quiet && <Note tone="warn">You weren’t sure how they agreed, so none of them gets an email.</Note>}
      {first && <Note tone="warn">{first === "none" ? `Import the people who’ve unsubscribed next. Nothing can be sent for ${name} until they’re in.` : "Is that everybody who’s unsubscribed? If there’s a list of them somewhere else as well, import it before you send anything: Kanbo can’t tell that it’s missing."}</Note>}
      {needsBrand && (
        <div className="kcm-p-ask" data-ask={tried ? "" : undefined}><Choices label={`${people(s.saidNo.length)} in it ${s.saidNo.length === 1 ? "has" : "have"} unsubscribed. Who from?`} value="" onChange={(id) => put({ brandId: Number(id) })} options={brands.map((b) => ({ value: String(b.id), title: b.name }))} /></div>
      )}
      {asks.filter((a) => a.n).map((a) => <div key={a.id} className="kcm-p-ask" data-ask={tried && !d[a.id] ? "" : undefined}><Choices label={a.label} value={d[a.id] ?? ""} onChange={(v) => put({ [a.id]: v } as Partial<Draft>)} options={a.options} /></div>)}
      <Worth s={s} brand={brand} typed={sheet.name.startsWith(TYPED)} colours={means === "people" && sheet.sheets.length > 0 && !s.saidNo.length} onBad={badCsv} />
      {error && <Note tone="error">{error}</Note>}
      <div className="kcm-p-stepfoot">
        <Button variant="ghost" disabled={busy} onClick={onBack}>Back</Button>
        <span className="kcm-p-foot-acts">
          {tried && (open.length > 0 || needsBrand) && <span className="kcm-p-error" role="alert">There’s something to answer first.</span>}
          {parts.length > 0 && <Button variant="primary" loading={busy} onClick={begin}>{parts.every((p) => p.source.means === "seen") ? "Add the days" : parts.every((p) => p.source.means !== "people") ? `Keep ${num(inAll)} as ${parts.every((p) => p.source.means === "never") ? "never to be emailed" : "unsubscribed"}` : `Import ${people(inAll)}`}</Button>}
        </span>
      </div>
    </>
  );
}
const eg = (rows: { email: string }[]): string => rows.slice(0, 2).map((r) => r.email).join(" and ");
/** Which columns told who's unsubscribed, by which of their answers, and which didn't count. One that was taken for something else, or a "no" that was made a yes by a slip, is seen here while it can still be put right. */
function Went({ columns, rows, noes, onColumns }: { columns: Column[]; rows: number; noes: boolean; onColumns(): void }) {
  const tell = columns.filter((c) => c.filled && (c.means === "said" || besides(c))), agree = tell.filter(proves), few = (c: Column) => c.values.length + c.beyond;
  // the likeliest first: one that says so has only a few answers, in words, and not the same for everybody
  const far = (c: Column) => few(c) + (c.elsewhere || (few(c) === 1 && c.filled >= rows) ? 1000 : 0) + (c.kind === "number" || c.kind === "date" ? 100 : 0);
  const rest = columns.filter((c) => c.filled && !tell.includes(c) && (c.means === "field" || (c.means === "out" && c.why !== "theirs"))).sort((a, b) => far(a) - far(b));
  const like = (values: string[], most: number, more = values.length > most) => values.length > 0 && <span className="kck-quiet"> ({values.slice(0, most).map((v) => (v.length > 60 ? `${v.slice(0, 58).trimEnd()}…` : v)).join(", ")}{more ? "…" : ""})</span>;
  const names = (l: Column[], ...as: Verdict[]) => l.map((c, i) => <span key={c.at}>{!i ? "" : i === l.length - 1 ? " and " : ", "}“{c.header}”{like(counted(c, ...as), 6)}</span>), some = rest.slice(0, 8), more = rest.length - some.length;
  return (
    <section className="kcm-p-worth"><h3>How Kanbo read it</h3>
      <ul>
        <li>{!tell.length ? "Nothing in it says who’s unsubscribed." : <>{noes ? "Who’s unsubscribed" : "Nobody in it has unsubscribed"}, going by {names(tell, "no", "never")}.</>}</li>
        {agree.length > 0 && <li>Who’s agreed, going by {names(agree, "yes")}. Anybody without a yes there hasn’t.</li>}
        {rest.length > 0 && <li>{tell.length ? "The other columns don’t count" : "Its columns don’t count"}: {some.map((c, i) => <span key={c.at}>{i ? ", " : ""}“{c.header}”{like(c.values.map((v) => v.value), 3, few(c) > 3)}</span>)}{more > 0 ? ` and ${num(more)} more` : ""}. If one of them says who’s unsubscribed, <button type="button" className="kck-link kcm-p-inline" onClick={onColumns}>go back and say so</button>.</li>}
      </ul>
    </section>
  );
}
/** Who and what didn't come in, for whoever looks once it's done. */
export function leftOut(s: Sorted, a: Omit<Answers, "file">, typed: boolean): string[] {
  const out: string[] = [], add = (n: number, one: string, many: string) => { if (n) out.push(`${num(n)} ${n === 1 ? one : many}`); }, at = s.bad.slice(0, 10).map((b) => num(b.line)), and = s.badCount > at.length ? ` and ${num(s.badCount - at.length)} more` : "";
  const which = typed ? "" : ` (${at.length === 1 ? "line" : "lines"} ${at.join(", ")}${and})`;
  add(s.badCount, `line was left out: nobody’s address is on it, or it can’t be read${which}.`, `lines were left out: nobody’s address is on them, or they can’t be read${which}.`);
  add(s.madeUp, "address was left out: the other place had made it up.", "addresses were left out: the other place had made them up.");
  add(s.robots, "line was left out: a machine opened the email, not a person.", "lines were left out: a machine opened the email, not a person.");
  add(s.alive, "address was left out: it may work again.", "addresses were left out: they may work again.");
  if (a.against === "out") add(s.against.length, "person was left out: the file says they’ve agreed.", "people were left out: the file says they’ve agreed.");
  if (a.lists === "out") add(s.lists.length, "person was left out: they only left one list.", "people were left out: they only left one list.");
  if (a.basis && a.roles !== "in") add(s.roles.length, "address was left out: it reaches a job rather than a person.", "addresses were left out: they reach a job rather than a person.");
  return out;
}
/** What isn't coming in, and what's odd about what is: said, not swept away. */
function Worth({ s, brand, typed, colours, onBad }: { s: Sorted; brand?: Brand; /** its lines are somebody's own: they've no numbers */ typed: boolean; /** it's from Excel, and nothing in it says who's unsubscribed */ colours: boolean; onBad(): void }) {
  const [bad] = s.bad, which = [typed && bad?.value ? "" : `line ${num(bad?.line ?? 0)}`, bad?.value ? `“${bad.value.slice(0, 60)}”` : ""].filter(Boolean).join(", ");
  const lines: ReactNode[] = [], add = (n: number, say: ReactNode) => { if (n) lines.push(<li key={lines.length}>{say}</li>); }, w = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;
  add(s.badCount, <>{w(s.badCount, "line is", "lines are")} left out: nobody’s address is on {s.badCount === 1 ? "it" : "them"}, or {s.badCount === 1 ? "it" : "they"} can’t be read. {s.badCount === 1 ? "It’s" : "Such as"} {which}: {(bad?.why ?? "").replace(/^[A-Z]/, (c) => c.toLowerCase())} <button type="button" className="kck-link kcm-p-inline" onClick={onBad}>Download {s.badCount === 1 ? "it" : "them"}</button></>);
  add(s.madeUp, <>{w(s.madeUp, "address was", "addresses were")} made up by the other place for somebody it had none for. Left out.</>);
  add(s.robots, <>{w(s.robots, "line is", "lines are")} a machine opening the email, not a person. Left out.</>);
  add(s.alive, <>{w(s.alive, "address", "addresses")} may work again: a full mailbox, or a slow server. Left out, so they can still get email.</>);
  add(s.twice, <>{w(s.twice, "line is", "lines are")} about somebody who’s in it already. Kept once, and unsubscribed on either is unsubscribed.</>);
  add(s.hidden, <>{w(s.hidden, "person uses", "people use")} an address Apple made up to hide theirs. Apple only passes on email from an address it knows, so tell Apple about {brand ? `the one ${brand.name} sends from` : "the ones you send from"}.</>);
  for (const u of s.unread.slice(0, 8)) add(u.n, <>{w(u.n, "answer", "answers")} in “{u.header}” can’t be read, such as “{u.example.slice(0, 60)}”. That’s left empty.</>);
  add(+colours, "Kanbo reads words, not colours, crossed-out names or comments. If that’s how somebody marked who’s unsubscribed, put it in a column first.");
  if (!lines.length) return null;
  return <section className="kcm-p-worth"><h3>Worth knowing</h3><ul>{lines}</ul></section>;
}

/* ------------------------------ on its way, and what happened ------------------------------ */
/** What one part has done, for the people in it. */
function did(p: JobPart, brand: string, all: boolean): string[] {
  const c = p.counts, got = Math.max(0, p.done - c.notAnAddressOrTwice - c.forgotten), out: string[] = [];
  if (p.source.means === "never") out.push(`${people(got)} never to be emailed.`);
  else if (p.source.means === "said_no") out.push(`${people(got)} kept as unsubscribed from ${all ? "every brand here" : brand}.`);
  else if (p.source.means === "seen") { out.push(`${people(c.updated)} got the day they last clicked.`); if (got > c.updated) out.push(`${people(got - c.updated)} ${got - c.updated === 1 ? "isn’t" : "aren’t"} here, so nothing was kept about them.`); }
  else if (p.source.basis) { out.push(c.agreed ? `${people(c.agreed)} can now get emails from ${brand}.` : `Nobody new can get emails from ${brand}.`); if (got > c.agreed) out.push(`${people(got - c.agreed)} had agreed or unsubscribed here already, and that stays.`); }
  else out.push(`${people(got)} ${got === 1 ? "hasn’t" : "haven’t"} agreed. They’re in your contacts, and get nothing until they do.`);
  if (c.forgotten) out.push(`${people(c.forgotten)} asked you to forget them, so they were left out.`);
  // (they were gone through before anything was sent, so there shouldn't be any: if there are, it isn't kept quiet)
  if (c.notAnAddressOrTwice) out.push(`${c.notAnAddressOrTwice === 1 ? "1 address wasn’t" : `${num(c.notAnAddressOrTwice)} addresses weren’t`} kept: email can’t be sent there.`);
  return out;
}
/** What taking it back does and doesn't do. */
function useTakeBack(setup: CampaignSetup, reload: () => void): (file: string, sources: Pick<ContactSource, "id" | "means" | "basis" | "brandId">[], work: () => Promise<number>, moving?: boolean) => Promise<boolean> {
  const confirm = useConfirm(), toast = useToast();
  return async (file, sources, work, moving) => {
    const yes = sources.some((s) => s.means === "people" && s.basis), names = [...new Set(sources.map((s) => setup.brands.find((b) => b.id === s.brandId)?.name).filter(Boolean))].join(" and ");
    if (!(await confirm({ title: `Take ${file} back?`, danger: true, action: "Take it back", body: <>{moving && "It’s still being imported, and that stops. "}{yes ? <>Whoever it says agreed stops getting emails from {names || "the brand"}, unless they’ve agreed on their own preferences page since. They stay in Contacts, and whoever it says unsubscribed stays unsubscribed.</> : <>Everybody in it stays as they are, unsubscribed too: only they can change that. Kanbo stops counting it as {names ? `${names}’s` : "a"} list, and asks for the right one.</>}</> }))) return false;
    try { const n = await work(); toast.success(n ? `${file} is taken back. ${people(n)} won’t get emails from it.` : `${file} is taken back`); reload(); return true; } catch (e) { toast.error(wordsOf(e)); reload(); return false; }
  };
}
function Job({ j, setup, reload, onClosed }: { j: ImportJob; setup: CampaignSetup; reload(): void; onClosed(): void }) {
  const [busy, setBusy] = useState(false), back = useTakeBack(setup, reload), stay = useStay<HTMLLIElement>(), live = isLive(j), held = ["stopped", "asleep", "stuck"].includes(j.state), brand = (p: JobPart) => setup.brands.find((b) => b.id === p.source.brandId)?.name ?? "the brand";
  // (whoever began it can take back what isn't all in, which is what's in the way; the rest is an admin's)
  const admin = setup.can === "admin", takeBack = async () => { await back(j.file, j.parts.filter((p) => admin || p.done < p.total).map((p) => ({ ...p.source, id: p.id ?? 0 })), () => { setBusy(true); return imports.takeBack(j.id); }); setBusy(false); };
  const now = j.parts.find((p) => p.done < p.total), at = now && (now.source.means === "said_no" ? "The people who’ve unsubscribed are going first." : now.source.means === "never" ? "The ones never to be emailed are going first." : null);
  return (
    <li {...stay} className="kcm-p-job" data-state={j.state}>
      <div className="kcm-p-job-head">
        {!live && <Icon name={j.state === "done" ? "check" : "undo"} size={16} sw={2} />}
        <h3>{!live || held ? sayJob(j) : j.state === "waiting" ? sayJob(j) : `Importing ${j.file}`}</h3>
      </div>
      {live && <div className="kcm-p-job-meter"><Meter value={doneOf(j)} max={totalOf(j)} tone={held ? "ink" : "accent"} height={6} label={`${j.file}, so far`} /><span>{num(doneOf(j))} of {num(totalOf(j))}</span></div>}
      <span className="kck-sr" role="status">{j.state === "running" ? j.why ?? "" : sayJob(j)}</span>
      {j.state === "running" && (j.why ? <p className="kcm-p-job-why">{j.why}</p> : at ? <p className="kcm-p-hint">{at}</p> : null)}
      {j.elsewhere && live && <p className="kcm-p-hint">Another tab is doing it. This one takes over if you close that.</p>}
      {j.state === "running" && !j.elsewhere && <p className="kcm-p-hint">{j.kept ? "You can look at other pages, and it goes on. If you close Kanbo, it carries on when you’re back in this browser." : "You can look at other pages in Kanbo, and it goes on. Keep this tab open until it’s in."}</p>}
      {held && <p className="kcm-p-hint">Nothing can be sent until the rest is in, or it’s taken back.</p>}
      {(j.state === "done" || (j.state === "back" && j.why)) && <ul className="kcm-p-did">{j.state === "back" ? <li>{j.why}</li> : [...j.parts].sort((a, b) => ORDER.indexOf(does(a, "", false).is) - ORDER.indexOf(does(b, "", false).is)).flatMap((p, i) => did(p, brand(p), everyBrand(setup)).map((t, k) => <li key={`${i}:${k}`}>{t}</li>))}{j.state === "done" && j.left?.map((t) => <li key={t}>{t}</li>)}</ul>}
      {!j.elsewhere && (
        <div className="kcm-p-acts">
          {held && <Button size="sm" variant="primary" onClick={() => void imports.carryOn(j.id)}>Carry on</Button>}
          {(j.state === "running" || j.state === "waiting") && <>{j.why && <Button size="sm" onClick={() => void imports.carryOn(j.id)}>Try now</Button>}<Button size="sm" variant="ghost" onClick={() => imports.stop(j.id)}>Stop</Button></>}
          {(held || (j.state === "done" && admin)) && <Button size="sm" variant="ghost" loading={busy} onClick={() => void takeBack()}>Take it back…</Button>}
          {!live && <Button size="sm" variant="ghost" onClick={() => { imports.forget(j.id); onClosed(); }}>Close</Button>}
        </div>
      )}
    </li>
  );
}

/* ------------------------------ imported before ------------------------------ */
const PARTS = [": never to be emailed", ": people who unsubscribed", ": people who agreed", ": people who haven’t agreed", ": when they last clicked"], rank = (name: string) => PARTS.findIndex((p) => name.endsWith(p));
export interface Brought { file: string; sources: ContactSource[] }
/** A file is up to five sources, one after another: one line again. */
export function broughtIn(sources: readonly ContactSource[]): Brought[] {
  const out: Brought[] = [];
  for (const s of sources.filter((x) => x.kind === "file")) {                       // newest first
    const r = rank(s.name), file = r < 0 ? s.name : s.name.slice(0, -PARTS[r].length), had = out[out.length - 1], next = had?.sources[0];
    if (r >= 0 && next && had.file === file && rank(next.name) > r && next.createdBy === s.createdBy && Date.parse(next.createdAt) - Date.parse(s.lastAt ?? s.createdAt) < 60_000) had.sources.unshift(s);
    else out.push({ file, sources: [s] });
  }
  return out;
}
const SHOWN = 8;
function Before({ setup, reload, jobs }: { setup: CampaignSetup; reload(): void; jobs: ImportJob[] }) {
  const [all, setAll] = useState(false), shown = new Set(jobs.flatMap((j) => j.parts.map((p) => p.id))), past = useMemo(() => broughtIn(setup.sources), [setup.sources]).filter((b) => !b.sources.some((s) => shown.has(s.id)));
  // (one that's half in holds things up, however old it is; and once it's taken back it doesn't go from under their hand)
  const few = past.filter((b, i) => i < SHOWN || b.sources.some((s) => halfIn(s) || Date.now() - Date.parse(s.offAt ?? "") < 60 * 60_000));
  if (!past.length) return null;
  return (
    <section className="kcm-p-past" aria-labelledby="kcm-p-past">
      <h3 id="kcm-p-past">Imported before</h3>
      <ul>{(all ? past : few).map((b) => <Past key={b.sources[0].id} b={b} setup={setup} reload={reload} />)}</ul>
      {past.length > few.length && <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${num(past.length)}`}</Button>}
    </section>
  );
}
function Past({ b, setup, reload }: { b: Brought; setup: CampaignSetup; reload(): void }) {
  const crm = useCrm(), back = useTakeBack(setup, reload), stay = useStay<HTMLLIElement>(), [busy, setBusy] = useState(false);
  const off = b.sources.every((s) => s.offAt), held = b.sources.filter(halfIn), half = held.length > 0, mine = b.sources.filter((s) => !s.offAt && (setup.can === "admin" || (halfIn(s) && s.createdBy === crm.me.id))), moving = half && b.sources.some((s) => Date.now() - Date.parse(s.lastAt ?? s.createdAt) < 5 * 60_000), by = crm.member(b.sources[0].createdBy ?? "")?.name, names = [...new Set(b.sources.map((s) => setup.brands.find((x) => x.id === s.brandId)?.name).filter(Boolean))].join(", ");
  const sum = (is: (s: ContactSource) => boolean, k?: "agreed") => b.sources.filter(is).reduce((n, s) => n + (k ? s.counts[k] ?? 0 : s.rowsDone), 0), no = sum((s) => s.means === "said_no"), yes = sum((s) => s.means === "people", "agreed"), never = sum((s) => s.means === "never"), quiet = sum((s) => s.means === "people" && !s.basis), seen = sum((s) => s.means === "seen");
  const got = [yes ? `${num(yes)} agreed` : "", no ? `${num(no)} unsubscribed` : "", never ? `${num(never)} never to be emailed` : "", quiet ? `${num(quiet)} who ${quiet === 1 ? "hasn’t" : "haven’t"} agreed` : "", seen ? `when ${people(seen)} last clicked` : ""].filter(Boolean).join(", "), done = sum(() => true);
  const undo = async () => {
    await back(b.file, mine, async () => { setBusy(true); let n = 0; for (const s of mine) n += await crm.backend.mktUndoSource(s.id); return n; }, moving);
    setBusy(false);
  };
  return (
    <li {...stay} tabIndex={-1} data-off={off || undefined}>
      <span className="kcm-p-past-file"><strong>{b.file}</strong><span>{names ? `${names}. ` : ""}{(got || "nobody").replace(/^[a-z]/, (c) => c.toUpperCase())}.{off ? " Taken back." : ""}</span></span>
      <span className="kcm-p-past-when">{by ? `${by}, ` : ""}<RelTime iso={b.sources[0].createdAt} /></span>
      {mine.length > 0 && <Button size="sm" variant="ghost" loading={busy} onClick={() => void undo()}>Take it back…</Button>}
      {moving && <p className="kcm-p-hint">It’s still being imported: {num(done)} of {num(b.sources.reduce((n, s) => n + (s.rowsTotal ?? 0), 0))} lines so far.</p>}
      {half && !moving && <p className="kcm-p-error">It stopped with {num(done)} lines in, so nothing can be sent{names && !held.some(stopsAll) ? ` for ${names}` : ""}. {mine.length ? "Take it back, then import the file again." : "Ask an owner or an admin to take it back, then import the file again."}</p>}
    </li>
  );
}
