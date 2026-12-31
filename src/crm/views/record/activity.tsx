/* ============================================================
   KANBO CRM: what meetings, calls and other activity share. What to call
   one, which icon it has, what its own kind asks, and changing or deleting
   the ones logged by hand.
   ============================================================ */
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ActivityKind, CrmCall, CrmRecord, Id, Interaction, KindAttr, Member, Value } from "../../../../supabase/functions/_shared/crm/types";
import { Icon, IconButton, Pill } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Crm } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { useCrm, useNow, useRecordNames, useSide } from "../../data/store";
import { Menu } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { poke, sayError, useDeleteWithUndo } from "./around";
import { dayInSentence } from "./dates";

/** The workspace's own kinds of activity, archived ones too (what was logged with them still shows). */
export function useActivityKinds(): { kinds: ActivityKind[]; of(i: Pick<Interaction, "kindId"> | null | undefined): ActivityKind | undefined; loading: boolean } {
  const side = useSide<ActivityKind[]>("activity-kinds", (b: CrmBackend) => b.activityKinds());
  return useMemo(() => {
    const kinds = [...(side.data ?? [])].sort((a, b) => a.position - b.position);
    return { kinds, of: (i) => (i?.kindId ? kinds.find((k) => k.id === i.kindId) : undefined), loading: side.state === "loading" && !side.data };
  }, [side.data, side.state]);
}

/** With an address the workspace keeps private: only who and when, for everyone but its owner. */
export const isProtected = (i: Pick<Interaction, "protected" | "userId">, me: Id): boolean => !!i.protected && i.userId !== me;
/** Its owner shares less than the title. */
export const isHidden = (i: Pick<Interaction, "title" | "userId">, me: Id): boolean => !i.title && i.userId !== me;
/** Logged by hand, so it can be changed here: by whoever logged it, or an admin. */
export const canEditActivity = (i: Interaction, crm: Pick<Crm, "me" | "isAdmin">): boolean => i.kind !== "email" && !i.mailboxId && !i.threadId && (i.userId === crm.me.id || crm.isAdmin);

export const PLAIN = { email: "Email", meeting: "Meeting", call: "Call", other: "Activity" } as const;
/** "Protected address" · "Private meeting" · its own title. For a row; a sheet's heading says plain "Meeting". */
export function activityTitle(i: Interaction, me: Id): string {
  if (isProtected(i, me)) return "Protected address";
  if (isHidden(i, me)) return i.kind === "email" ? "Private email" : i.kind === "meeting" ? "Private meeting" : `Private ${PLAIN[i.kind].toLowerCase()}`;
  return i.title || PLAIN[i.kind];
}
/** A row's title, with a lock when it isn't ours to read. */
export function ActivityTitle({ i }: { i: Interaction }) {
  const crm = useCrm();
  const quiet = isProtected(i, crm.me.id) || isHidden(i, crm.me.id);
  if (!quiet) return <>{activityTitle(i, crm.me.id)}</>;
  return <span className="kcr-lock"><Icon name="lock" size={12} sw={2} />{activityTitle(i, crm.me.id)}</span>;
}

