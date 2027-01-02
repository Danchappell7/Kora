/* ============================================================
   KANBO CRM — a campaign's report: how many got it, opened and
   clicked it, when, what they pressed, who did what, who was left out
   and why, and what to do next. Only the report: the campaign's page
   puts its name, its state and its buttons round it. It works from the
   first email on, and asks again only while somebody is looking.
   ============================================================ */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Brand, CampaignSetup, Report, ReportPerson, ReportWhat } from "../../../../supabase/functions/_shared/campaigns/types";
import { leftOutWords, num, people, percent } from "../../../../supabase/functions/_shared/campaigns/words";
import { formatDateTime, localTime } from "../../../../supabase/functions/_shared/crm/time";
import { Button, EmptyState, Icon } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { isSupabaseConfigured } from "../../../lib/backend";
import { useCrm, useNow, useSide, useWrong } from "../../data/store";
import { Skeleton } from "../../kit";
import { dayText, fullTime } from "../../kit/atoms";
import { CrmLink, go } from "../../router";
import { errorText } from "../email/lib";
import { Chart } from "../reports/charts";
import { downloadCsv } from "../reports/exporting";
import { aboutFigures, advice, againFor, atMostAgain, canOpen, csvRows, DAY, detailWords, figures, groups, HOUR, hoursOf, MINUTE, nameOf, plainAddress, reasonOf, whereItIs, type Group } from "./CampaignReport.sums";
import "./report.css";

const PAGE = 100, AT_ONCE = 5_000;

/** How often it's worth asking again. Null: only on coming back to it. */
const paceOf = (r: Report | undefined, now: number): number | null => {
  if (!r) return null;
  const c = r.campaign, since = now - (Date.parse(c.startedAt ?? "") || now);
  return c.status === "sending" ? 5_000 : c.status === "scheduled" ? 20_000 : c.status === "paused" || (c.startedAt && since < 48 * HOUR) ? MINUTE : null;
};
/** Asks every so often, but only while it's looked at, and never while an answer is on its way: a slow answer about 50,000 people slows it down by itself. */
function useAskAgain(every: number | null, last: { current: { busy: boolean; at: number; took: number } }, ask: () => void) {
  const run = useRef(ask);
  run.current = ask;
  useEffect(() => {
    const due = (gap: number) => { const l = last.current; if (document.visibilityState === "visible" && !l.busy && Date.now() - l.at >= Math.max(gap, l.took * 4) - 50) run.current(); };
    const t = every === null ? null : window.setInterval(() => due(every), Math.min(every, 5_000)), back = () => due(Math.min(every ?? MINUTE, MINUTE));
    document.addEventListener("visibilitychange", back); window.addEventListener("focus", back);
    return () => { if (t !== null) window.clearInterval(t); document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); };
  }, [every, last]);
}

export function CampaignReport({ id, setup }: { id: number; setup: CampaignSetup }) {
  const crm = useCrm(), { tz } = crm.evalCtx(), now = useNow(30_000);
  const last = useRef({ busy: false, at: 0, took: 0 });
  /** why the last answer didn't come ("": no more to say than that). The store holds on to an error for as long as the figures stay the same, so it's kept here. */
  const [failed, setFailed] = useWrong();
  const side = useSide<Report>(`mkt-report:${id}`, async (b) => {
    const l = last.current, from = Date.now();
    l.busy = true;
    try { const got = await b.mktReport(id); setFailed(null); return got; } catch (e) { setFailed(errorText(e, "")); throw e; } finally { l.busy = false; l.at = Date.now(); l.took = l.at - from; }
  });
  const r = side.data;
  useAskAgain(paceOf(r, now.getTime()), last, side.reload);
  const brand = setup.brands.find((b) => b.id === r?.campaign.brandId) ?? null;
  if (!r) {
    return side.state === "error"
      ? <EmptyState title="The report didn’t load" body={failed || undefined} action={<Button onClick={side.reload}>Try again</Button>} />
      : <Skeleton rows={8} label="Loading the report" />;
  }
  const c = r.campaign, t = r.totals, over = c.status === "sent" || c.status === "cancelled";
  if (!c.startedAt && !t.people) {
    return c.status === "scheduled" && c.sendAt ? <EmptyState title="Nothing to report yet" body={<>It goes out on {formatDateTime(c.sendAt, tz)}. The first figures show here a minute after that.</>} />
      : c.status === "cancelled" ? <EmptyState title="It never went out" body="It was stopped before its time came, so there’s nothing to report." />
      : <EmptyState title="Nothing to report yet" body="It hasn’t been sent. Once it has, you’ll see here who opened it, what they clicked and who unsubscribed." />;
  }
  const opens = !(brand?.openTracking === false && !t.opened);
  const stale = failed !== null && (<p className="kcm-r-stale" role="status"><Icon name="alert" size={14} sw={1.75} /><span>The latest figures didn’t load, so these are older. {failed}</span> <button type="button" className="kcm-r-link" onClick={side.reload}>Try again</button></p>);
  // it's over and nobody had it: six dashes and an empty chart would only hide the one thing there is to say
  if (over && !t.sent) {
    return (
      <div className="kcm-r">
        {stale}
        <p className="kcm-r-none">{c.status === "cancelled" ? "It was stopped before anybody had it." : "Nobody had this one."}</p>
        <LeftOut r={r} />
        {t.failed + t.unsure + t.skipped > 0 && <Who key={id} r={r} setup={setup} tz={tz} opens={opens} />}
      </div>
    );
  }
  return (
    <div className="kcm-r">
      {stale}
      <Figures r={r} brand={brand} now={now} tz={tz} />
      <div className="kcm-r-cols">
        <FirstHours r={r} tz={tz} now={now} opens={opens} />
        <Next r={r} opens={opens} now={now} />
        <Links r={r} />
        <LeftOut r={r} />
      </div>
      <Who key={id} r={r} setup={setup} tz={tz} opens={opens} />
    </div>
  );
}

