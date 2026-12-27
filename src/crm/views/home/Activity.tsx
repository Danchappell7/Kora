/* KANBO CRM — Home's "Latest activity": what the team has been doing, each line a link to where it happened. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../../components/primitives";
import type { IconName } from "../../../data/types";
import type { Change, CrmNote, CrmRecord, Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmRoute } from "../../contracts";
import { useCrm, useNow, useRecordNames, useSide } from "../../data/store";
import { MemberChip, OptionPill, RelTime } from "../../kit";
import { CrmLink } from "../../router";
import { useOverlays } from "../../shell/overlays";
import { useWhose } from "../record/activity";
import { happenings, type Happening } from "./happenings";
import { Loaded, Part, WhoseSwitch, type Whose } from "./parts";

const SHOWN = 8, STEP = 16, MOST = 56, NONE: Id[] = [];
const ICON: Record<Happening["kind"], IconName> = { email: "mail", meeting: "calendar", call: "phone", other: "zap", note: "notes", stage: "arrowRight", created: "plus" };
const TAB: Partial<Record<Happening["kind"], string>> = { email: "emails", call: "calls", stage: "activity" };

export function useActivity(shown = SHOWN, who: Whose = "all"): { items: Happening[] | undefined; records: Map<Id, CrmRecord>; more: boolean; /** has anyone else done anything? */ mixed: boolean; state: "loading" | "ready" | "error"; reload(): void } {
  const crm = useCrm();
  const now = useNow();
  const ids = ["companies", "people", "deals"].map((s) => crm.object(s)).filter((o) => o?.enabled && crm.level({ objectId: o.id }) >= 1).map((o) => o!.id);
  // the first look is a small one; asking for more, or only for their own, reads further back
  const deep = shown > SHOWN || who === "mine", READ = deep ? 200 : 30, d = deep ? ":deep" : "", me = crm.me.id;
  const met = useSide<Interaction[]>(`home:latest${d}`, (b) => b.interactions({ before: new Date().toISOString(), limit: READ }), { what: "interactions" });
  const notes = useSide<CrmNote[]>(`home:notes${d}`, (b) => b.notes({ limit: deep ? 100 : 10 }), { what: "notes" });
  const changes = useSide<Change[]>(`home:changes:${ids.length}${d}`, (b) => Promise.all(ids.map((objectId) => b.changes({ objectId, limit: READ }))).then((x) => x.flat()), { what: "changes" });
  const deals = crm.object("deals");
  const stage = deals ? crm.attrsOf({ objectId: deals.id }).find((a) => a.slug === "stage")?.id ?? null : null;
  const ours = useMemo(() => new Set([...crm.members.map((m) => m.email), ...crm.mailboxes.map((m) => m.address)].map((x) => x.toLowerCase())), [crm.members, crm.mailboxes]);
  const read = useMemo(() => {
    if (!met.data || !notes.data || !changes.data) return undefined;
    const by = <T,>(xs: T[], whose: (x: T) => Id | null) => (who === "mine" ? xs.filter((x) => whose(x) === me) : xs);
    const all = happenings({ interactions: by(met.data, (x) => x.userId), notes: by(notes.data, (x) => x.createdBy), changes: by(changes.data, (x) => x.actor), stageAttr: stage, now, ours }, shown + 1);
    return { items: all.slice(0, shown), more: all.length > shown && shown < MOST, mixed: [...met.data.map((x) => x.userId), ...notes.data.map((x) => x.createdBy), ...changes.data.map((x) => x.actor)].some((x) => x !== null && x !== me) };
  }, [met.data, notes.data, changes.data, stage, now, ours, shown, who, me]);
  // reading further back: what's there stays while it's fetched
  const last = useRef(read);
  useEffect(() => { if (read) last.current = read; }, [read]);
  const items = (read ?? last.current)?.items;
  const records = useRecordNames(useMemo(() => [...new Set((items ?? []).flatMap((x) => (x.recordId ? [x.recordId] : [])))], [items]));
  const all = [met, notes, changes];
  return { items, records, more: !!read?.more, mixed: !!(read ?? last.current)?.mixed, state: read || (items && !all.some((x) => x.state === "error")) ? "ready" : all.some((x) => x.state === "error") ? "error" : "loading", reload: () => all.forEach((x) => { if (x.state === "error") x.reload(); }) };
}