/* ---------------- who and what it's about ---------------- */
/** Whose an address is: a teammate's, or one of the records it's on (`ids`). */
export function useWhose(ids: Id[]): { member(email: string): Member | undefined; record(email: string): CrmRecord | undefined; name(p: { name: string; email: string }): string } {
  const crm = useCrm(), records = useRecordNames(ids);
  return useMemo(() => {
    const by = new Map<string, CrmRecord>();
    for (const r of records.values()) for (const a of crm.attrsOf({ objectId: r.objectId })) if (a.type === "email") for (const e of [r.values[a.id]].flat()) if (typeof e === "string") by.set(e.toLowerCase(), r);
    // (no address: somebody whose account is gone, so nobody's)
    const member = (email: string) => (email ? crm.members.find((m) => m.email.toLowerCase() === email.toLowerCase()) : undefined), record = (email: string) => by.get(email.toLowerCase());
    return { member, record, name: (p) => member(p.email)?.name || record(p.email)?.name || p.name || p.email };
  }, [crm, records]);
}
/** Everyone on it in a line, called what the CRM calls them, else what the invitation did. */
export function Guests({ i, none }: { i: Pick<Interaction, "participants" | "recordIds">; none?: string }) {
  const { name } = useWhose(i.recordIds), names = i.participants.map(name);
  if (!names.length) return none ? <>{none}</> : null;
  return <span title={names.join(", ")}>{names.slice(0, 3).join(", ")}{names.length > 3 ? ` and ${names.length - 3} more` : ""}</span>;
}
/** What a note from it is about: all of its records, the one that matters most first. */
export const noteHome = (i: Pick<Interaction, "recordIds">, first: Id | undefined = i.recordIds[0]): { recordId?: Id; linkedIds?: Id[] } =>
  (first ? { recordId: first, linkedIds: i.recordIds.filter((x) => x !== first).slice(0, 99) } : {});

/* ---------------- a custom kind's answers ---------------- */
const isBlank = (v: Value | undefined) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
/** An answer in words, or null when there isn't one. */
export function kindValueText(a: KindAttr, v: Value | undefined, now: Date): string | null {
  if (isBlank(v)) return null;
  switch (a.type) {
    case "checkbox": return v === true ? "Yes" : "No";
    case "select": return a.options?.find((o) => o.id === v)?.title ?? "A deleted option";
    case "date": return typeof v === "string" ? dayInSentence(v.slice(0, 10), now).replace(/^./, (c) => c.toUpperCase()) : null;
    case "number": return typeof v === "number" ? v.toLocaleString("en-GB") : String(v);
    default: return String(v);
  }
}
const safeUrl = (v: unknown): string | null => (typeof v === "string" && /^https?:\/\/[^\s<>"]+$/i.test(v) ? v : null);
/** Each answer with its question: "Site Leeds · Stage Second visit". */
export function KindValues({ i, kind, stacked }: { i: Interaction; kind: ActivityKind | undefined; stacked?: boolean }) {
  const now = useNow();
  const shown = (kind?.attributes ?? []).flatMap((a) => { const text = kindValueText(a, i.kindValues?.[a.id], now); return text ? [{ a, text, url: a.type === "url" ? safeUrl(i.kindValues?.[a.id]) : null }] : []; });
  if (!shown.length) return null;
  return (
    <dl className="kcr-kindvals" data-stacked={stacked || undefined}>
      {shown.map(({ a, text, url }) => <div key={a.id}><dt>{a.title}</dt><dd>{url && stacked ? <a href={url} target="_blank" rel="noopener noreferrer">{text}</a> : text}</dd></div>)}
    </dl>
  );
}

/* ---------------- changing and deleting ---------------- */
const missing = (e: unknown) => (e as { code?: string } | null)?.code === "CRM_NOT_FOUND";
/** Deletes what was logged: a call's transcript goes with it. On its own only when the activity it was isn't there any more. (One request
 *  where it can be: as a page closes there's no waiting for the first before the second.) */
export async function deleteLogged(b: CrmBackend, q: { activityId: Id | null; callId: Id | null }): Promise<void> {
  if (q.activityId) { try { await b.deleteActivity(q.activityId); return; } catch (e) { if (!missing(e) || !q.callId) throw e; } }
  if (q.callId) await b.deleteCall(q.callId);
}

export function useActivityActions() {
  const crm = useCrm();
  const overlays = useOverlays();
  const remove = useDeleteWithUndo();
  const edit = useCallback((i: Interaction) => overlays.logActivity({ edit: i, recordIds: i.recordIds, kind: i.kind === "call" || i.kind === "meeting" ? i.kind : "other", ...(i.kindId ? { kindId: i.kindId } : {}) }), [overlays]);
  const drop = useCallback((i: Interaction, opts: { call?: CrmCall | null; undone?(): void } = {}) => {
    const what = i.kind === "call" ? "Call" : i.kind === "meeting" ? "Meeting" : "Activity";
    remove({
      id: i.id, message: `${what} deleted`, undone: opts.undone,
      commit: () => deleteLogged(crm.backend, { activityId: i.id, callId: opts.call?.id ?? null }), left: ["activity", i.id],
      done: () => { poke("interactions", []); if (i.kind === "call") poke("calls", []); },
    });
  }, [crm, remove]);
  return { edit, drop };
}

/** "…" on something logged by hand: Edit and Delete. Nothing at all on what came from a mailbox or calendar. */
export function ActivityMenu({ i, call, label, onDeleted, extra = [] }: { i: Interaction; call?: CrmCall | null; label?: string; onDeleted?(): void; extra?: import("../../contracts").MenuItem[] }) {
  const crm = useCrm();
  const { edit, drop } = useActivityActions();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const items = [...extra, ...(canEditActivity(i, crm) ? [
    { id: "edit", label: "Edit", icon: "pen", onSelect: () => edit(i) },
    { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: () => { onDeleted?.(); drop(i, { call }); } },
  ] : [])];
  if (!items.length) return null;
  return (
    <>
      <IconButton ref={ref} className="kcr-act-more" icon="more" size="sm" label={label ?? `More for ${activityTitle(i, crm.me.id)}`} aria-haspopup="menu" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen(true); }} />
      <Menu anchorRef={ref} open={open} onClose={() => setOpen(false)} align="end" label={PLAIN[i.kind]} items={items} />
    </>
  );
}

