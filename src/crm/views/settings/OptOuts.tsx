/* Settings › Email › People who opted out: everyone Kanbo won't send group emails and sequences to, how they got there, and adding more. */
import { useEffect, useRef, useState } from "react";
import type { OptOut } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, IconButton, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { RelTime, Skeleton, useConfirm } from "../../kit";
import { CrmLink } from "../../router";
import { Block, Field, Note, count, escapeTo, nf } from "./bits";

const PAGE = 100, MORE = 500, BATCH = 1000;
export const HOW: Record<OptOut["reason"], string> = { link: "Used the link in an email", reply: "Asked in a reply", bounce: "Email came back", hand: "Added by hand" };
const ADDRESS = /[^\s,;<>"'()[\]|]+@[^\s,;<>"'()[\]|]+/g, GOOD = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;
const said = (e: unknown, or: string) => (e instanceof Error && e.message ? e.message : or);

/** Every address in what was pasted, however it was written ("Ann <ann@x.com>", a column, a sentence), and the pieces with an @ that aren't one. */
export function addressesIn(text: string): { good: string[]; bad: string[] } {
  const all = [...new Set((text.match(ADDRESS) ?? []).map((x) => x.replace(/^mailto:/i, "").replace(/[.:!?]+$/, "").toLowerCase()))];
  return { good: all.filter((x) => GOOD.test(x)), bad: all.filter((x) => !GOOD.test(x)) };
}

export function OptOuts() {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  const [q, setQ] = useState(""), [adding, setAdding] = useState(false);
  const [got, setGot] = useState<{ q: string; rows: OptOut[]; /** there may be older ones */ more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false), [round, setRound] = useState(0);
  const run = useRef(0);
  const text = q.trim().toLowerCase();
  useEffect(() => {
    const n = ++run.current;
    setBusy(true);
    const t = window.setTimeout(() => {
      crm.backend.optOuts({ ...(text ? { q: text } : {}), limit: PAGE }).then(
        (rows) => { if (n === run.current) { setGot({ q: text, rows, more: rows.length >= PAGE }); setError(null); setBusy(false); } },
        (e) => { if (n === run.current) { setError(said(e, "The list didn't load. Try again.")); setBusy(false); } });
    }, got && got.q !== text ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [crm.backend, text, round]);   // eslint-disable-line react-hooks/exhaustive-deps
  // older than the last one here (ones that share a moment always come together)
  const older = async () => {
    const last = got?.rows[got.rows.length - 1];
    if (!got || !last || busy) return;
    const n = run.current;
    setBusy(true);
    try {
      const rows = await crm.backend.optOuts({ ...(got.q ? { q: got.q } : {}), before: last.at, limit: MORE });
      if (n === run.current) { setGot((g) => { const had = new Set(g?.rows.map((x) => x.email)); return g && { ...g, rows: [...g.rows, ...rows.filter((x) => !had.has(x.email))], more: rows.length >= MORE }; }); setError(null); }
    } catch (e) { if (n === run.current) toast.error(said(e, "The rest didn't load. Try again.")); }
    finally { if (n === run.current) setBusy(false); }
  };
  const remove = async (o: OptOut) => {
    if (!(await confirm({ title: `Let ${o.email} be emailed again?`, body: "They'll get group emails and sequences again. Only do this if they've asked you to.", action: "Let them be emailed", danger: true }))) return;
    try { await crm.backend.removeOptOut(o.email); setGot((g) => g && { ...g, rows: g.rows.filter((x) => x.email !== o.email) }); toast.success(`${o.email} can be emailed again`); }
    catch (e) { toast.error(said(e, "That didn't save. Try again.")); }
  };
  const rows = got?.rows ?? [];
  return (
    <>
      <Block title="People who opted out" body={<>Group emails and sequences never go to them, whoever sends. You can still write to one of them yourself. The line that offers it is in <CrmLink className="kcx-link" to={{ page: "settings", section: "email" }}>Email and calendar</CrmLink>.</>}
        action={<Button size="sm" variant="primary" icon="plus" onClick={() => setAdding(true)}>Add people</Button>}>
        {/* still there while a search that found nobody is being cleared */}
        {(rows.length > 0 || q || got?.q) && <input className="kfield kcx-find" data-size="sm" data-variant="search" type="search" placeholder="Find an address" aria-label="Find an address" value={q} onChange={(e) => { setQ(e.target.value); }} />}
        {error && <Note tone="error">{error} <button type="button" className="kcx-link" onClick={() => setRound((n) => n + 1)}>Try again</button></Note>}
        {!got && !error && <Skeleton rows={4} />}
        {got && !rows.length && (got.q ? <p className="kcx-hint" role="status">Nobody with “{got.q}” in their address has opted out.</p>
          : <EmptyState size="sm" title="Nobody has opted out" body="When someone does, they're listed here. If you have a list from somewhere else, bring it with you." action={<Button icon="plus" onClick={() => setAdding(true)}>Add people</Button>} />)}
        {rows.length > 0 && (
          <ul className="kcx-plain kcx-table" aria-label="People who opted out" aria-busy={busy}>
            {rows.map((o) => (
              <li key={o.email} className="kcx-access-row kcx-opted"><span className="kcx-open" title={o.email}>{o.email}</span>
                <span>{HOW[o.reason] ?? HOW.link}{o.by && crm.member(o.by) ? ` by ${o.by === crm.me.id ? "you" : crm.member(o.by)!.name}` : ""}, <RelTime iso={o.at} /></span>
                {crm.isAdmin && (o.reason === "link" ? <span className="kcx-hint" title="They asked not to be emailed, so only they can change that.">Theirs to change</span> : <IconButton size="sm" icon="x" label={`Let ${o.email} be emailed again`} onClick={() => { void remove(o); }} />)}
              </li>
            ))}
          </ul>
        )}
        {got?.more && <Button size="sm" loading={busy} onClick={() => { void older(); }}>Show more</Button>}
        {!crm.isAdmin && rows.length > 0 && <p className="kcx-hint">Anyone on the team can add people. Only admins can take someone off, and never someone who opted out themselves.</p>}
      </Block>
      {adding && <AddOptOuts onClose={() => setAdding(false)} onAdded={() => { setQ(""); setRound((n) => n + 1); }} />}
    </>
  );
}

function AddOptOuts({ onClose, onAdded }: { onClose(): void; onAdded(): void }) {
  const crm = useCrm();
  const toast = useToast();
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [done, setDone] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const { good, bad } = addressesIn(text);
  const add = async () => {
    if (!good.length) { setError("Paste or type at least one email address."); field.current?.focus(); return; }
    setBusy(true); setError(null); setDone(0);
    let added = 0;
    try {
      for (let i = 0; i < good.length; i += BATCH) { added += (await crm.backend.addOptOuts(good.slice(i, i + BATCH))).added; setDone(Math.min(good.length, i + BATCH)); }
      const had = good.length - added;
      toast.success(added ? `${count(added, "person", "people")} added${had ? `. ${nf(had)} ${had === 1 ? "was" : "were"} there already` : ""}` : "They were all there already");
      onAdded(); onClose();
    } catch (e) { if (added) onAdded(); setError(`${added ? `${count(added, "person", "people")} went in, then it stopped. ` : ""}${said(e, "That didn't save. Try again.")}`); setBusy(false); }
  };
  return (
    <Sheet open onClose={() => { if (!busy) onClose(); }} label="Add people who opted out" title="Add people who opted out" width={480} initialFocus={field}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => { void add(); }}>{good.length > 1 ? `Add ${nf(good.length)}` : "Add"}</Button></>}>
      <form className="kcx-form" onSubmit={(e) => { e.preventDefault(); void add(); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !busy) { e.preventDefault(); void add(); } else escapeTo(onClose, !text.trim())(e); }}>
        <Field label="Email addresses" error={error} hint="One, or as many as you like: paste a column from a spreadsheet or a list from another tool.">
          {(p) => <textarea {...p} ref={field} className="kfield" rows={7} value={text} placeholder={"ann@example.com\nben@example.com"} onChange={(e) => { setText(e.target.value); setError(null); }} />}
        </Field>
        {(good.length > 0 || bad.length > 0) && <p className="kcx-hint" role="status">{busy && good.length > BATCH ? `${nf(done)} of ${nf(good.length)} done` : `${count(good.length, "address", "addresses")} found`}{bad.length ? `. Left out: ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? ` and ${bad.length - 3} more` : ""}` : ""}.</p>}
        <Note>If any of them is part-way through a sequence, it stops for them.</Note>
      </form>
    </Sheet>
  );
}