function Part({ title, note, action, children, area }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode; area?: string }) {
  const h = useId();
  return (
    <section className="kcm-r-part" aria-labelledby={h} data-area={area}>
      <header><h2 id={h}>{title}</h2>{action}</header>
      {note && <p className="kcm-r-note">{note}</p>}
      {children}
    </section>
  );
}

/* ------------------------------ the figures ------------------------------ */
function Figures({ r, brand, now, tz }: { r: Report; brand: Brand | null; now: Date; tz: string }) {
  const { totals: t, campaign: c } = r, about = aboutFigures(r, brand, now);
  return (
    <section className="kcm-r-top" aria-label="Results">
      <p className="kcm-r-going">{whereItIs(c, t, tz, now)}{c.status === "paused" && <> <CrmLink to={{ page: "campaigns", id: String(c.id) }}>See why, and what you can do</CrmLink></>}</p>
      <dl className="kcm-r-figs">
        {figures(t, brand).map((f) => (
          <div key={f.key} data-bad={f.bad || undefined}>
            <dt>{f.bad && <Icon name="alert" size={13} sw={2} />}{f.label}{f.key === "opened" && f.value !== "–" && <small>estimate</small>}{f.bad && <span className="sr-only"> (too many)</span>}</dt>
            <dd>{f.value}</dd>
            <dd className="kcm-r-of">{f.of}</dd>
          </div>
        ))}
      </dl>
      {about.length > 0 && <ul className="kcm-r-about">{about.map((x) => <li key={x}>{x}</li>)}</ul>}
    </section>
  );
}

/* ------------------------------ when ------------------------------ */
function FirstHours({ r, tz, now, opens }: { r: Report; tz: string; now: Date; opens: boolean }) {
  const [asTable, setAsTable] = useState(false);
  const h = useMemo(() => hoursOf(r, tz, now, opens), [r, tz, now, opens]);
  return (
    <Part title="The first 48 hours" area="hours" note={h.line ? "How many people opened or clicked for the first time, hour by hour." : undefined}
      action={h.line && <button type="button" className="kcm-r-link" onClick={() => setAsTable((x) => !x)}>{asTable ? "As a chart" : "As a table"}</button>}>
      {h.line ? <Chart data={h.data} chart="line" title="People who opened or clicked for the first time, by the hour" height={220} noun={["person", "people"]} asTable={asTable} />
        : h.some.length ? (
          <table className="kcm-r-table kcm-r-hours">
            <thead><tr><th scope="col">When</th>{opens && <th scope="col" className="kcm-r-n">Opened it</th>}<th scope="col" className="kcm-r-n">Clicked</th></tr></thead>
            <tbody>{h.some.map((x) => <tr key={x.key}><th scope="row">{x.label}</th>{opens && <td className="kcm-r-n">{num(x.opened)}</td>}<td className="kcm-r-n">{num(x.clicked)}</td></tr>)}</tbody>
          </table>
        ) : <p className="kcm-r-none">{r.totals.clicked || (opens && r.totals.opened) ? "Nobody did anything in the first 48 hours. What’s counted above came later."
          : <>{opens ? "Nobody has opened or clicked yet." : "Nobody has clicked yet."} {now.getTime() - (Date.parse(r.campaign.startedAt ?? "") || 0) < DAY ? "Most people look within a day." : ""}</>}</p>}
    </Part>
  );
}

