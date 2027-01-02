/* ============================================================
   KANBO CRM — Campaigns: From, To, Subject, Design, When. Each line has
   its answer and a tick, or what it still needs, and opens to where it's
   changed. Nothing here shouts: what's missing in a new campaign is a
   thing to do, not a mistake.
   ============================================================ */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { allFields } from "../../../../supabase/functions/_shared/campaigns/fields";
import type { AudiencePick, Brand, CampaignSetup, CountAnswer, Problem } from "../../../../supabase/functions/_shared/campaigns/types";
import { people } from "../../../../supabase/functions/_shared/campaigns/words";
import { useCrm, useWrong } from "../../data/store";
import { TokenField } from "../../kit";
import { go } from "../../router";
import { errorText } from "../email/lib";
import { Button, Icon } from "../email/ui";
import { AudienceField } from "./AudienceField";
import { asRead, brandOf, countable, domainOf, exactWhen, forWords, liveBrands } from "./campaignModel";
import { fromOf } from "./mailFile";
import { Mark, Problems } from "./SendDialog";
import type { CampaignDraft } from "./useCampaign";
import { WhenField } from "./WhenField";

export type RowId = "from" | "to" | "subject" | "design" | "when";

/** How many would get it, for the line while it's closed and for the checks: the question the open one asks too. */
export function useCount(brandId: number | null, audience: AudiencePick, setup: CampaignSetup, /** the open field counts by itself, and says so here */ off: boolean) {
  const { backend } = useCrm();
  const ask = brandId !== null && countable(audience, setup) ? JSON.stringify([brandId, audience, setup.contacts]) : null;
  const [got, setGot] = useWrong<{ ask: string | null; count: CountAnswer | null; error: string | null }>({ ask: null, count: null, error: null }, "We couldn’t count them."), [n, setN] = useState(0);
  const known = got.ask === ask && (got.count || got.error), now = useRef(ask); now.current = ask;
  useEffect(() => {
    if (!ask || off || known) return;
    let on = true;
    const t = window.setTimeout(() => {
      backend.mktCount(brandId!, audience).then((count) => { if (on) setGot({ ask, count, error: null }); }, (e) => { if (on) setGot({ ask, count: null, error: errorText(e, "We couldn’t count them.") }); });
    }, 300);
    return () => { on = false; window.clearTimeout(t); };
  }, [ask, off, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const tell = useCallback((count: CountAnswer | null) => { if (count) setGot({ ask: now.current, count, error: null }); }, []);
  return { asked: ask !== null, count: got.ask === ask ? got.count : null, error: got.ask === ask ? got.error : null, again: () => { setGot({ ask: null, count: null, error: null }); setN((x) => x + 1); }, tell };
}
export type Counted = ReturnType<typeof useCount>;

/** What an email made of code is, to somebody who may never have seen its code. */
const madeAs = (html: string): string => { const from = fromOf(html); return from ? `“${from.title}”, ${from.by === "canva" || from.id ? "made in Canva" : "from a file"}` : "HTML that was pasted in"; };

interface Props {
  draft: CampaignDraft; setup: CampaignSetup; template: boolean; readOnly?: boolean; problems: Problem[]; counted: Counted;
  when: string | null; onWhen(iso: string | null): void; tz: string; now: Date;
  open: RowId | null; onOpen(id: RowId | null): void; onJump(p: Problem): void;
  /** on a phone the email isn't beside this: here's the way to it */ onDesign?(): void;
}
export function Checklist({ draft, setup, template, readOnly, problems, counted, when, onWhen, tz, now, open, onOpen, onJump, onDesign }: Props) {
  const w = draft.work, brand = brandOf(setup, w.brandId), of = (id: RowId) => problems.filter((p) => p.part === id);
  const own = useMemo(() => setup.fields.map((f) => ({ token: f.key, label: f.label })), [setup.fields]);
  const tokens = useMemo(() => allFields(setup.fields).slice(0, 3).map((f) => ({ token: f.key, label: f.label })).concat(own), [setup.fields, own]);
  const read = (s: string) => asRead(s, setup.fields);
  const get = counted.count ? Math.min(counted.count.get, w.most ?? Infinity) : null;
  const row = (id: RowId, name: string, answer: ReactNode, extra: ReactNode, body: ReactNode, act?: ReactNode) => <Row key={id} {...{ id, name, answer, extra, onOpen, body, act }} open={open === id} problems={of(id)} optional={template && id === "from"} />;
  return (
    <div className="kcm-check">
      {row("from", "From", brand && (brand.fromName || brand.name), brand?.fromEmail, <From {...{ draft, setup, brand, readOnly }} told={of("from").length > 0} />)}
      {!template && row("to", "To", w.audience.include.length > 0 && forWords(w.audience, setup), get !== null ? people(get) : counted.error ?? (counted.asked ? "Counting…" : null),
        <AudienceField value={w.audience} most={w.most} brandId={w.brandId} setup={setup} readOnly={readOnly} onCount={counted.tell} onChange={(audience) => draft.put({ audience }, "choosing who it’s for")} onMost={(most) => draft.put({ most }, "choosing how many get it", "most")} />,
        counted.error && <button type="button" className="kcm-link" onClick={counted.again}>Count them again</button>)}
      {row("subject", "Subject", read(w.subject), read(w.preview), (
        <div className="kcm-form">
          <div className="kcm-stack"><span className="kcm-label">Subject</span><TokenField label="Subject" value={w.subject} tokens={tokens} disabled={readOnly} placeholder="What’s in it for them?" onChange={(subject) => draft.put({ subject: line(subject) }, "changing the subject", "subject")} /><Long n={read(w.subject).length} /></div>
          <div className="kcm-stack"><span className="kcm-label">Preview text</span><TokenField label="Preview text" value={w.preview} tokens={tokens} disabled={readOnly} placeholder="A few more words, shown after the subject" onChange={(preview) => draft.put({ preview: line(preview) }, "changing the preview text", "preview")} /><p className="kcm-hint">{w.preview.trim() ? "Shown after the subject in most inboxes." : "Left empty, inboxes show the first words of the email instead."}</p></div>
          <Inbox brand={brand} subject={read(w.subject)} preview={read(w.preview)} />
        </div>
      ))}
      {row("design", "Design", w.html !== null ? !!w.html.trim() && madeAs(w.html) : w.design?.blocks.length ? `${w.design.blocks.length} ${w.design.blocks.length === 1 ? "block" : "blocks"}` : false, null, (
        <div className="kcm-form">
          {onDesign ? <Button onClick={onDesign} icon="pen">{w.design?.blocks.length || w.html ? "Open the email" : "Make the email"}</Button> : !of("design").length && <p className="kcm-hint">{w.html === null ? "Press anything in the email to change it." : fromOf(w.html) ? "Its words are changed where it was made. Then bring it in again, beside this." : "Change it in the code, beside this."}</p>}
          {of("design").length > 0 && <Problems list={of("design")} onJump={onJump} here={!onDesign} />}
        </div>
      ))}
      {!template && row("when", "When", when ? exactWhen(when, tz, now) : "As soon as you press Send", null, <div className="kcm-form"><WhenField value={when} onChange={onWhen} tz={tz} now={now} /><p className="kcm-hint">Nothing goes until you’ve pressed Send and seen who gets it.</p></div>)}
    </div>
  );
}
/** a subject is one line, however it was pasted */
const line = (s: string) => s.replace(/[\r\n\t]+/g, " ");
const Long = ({ n }: { n: number }) => <p className="kcm-hint">{n === 0 ? "A few plain words work best." : n > 60 ? `${n} letters. Many inboxes cut it at about 60, and phones at about 40.` : `${n} ${n === 1 ? "letter" : "letters"}. Phones show about the first 40.`}</p>;

function Row({ id, name, answer, extra, body, act, open, onOpen, problems, optional }: { id: RowId; name: string; answer: ReactNode; extra: ReactNode; body: ReactNode; /** something to press while it's closed */ act?: ReactNode; open: boolean; onOpen(id: RowId | null): void; problems: Problem[]; optional?: boolean }) {
  const uid = useId(), stop = problems.find((p) => p.level === "stop"), warn = problems.find((p) => p.level === "warn"), more = problems.filter((p) => p.level === "stop").length - 1;
  const state = stop || !answer ? (optional && !answer ? "none" : "todo") : warn ? "warn" : "done";
  // (open, and nothing there yet: what's open is the question itself)
  const told = id === "design" ? [] : answer ? problems : problems.filter((p) => p.level !== "stop");
  // with something wrong, the line says that; what's there already is in the line above it
  const says = stop && answer ? <>{answer}<em>{stop.message}{more > 0 && ` And ${more} more.`}</em></> : stop ? <em>{stop.message}</em> : answer ? <>{answer}{warn ? <em>{warn.message}</em> : extra && <i>{extra}</i>}</> : <em>{TODO[id]}</em>;
  return (
    <section className="kcm-row" data-state={state} data-open={open || undefined}>
      <h2><button type="button" id={`${uid}-h`} aria-expanded={open} aria-controls={open ? `${uid}-b` : undefined} data-row={id} onClick={() => onOpen(open ? null : id)}>
        <span className="kcm-mark" aria-hidden="true">{state === "done" ? <Icon name="check" size={12} sw={2.5} /> : state === "warn" ? <Icon name="alert" size={12} sw={2} /> : null}</span>
        <span className="kcm-row-in"><b>{name}<span className="sr-only">{state === "done" ? ", done" : state === "warn" ? ", worth a look" : state === "todo" ? ", still to do" : ""}</span></b>{!open && <span className="kcm-row-says">{says}</span>}</span>
        <Icon name="chevronDown" size={14} sw={1.75} />
      </button></h2>
      {!open && act && <p className="kcm-row-act">{act}</p>}
      {open && <div id={`${uid}-b`} role="region" aria-labelledby={`${uid}-h`} className="kcm-row-body">{body}{told.length > 0 && <ul className="kcm-problems kcm-row-why">{told.map((p, i) => <li key={i} data-level={p.level}><Mark level={p.level} /><span>{p.message}</span></li>)}</ul>}</div>}
    </section>
  );
}
const TODO: Record<RowId, string> = { from: "Choose who it’s from", to: "Choose who it’s for", subject: "Write a subject", design: "Make the email", when: "Choose when it goes" };

/* ------------------------------ who it's from ------------------------------ */
function From({ draft, setup, brand, readOnly, told }: { draft: CampaignDraft; setup: CampaignSetup; brand: Brand | null; readOnly?: boolean; /** what's wrong with the chosen one is listed below */ told: boolean }) {
  const id = useId(), admin = setup.can === "admin", live = liveBrands(setup), all = brand?.archivedAt ? [brand, ...live] : live;
  const wrong = (b: Brand): string | null => b.archivedAt ? "This brand has been archived" : !b.fromEmail ? "It has no address to send from yet" : domainOf(setup, b)?.state !== "ready" ? "Its domain isn’t ready to send from yet" : !b.noesIn ? "The people who’ve unsubscribed from it aren’t in yet" : null;
  const settle = (b?: Brand) => go({ page: "campaigns", tab: "settings", ...(b ? { id: String(b.id) } : {}) });
  if (!all.length) return <div className="kcm-form"><p className="kcm-say">A brand is who your email is from: its name, its look and its address. There isn’t one yet.</p>{admin ? <Button onClick={() => settle()}>Set one up</Button> : <p className="kcm-hint">An owner or admin sets one up, in Settings.</p>}</div>;
  return (
    <div className="kcm-form">
      <div role="radiogroup" aria-label="Who it’s from" className="kcm-when">
        {all.map((b) => { const bad = told && b.id === brand?.id ? null : wrong(b); return <label key={b.id} className="kcm-pickone"><input type="radio" name={id} checked={b.id === brand?.id} disabled={readOnly || !!b.archivedAt} onChange={() => draft.put({ brandId: b.id }, "changing who it’s from")} /><span><b>{b.name}</b><span>{[b.fromName, b.fromEmail].filter(Boolean).join(", ") || "Not set up yet"}</span>{bad && <em>{bad}</em>}</span></label>; })}
      </div>
      {brand && <p className="kcm-hint">{brand.replyTo && brand.replyTo !== brand.fromEmail ? `Replies go to ${brand.replyTo}. ` : ""}The logo, colours and the lines at the bottom come from the brand. {admin && <button type="button" className="kcm-link" onClick={() => settle(brand)}>Change them</button>}</p>}
    </div>
  );
}

/** How it looks among other emails, before it's opened. */
function Inbox({ brand, subject, preview }: { brand: Brand | null; subject: string; preview: string }) {
  const from = brand?.fromName || brand?.name || "Nobody yet";
  return (
    <div className="kcm-inbox" role="img" aria-label={`In an inbox: from ${from}. ${subject || "No subject"}. ${preview}`}>
      <span className="kcm-inbox-face">{from.trim().charAt(0).toUpperCase()}</span>
      <span><b>{from}</b><span data-none={subject ? undefined : ""}>{subject || "No subject yet"}</span>{preview && <em>{preview}</em>}</span>
      <i>09:00</i>
    </div>
  );
}
