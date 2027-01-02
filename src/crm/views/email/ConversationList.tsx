/* KANBO CRM — email conversations as rows, and a hook that loads them a page at a time. */
import { useCallback, useEffect, useMemo } from "react";
import type { Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import { listTime } from "../../../lib/mail/mailFrame";
import { useCrm, useRecordNames, useSide, useWrong } from "../../data/store";
import { MemberChip, RecordChip } from "../../kit";
import { conversations, emailsOf, errorText, shareFor, whoLine, type Conversation } from "./lib";
import { onMailChange } from "./drafts";
import { Icon } from "./ui";

const PAGE = 100;
/** `found`: emails a search brought back from further than the pages read so far. `hold`: the record isn't here yet, so there's nothing to ask about. */
export function useConversations(recordIds?: Id[], hold = false, found?: Interaction[]) {
  const crm = useCrm();
  const key = recordIds?.join(",") ?? "all";
  const watch = recordIds?.length === 1 ? { recordId: recordIds[0], what: "interactions" } : { what: "interactions" };
  const first = useSide<Interaction[]>(`emails:${key}`, (b) => (hold ? new Promise<Interaction[]>(() => { /* asked again under the record's own key */ }) : b.interactions({ kinds: ["email"], limit: PAGE, ...(recordIds ? { recordIds } : {}) })), watch);
  const [older, setOlder] = useWrong<{ key: string; rows: Interaction[]; end: boolean; state: "idle" | "busy" | "error"; error?: string }>({ key, rows: [], end: false, state: "idle" }, "That didn’t load. Try again.");
  const more = older.key === key ? older : { key, rows: [], end: false, state: "idle" as const, error: undefined };
  useEffect(() => onMailChange(first.reload), [first.reload]);
  const items = useMemo(() => {
    const seen = new Set<Id>();
    return [...(first.data ?? []), ...more.rows, ...(found ?? [])].filter((i) => i.kind === "email" && !seen.has(i.id) && !!seen.add(i.id));
  }, [first.data, more.rows, found]);
  const me = crm.me.id;
  const list = useMemo(() => conversations(items, (i) => shareFor(i, me, crm.mailboxes)), [items, me, crm.mailboxes]);
  const hasMore = !more.end && (more.rows.length > 0 || (first.data?.length ?? 0) >= PAGE);
  const paged = more.rows.length ? more.rows : first.data;
  const last = paged?.[paged.length - 1]?.at;
  const loadMore = useCallback(async () => {
    if (!last || more.state === "busy") return;
    setOlder({ ...more, state: "busy" });
    try {
      const rows = await crm.backend.interactions({ kinds: ["email"], limit: PAGE, before: last, ...(recordIds ? { recordIds } : {}) });
      setOlder({ key, rows: [...more.rows, ...rows], end: rows.length < PAGE, state: "idle" });
    } catch (e) { setOlder({ ...more, state: "error", error: errorText(e, "Older email didn't load.") }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, more, crm.backend, key]);
  return { list, state: first.state, error: first.error, retry: first.reload, hasMore, loadMore, moreState: more.state, moreError: more.error, pages: 1 + Math.ceil(more.rows.length / PAGE) };
}

/** Who a conversation is with, as its row says it: everyone but its mailbox's owner (or `mine`: these addresses), named by the CRM
 *  where the email didn't. */
export function useWho(c: Pick<Conversation, "participants" | "recordIds">, owner: Id | null | undefined, mine?: Set<string>): { who: string; names: ReturnType<typeof useRecordNames> } {
  const crm = useCrm();
  const its = useMemo(() => new Set([...crm.mailboxes.filter((m) => m.userId === owner).map((m) => m.address.toLowerCase()), (crm.member(owner)?.email ?? "").toLowerCase()]), [crm, owner]);
  const names = useRecordNames(c.recordIds);
  return { who: whoLine(c, mine ?? its, 2, (email) => [...names.values()].find((r) => emailsOf(crm, r).some((e) => e.toLowerCase() === email))?.name), names };
}

export function ConversationRow({ c, open, within, via, under, stop, onOpen, id }: {
  c: Conversation; /** the day it's listed under: yesterday's then show their time */ under?: string; open?: boolean;
  /** the record whose page this is on: it needn't be named on every row */ within?: Id;
  /** the page also shows email that belongs to the records linked to it, so a row says which */ via?: boolean;
  /** false: Tab passes it by, in a list the arrows move through */ stop?: boolean;
  /** `keys`: it was opened from the keyboard */ onOpen(keys: boolean): void; id?: string;
}) {
  const crm = useCrm();
  const i = c.latest;
  const level = shareFor(i, crm.me.id, crm.mailboxes);
  const teammate = i.userId && i.userId !== crm.me.id ? i.userId : null;
  // the person is already named above: the line below is for what else it belongs to
  const rest = useMemo(() => (within ? c.recordIds.filter((r) => r !== within) : c.recordIds), [c.recordIds, within]);
  const { who, names } = useWho(c, i.userId), tabIndex = stop === false ? -1 : undefined;
  const theirs = !!via && !!within && !c.recordIds.includes(within);
  const others = rest.filter((r) => { const n = names.get(r)?.name; return !!n && (theirs || !who.startsWith(n)); });
  return (
    <div className="kce-row" data-open={open || undefined}>
      <button type="button" id={id} className="kce-row-main" tabIndex={tabIndex} aria-current={open || undefined} onClick={(e) => onOpen(e.detail === 0)}>
        <span className="kce-row-top">
          <Icon name={i.direction === "out" ? "arrowUpRight" : "reply"} size={12} sw={1.75} />
          <span className="kce-row-who">{who}</span>
          {c.items.length > 1 && <span className="kce-num kce-quiet" aria-label={`${c.items.length} emails`}>{c.items.length}</span>}
          <time className="kce-num" dateTime={i.at}>{under === "Yesterday" ? new Date(i.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : listTime(Date.parse(i.at))}</time>
        </span>
        <span className="kce-row-subject" data-locked={level !== "full" || undefined} title={i.protected ? "With a protected address: only its owner can open it" : undefined}>
          {(level !== "full" || i.protected) && <Icon name="lock" size={11} sw={1.75} />}
          {level === "metadata" && !i.protected ? "Subject not shared" : (level !== "metadata" && i.title) || (i.protected ? "Protected address" : "(no subject)")}
        </span>
      </button>
      {others.length > 0 || teammate ? (
        <span className="kce-row-chips">
          {others.slice(0, 2).map((r) => <RecordChip key={r} id={r} size="sm" tabIndex={tabIndex} />)}
          {others.length > 2 && <span className="kce-quiet kce-num">+{others.length - 2}</span>}
          {teammate && <span className="kce-row-owner"><MemberChip id={teammate} size={16} nameless={others.length > 0} /></span>}
        </span>
      ) : null}
    </div>
  );
}