/* ------------------------------ what next ------------------------------ */
function Next({ r, opens, now }: { r: Report; opens: boolean; now: Date }) {
  const crm = useCrm(), toast = useToast();
  const [busy, setBusy] = useState<"not_clicked" | "not_opened" | null>(null);
  const c = r.campaign, t = r.totals, says = advice(r, now), over = c.status === "sent" || c.status === "cancelled";
  const early = over && now.getTime() - (Date.parse(c.finishedAt ?? "") || 0) < DAY;
  const again = async (which: "not_clicked" | "not_opened") => {
    setBusy(which);
    try {
      const made = await crm.backend.mktSaveCampaign(null, againFor(c, which), null);
      toast.success(which === "not_opened" ? "Here’s the draft. Try another subject: it’s all they saw of the last one." : "Here’s the draft. Change what you like before you send it.");
      go({ page: "campaigns", id: String(made.id) });
    } catch (e) { toast.error(errorText(e, "The draft wasn’t made. Try again.")); setBusy(null); }
  };
  const ways = ([...(r.links.length ? ["not_clicked"] : []), ...(opens ? ["not_opened"] : [])] as ("not_clicked" | "not_opened")[]).filter((w) => atMostAgain(t, w) > 0);
  const offer = over && !!c.brandId && ways.length > 0;
  if (!offer && !says.length && over) return null;
  return (
    <Part title="What next" area="next">
      {says.map((a) => <p key={a.text} className="kcm-r-advice" data-tone={a.tone}>{a.tone === "warn" && <Icon name="alert" size={14} sw={1.75} />}<span>{a.text}</span></p>)}
      {offer ? (
        <div className="kcm-r-again">
          <p>Send it again to those who missed it. This makes a draft for them, and nothing goes out until you send it.</p>
          {ways.map((w) => (
            <div key={w}>
              <Button icon="send" loading={busy === w} disabled={!!busy && busy !== w} onClick={() => void again(w)}>{w === "not_clicked" ? "To people who didn’t click" : "To people who didn’t open"}</Button>
              <span>up to {people(atMostAgain(t, w))}</span>
            </div>
          ))}
          <p>{early ? "It’s still early: most people who’ll click do it within a day." : ways.includes("not_opened") ? "Some of those who “didn’t open” did, in an app that never says so." : ""}</p>
        </div>
      ) : !over && <p className="kcm-r-none">Once everybody has had it, you can send it again to the people who didn’t open or click.</p>}
    </Part>
  );
}

