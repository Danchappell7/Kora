/* ============================================================
   KANBO CRM: every call logged, with its transcript and what came of
   it. A list beside the call you're reading, narrowed by who logged it,
   when, the record it was with, or words said in it. /crm/calls(/<id>)
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CrmCall, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon } from "../../../components/primitives";
import type { CrmRoute } from "../../contracts";
import { useCrm, useNow, useRecordNames } from "../../data/store";
import { CrmPage, Skeleton } from "../../kit";
import { go } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { aboutNamed, useAround, useSettled } from "./around";
import { Fail, ShowMore, useRoom } from "./bits";
import { CallDetail, CallRow, useCallPages, useCallsLeft, type CallFilter } from "./calls";
import { ChoiceFilter, PersonFilter, RecordFilter } from "./filterPicks";
import { useNewest } from "./newest";
import { openRecordPage } from "./view";

export interface CallsPageProps { route: Extract<CrmRoute, { page: "calls" }> }
type When = "week" | "month" | "quarter" | "year";
const WHENS: { value: When; label: string; days: number }[] = [{ value: "week", label: "Last 7 days", days: 7 }, { value: "month", label: "Last 30 days", days: 30 }, { value: "quarter", label: "Last 90 days", days: 90 }, { value: "year", label: "Last 12 months", days: 365 }];
interface Prefs { person: Id | null; when: When | null; record: Id | null }
const KEY = "kanbo-crm-calls-page", STEP = 80;
const saved = (): Prefs => {
  const words = (x: unknown): string | null => (typeof x === "string" && x.length < 80 ? x : null);
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Record<keyof Prefs, unknown>> | null; return { person: words(v?.person), when: WHENS.find((w) => w.value === v?.when)?.value ?? null, record: words(v?.record) }; }
  catch { return { person: null, when: null, record: null }; }
};

export function CallsPage({ route }: CallsPageProps): JSX.Element {
  const crm = useCrm();
  const overlays = useOverlays();
  const now = useNow();
  const [prefs, setPrefs] = useState(saved);
  const change = (p: Partial<Prefs>) => { setPrefs((x) => ({ ...x, ...p })); setShown(STEP); };
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* blocked */ } }, [prefs]);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), days = WHENS.find((w) => w.value === prefs.when)?.days;
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(STEP);
  // the words go to the server a moment after typing stops: it looks through every transcript, not just the calls loaded here
  const words = q.trim(), asked = useSettled(words);
  const narrow = useMemo<CallFilter>(() => ({ ...(prefs.person ? { userId: prefs.person } : {}), ...(days ? { since: new Date(today - (days - 1) * 86400000).toISOString() } : {}), ...(prefs.record ? { recordId: prefs.record } : {}) }), [prefs.person, prefs.record, days, today]);
  const pages = useCallPages(narrow), list = useCallsLeft(pages.live && pages.items);
  const deep = useCallPages(useMemo(() => (asked ? { ...narrow, q: asked } : narrow), [narrow, asked])), told = useCallsLeft(deep.items);
  // (a call needn't say who it was with, so what was logged on a record of that name counts too)
  const about = useAround<CrmCall[]>("calls", null, (b) => (prefs.record ? Promise.resolve([]) : aboutNamed(b, asked, (recordId) => b.calls({ ...narrow, recordId }))), `about:${asked}:${JSON.stringify(narrow)}`), withThem = useCallsLeft(about.data);
  const root = useRef<HTMLDivElement>(null);
  const wide = useRoom(root, 760);
  const known = useRecordNames(useMemo(() => [...new Set((list ?? []).flatMap((c) => c.recordIds))].slice(0, 400), [list]));
  const settled = asked === words;
  const found = useMemo(() => {
    const said = words.toLowerCase().split(/\s+/).filter(Boolean);
    const here = (list ?? []).filter((c) => said.every((w) => `${c.title}\n${c.notes ?? ""}\n${c.summary}\n${c.transcript}\n${c.recordIds.map((r) => known.get(r)?.name ?? "").join(" ")}`.toLowerCase().includes(w)));
    if (!said.length || !settled) return here;
    return [...new Map([...here, ...(told ?? []), ...(withThem ?? [])].map((c) => [c.id, c])).values()].sort((a, b) => b.at.localeCompare(a.at));
  }, [list, told, withThem, words, settled, known]);
  const names = useRecordNames(useMemo(() => [...new Set(found.slice(0, shown).flatMap((c) => c.recordIds))], [found, shown]));
  // nothing is said to be missing until everywhere has been looked
  const looking = !!words && (!settled || (!deep.live && deep.state !== "error") || (!about.data && about.state !== "error"));
  const failed = words && settled ? (!deep.live && deep.error) || (!about.data && about.error) || null : null;
  // beside the list on a wide screen, the newest one is open from the start
  const newest = useNewest(list && found, (c) => c.at, (c) => c.createdBy === crm.me.id, wide && !route.id);
  // The one an address names opens however old it is, and whatever the filters say. The server has the last word on whether it's there.
  const near = [...(pages.live ?? []), ...(deep.live ?? [])].find((c) => c.id === route.id);
  const one = useAround<CrmCall[]>("calls", null, (b) => (route.id && !near ? b.calls({ ids: [route.id] }) : Promise.resolve([])), `one:${near ? "" : route.id ?? ""}`);
  const named = !route.id ? undefined : near ?? (one.data ? one.data[0] : [...pages.items, ...deep.items, ...(about.data ?? [])].find((c) => c.id === route.id));
  const left = useCallsLeft(useMemo(() => (named ? [named] : []), [named]))?.[0];
  const open = route.id ? left : newest;
  const back = () => go({ page: "calls" });
  const canWrite = crm.objects.some((o) => crm.level({ objectId: o.id }) >= 2);
  const log = () => overlays.logCall(prefs.record ? { recordIds: [prefs.record] } : {});
  const logButton = canWrite ? <Button variant="primary" icon="plus" onClick={log}>Log a call</Button> : undefined;
  const narrowed = !!(prefs.person || prefs.when || prefs.record);
  const none = !!list && list.length === 0 && pages.done && !narrowed;
  const clear = () => { setPrefs({ person: null, when: null, record: null }); setQ(""); };
  return (
    <CrmPage title="Calls" icon={<Icon name="phone" size={18} sw={1.75} />} fill actions={logButton}>
      {none && !route.id ? <EmptyState title="No calls yet" body="Log a call with how it went. Add the transcript and the action points are one click from being tasks." action={logButton} /> : (
        <div ref={root} className="kcr-split" data-wide={wide || undefined}>
          {(wide || !route.id) && (
            <section className="kcr-split-l" aria-label="All calls">
              <div className="kcr-split-h kcr-split-hf">
                <input className="kfield" data-size="sm" data-variant="search" type="search" value={q} placeholder="Search calls, notes and transcripts" aria-label="Search calls" onChange={(e) => { setQ(e.target.value); setShown(STEP); }} />
                <div className="kcr-fpills" role="group" aria-label="Filters">
                  <PersonFilter value={prefs.person} onChange={(person) => change({ person })} />
                  <ChoiceFilter name="When" value={prefs.when} onChange={(when) => change({ when })} options={WHENS} />
                  <RecordFilter value={prefs.record} onChange={(record) => change({ record })} />
                </div>
              </div>
              {pages.state === "error" && !list ? <Fail what="Calls" message={pages.error} onRetry={pages.reload} />
                : !list || (looking && !found.length) ? <Skeleton rows={looking ? 3 : 6} kind="cards" />
                  : found.length === 0 && !failed ? <EmptyState size="sm" title={words ? `No calls match “${words}”` : "No calls match"} body={narrowed ? "Try another person, time or record." : undefined} action={<Button size="sm" onClick={clear}>{narrowed ? "Clear filters" : "Clear the search"}</Button>} />
                    : found.length > 0 && <ul className="kcr-notelist">{found.slice(0, shown).map((c) => <CallRow key={c.id} call={c} showRecords={names} on={c.id === open?.id} onOpen={() => go({ page: "calls", id: c.id })} />)}</ul>}
              {failed ? <Fail what="Older calls" message={failed} onRetry={() => { if (!deep.live) deep.reload(); if (!about.data) about.reload(); }} />
                : list && (!looking ? <ShowMore what="Older calls" rows={found.length} shown={shown} pages={words ? deep : pages} onShow={() => setShown(shown + STEP)} />
                  : found.length > 0 && <Skeleton rows={1} kind="cards" label="Looking through older calls" />)}
            </section>
          )}
          {(wide || !!route.id) && (
            <section className="kcr-split-r" aria-label={open?.title || "Call"}>
              {open ? <CallDetail key={open.id} call={open} canWrite={canWrite} onOpenRecord={(id) => openRecordPage(crm, id)} onDeleted={back} onChange={(c) => { pages.put(c); deep.put(c); for (const x of [about, one]) x.set((l) => l?.map((y) => (y.id === c.id ? c : y))); }}
                lead={wide ? undefined : <Button size="sm" variant="ghost" icon="arrowLeft" onClick={back}>All calls</Button>} />
                : route.id ? (one.data || named ? <EmptyState size="sm" title="This call isn't here" body="It may have been deleted, or it's about a record you can't see." action={<Button size="sm" onClick={back}>All calls</Button>} />
                  : one.state === "error" ? <Fail what="This call" message={one.error} onRetry={one.reload} /> : <Skeleton rows={5} kind="text" />)
                  : !list && pages.state !== "error" ? <Skeleton rows={5} kind="text" />
                    : <EmptyState title="Pick a call to read it" body="Its notes, summary, action points and transcript open here." />}
            </section>
          )}
        </div>
      )}
    </CrmPage>
  );
}
export default CallsPage;
