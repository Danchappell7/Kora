/* ============================================================
   KANBO CRM — Campaigns: who gets a campaign. Send to, leave out, at
   most, and the exact number with who's left out and why. The number
   comes from the same question the sending asks, so it's always about a
   brand, and one that's out of date is never shown as the number.
   ============================================================ */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { pickProblem } from "../../../../supabase/functions/_shared/campaigns/rules";
import type { Audience, AudiencePick, CampaignSetup, CountAnswer, LeftOut, Picked, Rules } from "../../../../supabase/functions/_shared/campaigns/types";
import { leftOutWords, num, people } from "../../../../supabase/functions/_shared/campaigns/words";
import { Icon } from "../../../components/primitives";
import { useCrm } from "../../data/store";
import { PickList, Pop, type PickItem } from "../../kit";
import { NO_RULES, RulesSheet, aboutCampaign, rulesSentence, useLate, useSentCampaigns, useStay } from "./Rules";
import { useSetup } from "./useSetup";
import "./people.css";

export interface AudienceFieldProps { value: AudiencePick; onChange(v: AudiencePick): void; most: number | null; onMost(n: number | null): void; brandId: number | null; setup: CampaignSetup; readOnly?: boolean; /** the count as it changes; null while it's being worked out */ onCount?(c: CountAnswer | null): void }

const REASONS: LeftOut[] = ["unsubscribed", "never_agreed", "bounced", "complained", "blocked", "moved"];
type Known = Pick<Audience, "id" | "name" | "kind" | "people">;
const isEveryone = (p: Picked): p is { everyone: true } => "everyone" in p;
const isAudience = (p: Picked): p is { audience: number } => "audience" in p;
const isRules = (p: Picked): p is { rules: Rules; name?: string } => "rules" in p;

/** Who gets a campaign: send to, leave out, at most, and the exact number. */
export function AudienceField({ value, onChange, most, onMost, brandId, setup, readOnly, onCount }: AudienceFieldProps): JSX.Element {
  const crm = useCrm(), h = useId(), stay = useStay<HTMLDivElement>();
  // one made here a moment ago is known at once, not only when the page has read them all again
  const [made, setMade] = useState<Known[]>([]);
  useEffect(() => { setMade((m) => (m.length ? m.filter((x) => !setup.audiences.some((a) => a.id === x.id)) : m)); }, [setup.audiences]);
  const audiences = useMemo<Known[]>(() => [...setup.audiences, ...made.filter((x) => !setup.audiences.some((a) => a.id === x.id))], [setup.audiences, made]);
  const picks = [...value.include, ...value.exclude];
  const gone = picks.some((p) => isAudience(p) && !audiences.some((a) => a.id === p.audience));
  // the rules themselves are only looked at when somebody has made some: an audience's own were finished when it was saved
  const problem = gone ? "An audience you chose isn’t here any more. Take it out to see how many will get it." : picks.some(isRules) ? pickProblem(value, { fields: setup.fields, audiences }) : null;
  const brand = setup.brands.find((b) => b.id === brandId), nobody = !value.include.length;
  // counted again when the people here change too: a file somebody is bringing in while this is open
  const late = useLate<CountAnswer>(nobody || problem || !brand ? null : JSON.stringify([brand.id, value, setup.contacts]), () => crm.backend.mktCount(brand!.id, value));
  const tell = useRef(onCount), now = late.fresh ? late.data : null;
  tell.current = onCount;
  useEffect(() => { tell.current?.(now); }, [now]);

  return (
    <div className="kcm-p-aud" role="group" aria-label="Who it goes to">
      <Row id={`${h}-to`} label="Send to"><Picks labelId={`${h}-to`} value={value.include} other={value.exclude} {...{ setup, audiences, readOnly }} onMade={(a) => setMade((m) => [...m, a])} everyone empty="Choose people" more="Add more" onChange={(include) => onChange({ ...value, include })} /></Row>
      {(!readOnly || value.exclude.length > 0) && <Row id={`${h}-out`} label="Leave out"><Picks labelId={`${h}-out`} value={value.exclude} other={value.include} {...{ setup, audiences, readOnly }} onMade={(a) => setMade((m) => [...m, a])} empty="Leave somebody out" more="Add more" onChange={(exclude) => onChange({ ...value, exclude })} /></Row>}
      {(!readOnly || most !== null) && <Row id={`${h}-most`} label="At most" control={`${h}-most-in`}><Most id={`${h}-most-in`} value={most} onChange={onMost} readOnly={readOnly} /></Row>}
      <div {...stay} tabIndex={-1} className="kcm-p-count" role="status" aria-atomic="true" aria-busy={late.working || undefined} data-old={late.working && late.data ? "" : undefined}>
        {nobody ? <p className="kcm-p-count-none">Nobody yet. Choose who it’s for.</p>
          : problem ? <p className="kcm-p-count-none" data-bad="">{problem}</p>
            : !brand ? <p className="kcm-p-count-none">Choose the brand it’s from to see how many will get it.</p>
              : late.error ? <p className="kcm-p-count-none" data-bad="">We couldn’t count them. {late.error} <button type="button" className="kck-link" onClick={late.again}>Try again</button></p>
                : late.data ? <Count key={late.turn} c={late.data} most={most} />
                  : <p className="kcm-p-count-none">Counting…</p>}
      </div>
    </div>
  );
}