/* ------------------------------ what they pressed ------------------------------ */
function Links({ r }: { r: Report }) {
  const links = [...r.links].sort((a, b) => b.people - a.people || b.clicks - a.clicks || a.n - b.n), most = Math.max(1, ...links.map((l) => l.people)), [all, setAll] = useState(false);
  const shown = all ? links : links.slice(0, 10);
  return (
    <Part title="Links" area="links" note={links.length && r.totals.clicked ? `${people(r.totals.clicked)} pressed something, ${r.totals.clicks > r.totals.clicked ? `${num(r.totals.clicks)} times in all` : r.totals.clicked === 1 ? "once" : "once each"}.` : undefined}>
      {!links.length ? <p className="kcm-r-none">There’s no link in this email.</p> : (
        <table className="kcm-r-table kcm-r-links">
          <thead><tr><th scope="col">Link</th><th scope="col" className="kcm-r-n">People</th><th scope="col" className="kcm-r-n">Of those who clicked</th><th scope="col" className="kcm-r-n">Clicks</th></tr></thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.n}>
                <th scope="row">
                  {canOpen(l.url) ? <a href={l.url} target="_blank" rel="noopener noreferrer" title={l.url}>{plainAddress(l.url)}</a> : <span title={l.url}>{plainAddress(l.url)}</span>}
                  {l.offAt && <small>Turned off by Kanbo</small>}
                  <i aria-hidden="true" style={{ width: `${(l.people / most) * 100}%` }} data-none={!l.people || undefined} />
                </th>
                <td className="kcm-r-n" data-th="people">{num(l.people)}</td>
                <td className="kcm-r-n" data-th="of those who clicked">{percent(r.totals.clicked ? Math.min(1, l.people / r.totals.clicked) : null)}</td>
                <td className="kcm-r-n" data-th={l.clicks === 1 ? "click" : "clicks"}>{num(l.clicks)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {links.length > shown.length && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show {num(links.length - shown.length)} more</Button>}
    </Part>
  );
}

/* ------------------------------ who never got it ------------------------------ */
function LeftOut({ r }: { r: Report }) {
  const lines = (Object.entries(r.out) as [keyof Report["out"], number][]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]), c = r.campaign;
  const all = lines.reduce((n, [, x]) => n + x, 0), capped = c.most !== null && r.totals.people >= c.most;
  return (
    <Part title="Left out, and why" area="out">
      {lines.length ? <ul className="kcm-r-out">{lines.map(([why, n]) => <li key={why}>{why === "cancelled" ? `${people(n)} ${n === 1 ? "was" : "were"} still to come when it was stopped` : leftOutWords(why, n)}</li>)}</ul>
        : <p className="kcm-r-none">Nobody: everybody it was for could get it.</p>}
      {capped && <p className="kcm-r-note">It was set to go to {people(c.most!)} at most, so there may be more who could have had it.</p>}
      {all > 0 && r.out.never_agreed ? <p className="kcm-r-note">Somebody who hasn’t agreed is never sent anything, whichever list they’re in.</p> : null}
    </Part>
  );
}

/* ------------------------------ who did what ------------------------------ */
function Who({ r, setup, tz, opens }: { r: Report; setup: CampaignSetup; tz: string; opens: boolean }) {
  const crm = useCrm(), toast = useToast(), h = useId(), id = r.campaign.id;
  const list = groups(r.totals, opens, r.links.length > 0), [what, setWhat] = useState<ReportWhat>(() => (r.totals.clicked ? "clicked" : "sent"));
  const g = list.find((x) => x.what === what) ?? list[0]!;
  const [got, setGot] = useState<{ what: ReportWhat; rows: ReportPerson[]; more: boolean; of: number | null } | null>(null);
  const [error, setError] = useWrong(null, "That didn’t load. Try again."), [busy, setBusy] = useState(false), [saving, setSaving] = useState<number | null>(null);
  const run = useRef(0), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; run.current++; }; }, []);
  const backend = useRef(crm.backend), count = useRef(g.n);
  backend.current = crm.backend; count.current = g.n;
  const read = useCallback(async (w: ReportWhat, had: ReportPerson[]) => {
    const me = ++run.current, of = count.current;
    setBusy(true); setError(null);
    try {
      const rows = await backend.current.mktReportPeople(id, w, had.length ? had[had.length - 1]!.contactId : null, PAGE);
      if (me === run.current) { setGot({ what: w, rows: [...had, ...rows], more: rows.length >= PAGE, of }); setBusy(false); }
    } catch (e) { if (me === run.current) { setError(errorText(e, "The list didn’t load.")); setBusy(false); } }
  }, [id]);
  useEffect(() => { void read(g.what, []); }, [g.what, read]);
  const mine = got?.what === g.what ? got : null, fresh = mine && g.n !== null && mine.of !== null && g.n !== mine.of;
  // the demo's figures are for thousands of people and it only keeps some hundreds of them; anywhere else this should never be, and then it's better said than hidden
  const short = mine && !mine.more && !fresh && mine.of !== null && mine.rows.length < mine.of ? `${num(mine.rows.length)} of these ${num(mine.of)} ${mine.rows.length === 1 ? "is" : "are"} listed${isSupabaseConfigured ? "" : ": the demo keeps only some of the people"}.` : null;

  const save = async () => {
    const all: ReportPerson[] = [];
    setSaving(0);
    try {
      // until a page comes back empty: a server that hands out fewer at a time must never make a short list look whole
      for (let after: number | null = null; ;) {
        const part: ReportPerson[] = await crm.backend.mktReportPeople(id, g.what, after, AT_ONCE);
        if (!here.current) return;
        if (!part.length) break;
        for (const p of part) all.push(p);
        after = part[part.length - 1]!.contactId;
        setSaving(all.length);
      }
      const { rows, gone } = csvRows(g, all, tz);
      downloadCsv(rows, `${r.campaign.name}, ${g.who}`);
      toast.success(`${people(all.length - gone)} downloaded.${gone ? ` ${people(gone)} ${gone === 1 ? "has" : "have"} been removed since, so ${gone === 1 ? "isn’t" : "aren’t"} in it.` : ""}`);
    } catch (e) { if (here.current) toast.error(errorText(e, "The list wasn’t downloaded. Try again.")); } finally { if (here.current) setSaving(null); }
  };
  return (
    <section className="kcm-r-part" aria-labelledby={h}>
      <header>
        <h2 id={h}>Who did what</h2>
        {setup.can !== "write" && <Button size="sm" loading={saving !== null} disabled={!mine?.rows.length} onClick={() => void save()}>{saving ? `Got ${num(saving)} so far` : "Download this list"}</Button>}
      </header>
      <div className="kcm-r-chips" role="group" aria-label="Which people">
        {list.map((x) => <button key={x.what} type="button" className="kcm-r-chip" aria-pressed={x.what === g.what} onClick={() => setWhat(x.what)}>{x.label}{x.n !== null && <b>{num(x.n)}</b>}</button>)}
      </div>
      {error && <p className="kcm-r-stale" role="alert"><Icon name="alert" size={14} sw={1.75} /><span>{error}</span> <button type="button" className="kcm-r-link" onClick={() => void read(g.what, mine?.rows ?? [])}>Try again</button></p>}
      {!mine ? !error && <Skeleton rows={5} label="Loading the list" />
        : !mine.rows.length ? <p className="kcm-r-none">{short ?? nobody(g, r)}</p> : (
          <div className="kcm-r-list" aria-busy={busy || undefined}>
            {fresh && <p className="kcm-r-note">There’s been more since this list was read. <button type="button" className="kcm-r-link" onClick={() => void read(g.what, [])}>Show the latest</button></p>}
            <People g={g} rows={mine.rows} tz={tz} />
            {mine.more && (g.n === null || mine.rows.length < g.n) && <Button size="sm" variant="ghost" loading={busy} onClick={() => void read(g.what, mine.rows)}>Show more</Button>}
            {short && <p className="kcm-r-note">{short}</p>}
          </div>
        )}
      {setup.can === "write" && <p className="kcm-r-note">Somebody who may send can download these lists.</p>}
    </section>
  );
}
const nobody = (g: Group, r: Report): string => {
  switch (g.what) {
    case "clicked": return "Nobody has clicked yet.";
    case "opened": return "Nobody has opened it yet, as far as we can tell.";
    case "not_clicked": case "not_opened": return r.totals.sent ? "Nobody: everybody it reached did." : "Nobody has had it yet.";
    case "unsubscribed": return "Nobody has unsubscribed.";
    case "bounced": return "Nobody: it reached everyone it was sent to.";
    case "complained": return "Nobody has reported it as spam.";
    case "sent": return "Nobody has had it yet.";
    default: return "Nobody.";
  }
};