export function Activity({ fresh }: { /** day one: say nothing until there's something */ fresh: boolean }) {
  const [shown, setShown] = useState(SHOWN);
  const [who, setWho] = useState<Whose>("all");
  const { items, records, more, mixed, state, reload } = useActivity(shown, who);
  if (fresh && !items?.length && who === "all") return null;
  return (
    <Part title="Latest activity" action={mixed && <WhoseSwitch label="Whose activity" value={who} onChange={setWho} />}>
      <Loaded state={state} onRetry={reload} what="activity" rows={5}>
        {items?.length ? <ul className="kcs-rows">{items.map((x) => <Line key={x.key} x={x} record={x.recordId ? records.get(x.recordId) : undefined} />)}</ul>
          : <p className="kcs-part-note">{who === "mine" ? "Nothing of yours yet." : "Emails, meetings, notes and deals that move show here."}</p>}
        {more && <button type="button" className="kcs-more kcs-more-row kcs-textbtn" onClick={() => setShown((n) => n + STEP)}>Show more</button>}
      </Loaded>
    </Part>
  );
}

function Line({ x, record }: { x: Happening; record: CrmRecord | undefined }) {
  const crm = useCrm();
  const ov = useOverlays();
  const object = record && crm.object(record.objectId);
  const name = record ? record.name || "Unnamed" : "";
  // called what the CRM calls them (one sent from Gmail itself often has only the address), else what the email did
  const whose = useWhose(x.recordIds ?? NONE);
  const people = x.people?.length ? `${whose.name(x.people[0])}${x.people.length > 1 ? ` and ${x.people.length - 1} more` : ""}` : name;
  const stage = x.stageId ? crm.attrsOf({ objectId: record?.objectId ?? "" }).find((a) => a.slug === "stage")?.config.options?.find((o) => o.id === x.stageId) : undefined;
  const [title, sub] = ((): [string, ReactNode] => {
    switch (x.kind) {
      case "email": return [x.title || "Email with no subject", people && (x.direction === "out" ? `To ${people}` : `From ${people}`)];
      case "meeting": return [x.title || "Meeting", people && `Met ${people}`];
      case "call": return [x.title || "Call", name];
      case "other": return [x.title || "Activity", name];
      case "note": return [x.title ?? "Untitled note", name ? `Note on ${name}` : "Note"];
      case "stage": return [name || "A deal", stage ? <>Moved to <OptionPill option={stage} dot /></> : "Moved stage"];
      case "created": return [name || "A record", object ? `New ${object.singular.toLowerCase()}` : "New"];
    }
  })();
  // a meeting or a custom activity opens as itself, on top of Home
  const sheet = x.kind === "meeting" || x.kind === "other" ? x.key.slice(2) : null;
  const to: CrmRoute | null = x.kind === "note" && x.noteId ? { page: "notes", id: x.noteId }
    : record && object ? { page: "record", slug: object.slug, id: record.id, ...(TAB[x.kind] ? { tab: TAB[x.kind] } : {}) } : null;
  const inside = <>
    <span className="kcs-notice-ico" aria-hidden="true"><Icon name={ICON[x.kind]} size={16} sw={1.75} /></span>
    <span className="kcs-row-main"><span className="kcs-row-title">{title}</span>{sub && <span className="kcs-row-sub">{sub}</span>}</span>
    {x.by && <MemberChip id={x.by} nameless size={16} />}
    <RelTime iso={x.at} className="kcs-row-side" />
  </>;
  return <li>{sheet ? <button type="button" className="kcs-row kcs-row-link" aria-haspopup="dialog" onClick={() => ov.openMeeting(sheet)}>{inside}</button> : to ? <CrmLink className="kcs-row kcs-row-link" to={to}>{inside}</CrmLink> : <div className="kcs-row">{inside}</div>}</li>;
}