/** New each time there's an answer (its key), so that a screen reader says the number even when it's the same one again. */
function Count({ c, most }: { c: CountAnswer; most: number | null }) {
  const get = most === null ? c.get : Math.min(most, c.get), out = REASONS.filter((w) => c.out[w]);
  return (
    <>
      <p className="kcm-p-count-n"><strong>{get ? num(get) : "Nobody"}</strong> {get === 1 ? "person will get it" : get ? "people will get it" : "will get it"}</p>
      {get < c.get && <p className="kcm-p-count-of">Out of {people(c.get)} who could. The ones who opened or clicked most lately come first.</p>}
      {out.length > 0 && <><p className="kck-sr">Left out:</p><ul className="kcm-p-count-out">{out.map((w) => <li key={w}>{leftOutWords(w, c.out[w]!)}</li>)}</ul></>}
    </>
  );
}

function Row({ id, label, control, children }: { id: string; label: string; control?: string; children: ReactNode }) {
  return <div className="kcm-p-aud-row">{control ? <label id={id} htmlFor={control} className="kcm-p-aud-label">{label}</label> : <span id={id} className="kcm-p-aud-label">{label}</span>}<div className="kcm-p-aud-in">{children}</div></div>;
}

/* ------------------------------ the people chosen ------------------------------ */
function Picks({ labelId, value, other, onChange, setup, audiences, onMade, readOnly, everyone, empty, more }: { labelId: string; value: Picked[]; /** what's chosen in the other row */ other: Picked[]; onChange(v: Picked[]): void; setup: CampaignSetup; audiences: Known[]; onMade(a: Known): void; readOnly?: boolean; everyone?: boolean; empty: string; more: string }) {
  const crm = useCrm(), { reload } = useSetup();
  const [open, setOpen] = useState(false), [rules, setRules] = useState<{ at: number; start: Rules } | null>(null);
  const btn = useRef<HTMLButtonElement>(null), box = useRef<HTMLUListElement>(null);
  const { campaigns } = useSentCampaigns(value.some((p) => isRules(p) && aboutCampaign(p.rules)));
  const known = { fields: setup.fields, campaigns }, find = (p: { audience: number }) => audiences.find((a) => a.id === p.audience);
  const take = (i: number) => { onChange(value.filter((_, k) => k !== i)); window.setTimeout(() => (box.current?.querySelectorAll<HTMLElement>("[data-out]")[Math.min(i, value.length - 2)] ?? btn.current)?.focus({ preventScroll: true }), 0); };
  // everybody and somebody is everybody: choosing one takes the place of the other
  const toggle = (id: string) => {
    if (id === "everyone") { onChange(value.some(isEveryone) ? [] : [{ everyone: true }]); setOpen(false); return; }
    const n = Number(id), at = value.findIndex((p) => isAudience(p) && p.audience === n);
    onChange(at >= 0 ? value.filter((_, k) => k !== at) : [...value.filter((p) => !isEveryone(p)), { audience: n }]);
  };
  const items = useMemo<PickItem[]>(() => [
    ...(everyone ? [{ id: "everyone", label: "Everyone", keywords: "all everybody", on: value.some(isEveryone), lead: <Icon name="users" size={14} sw={1.75} />, meta: num(setup.contacts) }] : []),
    ...audiences.map((a) => ({ id: String(a.id), label: a.name, group: "Audiences", on: value.some((p) => isAudience(p) && p.audience === a.id), lead: <Icon name={a.kind === "list" ? "list" : "filter"} size={14} sw={1.75} />, meta: a.people === null ? undefined : num(a.people), disabled: other.some((p) => isAudience(p) && p.audience === a.id) })),
    { id: "rules", label: "People who match rules…", group: "Or", always: true, lead: <Icon name="sliders" size={14} sw={1.75} /> },
  ], [everyone, value, other, audiences, setup.contacts]);
  const name = (p: Picked) => isEveryone(p) ? "Everyone" : isAudience(p) ? find(p)?.name ?? "An audience that isn’t here any more" : p.name ?? rulesSentence(p.rules, known);
  return (
    <>
      {value.length > 0 && (
        <ul ref={box} className="kcm-p-picks" aria-labelledby={labelId}>
          {value.map((p, i) => {
            const words = name(p), lost = isAudience(p) && !find(p);
            return (
              <li key={i} className="kcm-p-pick" data-bad={lost ? "" : undefined}>
                <Icon name={isEveryone(p) ? "users" : isRules(p) ? "sliders" : find(p)?.kind === "rules" ? "filter" : "list"} size={14} sw={1.75} />
                {isRules(p) && !readOnly ? <button type="button" className="kcm-p-pick-name" title={words} aria-label={`${words}. Change the rules`} onClick={() => setRules({ at: i, start: p.rules })}>{words}</button> : <span className="kcm-p-pick-name" title={words}>{words}</span>}
                {!readOnly && <button type="button" data-out="" className="kcm-p-pick-x" aria-label={`Take out ${words}`} title="Take out" onClick={() => take(i)}><Icon name="x" size={12} sw={1.75} /></button>}
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && <button ref={btn} type="button" className="kck-add kcm-p-pick-add" aria-haspopup="dialog" aria-expanded={open} aria-describedby={labelId} onClick={() => setOpen(true)}><Icon name="plus" size={14} sw={1.75} />{value.length ? more : empty}</button>}
      {readOnly && !value.length && <span className="kck-quiet">Nobody</span>}
      <Pop open={open} anchorRef={btn} onClose={() => setOpen(false)} label={everyone ? "Send to" : "Leave out"} width={300}>
        <PickList multi label={everyone ? "Send to" : "Leave out"} placeholder="Search audiences" searchable={items.length > 9} items={items} onTab={() => setOpen(false)} onSubmit={() => setOpen(false)}
          footer={audiences.length ? undefined : <p className="kcm-p-tip">Audiences you make are listed here too.</p>}
          onPick={(p) => { if (p.id === "rules") { setOpen(false); setRules({ at: -1, start: NO_RULES }); } else toggle(p.id); }} />
      </Pop>
      <RulesSheet open={!!rules} title={everyone ? "Send to people who match" : "Leave out people who match"} start={rules?.start ?? NO_RULES} fields={setup.fields} keep={rules?.at === -1} go={rules?.at === -1 ? "Use these rules" : "Save the rules"} onClose={() => setRules(null)}
        onDone={async (r, name_) => {
          let made: Picked = { rules: r };
          if (name_) { const id = await crm.backend.mktSaveAudience({ name: name_, kind: "rules", rules: r }); onMade({ id, name: name_, kind: "rules", people: null }); made = { audience: id }; reload(); }
          onChange(rules!.at >= 0 ? value.map((p, k) => (k === rules!.at ? made : p)) : [...value.filter((p) => !isEveryone(p)), made]);
          setRules(null);
        }} />
    </>
  );
}

/* ------------------------------ at most ------------------------------ */
function Most({ id, value, onChange, readOnly }: { id: string; value: number | null; onChange(n: number | null): void; readOnly?: boolean }) {
  const [text, setText] = useState(value === null ? "" : num(value)), [bad, setBad] = useState(false), sent = useRef(value);
  if (value !== sent.current) { sent.current = value; setText(value === null ? "" : num(value)); setBad(false); }      // changed from outside: that one counts
  if (readOnly) return <span>{value === null ? "No limit" : people(value)}</span>;
  // (a dot between thousands is how some people write them; anywhere else it isn't a whole number)
  const read = (t: string): number | null | undefined => { const s = t.replace(/[\s,’']/g, "").replace(/\.(?=\d{3}(\D|$))/g, ""); return s === "" ? null : /^\d{1,9}$/.test(s) && Number(s) > 0 ? Number(s) : undefined; };
  const put = (t: string) => { const n = read(t); setBad(n === undefined); if (n !== undefined && n !== sent.current) { sent.current = n; onChange(n); } return n; };
  return (
    <>
      <span className="kcm-p-most">
        <input id={id} className="kfield" data-size="sm" inputMode="numeric" autoComplete="off" placeholder="No limit" value={text} aria-invalid={bad || undefined} aria-describedby={`${id}-n`}
          onChange={(e) => { setText(e.target.value); const n = read(e.target.value); if (n === undefined) setBad(true); else put(e.target.value); }} onBlur={() => { const n = put(text); if (n !== undefined) setText(n === null ? "" : num(n)); }} />
        <span className="kck-quiet">{value === null ? "" : value === 1 ? "person" : "people"}</span>
      </span>
      <span id={`${id}-n`} className={bad ? "kcm-p-error" : "kcm-p-hint"}>{bad ? "Give a whole number, or leave it empty for no limit." : value === null ? "Leave it empty to send it to all of them." : "Whoever opened or clicked most lately comes first."}</span>
    </>
  );
}