/** Two people's times are compared with each other here, so it's the day and the clock, never "2 weeks ago". */
const SHORT = { day: "numeric", month: "short" } as const;
function People({ g, rows, tz }: { g: Group; rows: ReportPerson[]; tz: string }) {
  return (
    <table className="kcm-r-table kcm-r-people">
      <caption className="sr-only">People {g.who}</caption>
      <thead><tr><th scope="col">Person</th><th scope="col">Email</th>{g.detail && <th scope="col">{g.detail}</th>}<th scope="col">When</th></tr></thead>
      <tbody>
        {rows.map((p) => {
          const name = nameOf(p), why = reasonOf(g.what, p.detail);
          return (
            <tr key={p.contactId} data-gone={!p.email || undefined}>
              <th scope="row">{p.email ? <CrmLink to={{ page: "campaigns", tab: "contacts", id: String(p.contactId) }}>{name || p.email}</CrmLink> : "Somebody who’s been removed"}</th>
              <td className="kcm-r-mail">{p.email && name ? p.email : ""}</td>
              {g.detail && <td className="kcm-r-why" data-whole={g.what !== "clicked" || undefined} title={detailWords(g.what, p.detail)}>{why.words}{why.own && <small> {why.own}</small>}</td>}
              <td className="kcm-r-when" title={p.at ? fullTime(p.at, tz) : undefined}>{p.at ? `${dayText(p.at, tz, SHORT)}, ${localTime(p.at, tz)}` : ""}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