/** Escape in a sheet's own field closes the sheet at once (what's typed is kept or asked about). A menu's or picker's Escape is its own. */
export function onEscape(e: KeyboardEvent<HTMLElement>, close: () => void): void {
  if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
  e.preventDefault(); e.stopPropagation();
  close();
}

/* ---------------- a teammate shares less ---------------- */
const askedFor = new Set<string>(); // so opening it again doesn't offer to ask again
/** Says why there's no title, and asks its owner to share it. A protected address is never offered: nobody can say yes. */
export function AskToSee({ i }: { i: Interaction }) {
  const crm = useCrm();
  const toast = useToast();
  const [asked, setAsked] = useState<"no" | "busy" | "yes">(() => (askedFor.has(i.id) ? "yes" : "no"));
  const owner = crm.member(i.userId)?.name ?? "Its owner", first = owner.split(/\s+/)[0];
  if (isProtected(i, crm.me.id)) return <p className="kcr-hint" role="note"><Icon name="lock" size={14} sw={1.75} /><span>This is with a protected address, so only its owner sees more than who and when.</span></p>;
  if (i.protected && i.kind === "meeting" && !i.title) return <p className="kcr-hint" role="note"><Icon name="lock" size={14} sw={1.75} /><span>This is with a protected address, so only who and when are kept here. The rest is in your calendar.</span></p>;
  if (!isHidden(i, crm.me.id)) return null;
  const ask = async () => {
    setAsked("busy");
    try { await crm.backend.requestAccess(i.id); askedFor.add(i.id); setAsked("yes"); } catch (e) { setAsked("no"); toast.error(sayError(e)); }
  };
  return (
    <div className="kcr-hint kcr-asksee" role="note"><Icon name="lock" size={14} sw={1.75} /><span>{first} shares who and when, not what it's about.</span>
      {asked === "yes" ? <Pill tone="ok" icon="check">Asked. {first} will be told</Pill>
        : <button type="button" className="kcr-textbtn" disabled={asked === "busy" || !crm.functions} title={crm.functions ? undefined : "Asking switches on once setup is finished."} onClick={() => void ask()}>{asked === "busy" ? "Asking…" : "Ask to see it"}</button>}
    </div>
  );
}
