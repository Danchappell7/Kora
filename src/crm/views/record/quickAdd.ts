/* ============================================================
   KANBO CRM: quick ways to add things.
   useEnrich: look up a record's missing details (a record's page, and
   ticked rows of a table).
   readQuickTask: one line in, one task out. Pure.
     "Send the pricing @acme tomorrow"  →  "Send the pricing", due
     tomorrow, about whatever "acme" finds
     "Call back @sana fri"              →  for Sana, if she's in the team
   Dates are read by the same grammar as everywhere in Kanbo.
   ============================================================ */
import { useCallback, useRef } from "react";
import { matchMember, parseTask } from "../../../../supabase/functions/_shared/nlp";
import type { CrmRecord, Id, IsoDate } from "../../../../supabase/functions/_shared/crm/types";
import { isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { sayError } from "./around";
import { clip, dayOf, daysFrom } from "./dates";

/** Look up what's missing on one record or many, and say what was found. Resolves once it's done (it never rejects: the toast has said why).
 *  While it's looking, a second press for the same ones does nothing. */
export function useEnrich(): (ids: Id[]) => Promise<void> {
  const again = useRef<(ids: Id[]) => Promise<void>>(async () => {});
  const crm = useCrm();
  const toast = useToast();
  const t = useRef(toast); t.current = toast;
  const looking = useRef(new Set<string>());
  const run = useCallback(async (ids: Id[]) => {
    if (!ids.length) return;
    if (!crm.functions) { t.current.toast("Email, AI and automations switch on once setup is finished."); return; }
    const key = ids.join(",");
    if (looking.current.has(key)) return;
    looking.current.add(key);
    const first = crm.peek(ids[0]), object = first && crm.object(first.objectId);
    const say = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? object?.singular.toLowerCase() ?? "record" : object?.plural.toLowerCase() ?? "records"}`;
    const was = ids.length === 1 && first ? { ...first.values } : null;
    t.current.toast(ids.length === 1 ? `Looking up ${clip(first?.name ?? "") || "missing details"}. You can carry on.` : `Looking up ${say(ids.length)}. You can carry on.`);
    try {
      const { done, skipped, left = 0, why } = await crm.backend.enrich(ids);
      if (left) {
        // the ones it didn't reach are the last ones asked for. Tomorrow's allowance can't be hurried; the rest can
        const n = left.toLocaleString("en-GB"), are = `${n} ${left === 1 ? "is" : "are"} left`, rest = ids.slice(-left);
        const text = `${done ? `Filled in details on ${say(done)}.` : skipped ? "Nothing new found so far." : "Nothing was looked up yet."} ${why === "allowance" ? `Today's look-ups are used, so ${are}.` : why === "busy" ? `Kanbo is busy, so ${are}.` : `It ran out of time with ${n} left.`}`;
        if (why === "allowance") t.current.toast(text); else t.current.action(text, "Carry on", () => { void again.current(rest); }, {});
        return;
      }
      if (!done) { t.current.toast("Nothing new found."); return; }
      if (was) {
        // how many details that is: the ones that were empty and aren't now
        const [now] = await crm.backend.recordsById(ids).catch(() => [] as CrmRecord[]);
        const n = now ? Object.keys(now.values).filter((k) => isEmpty(was[k]) && !isEmpty(now.values[k])).length : 0;
        t.current.success(n ? `Filled in ${n === 1 ? "1 detail" : `${n} details`}.` : "Its details are up to date now.");
        return;
      }
      if (ids.length === 1) { t.current.success("Filled in what was missing."); return; }
      t.current.success(`Filled in details on ${say(done)}.${skipped ? ` Nothing new for ${skipped.toLocaleString("en-GB")}.` : ""}`);
    } catch (e) { t.current.error(sayError(e) === "That didn't save. Try again." ? "The look-up didn't finish. Try again in a moment." : sayError(e)); } finally { looking.current.delete(key); }
  }, [crm]);
  again.current = run;
  return run;
}

export interface QuickTask {
  title: string; dueDate: IsoDate | null; /** the date's words, for the preview */ dueLabel: string | null;
  assigneeId: Id | null;
  /** "@" names that aren't teammates: records to look for */ mentions: string[];
}
const dayAhead = (iso: IsoDate, now: Date) => { const n = daysFrom(iso, now); return n === 0 ? "today" : n === 1 ? "tomorrow" : dayOf(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", ""); };
const MENTION = /(^|\s)@([\p{L}\p{N}][\p{L}\p{N}&.'’-]*)/gu;

export function readQuickTask(text: string, ctx: { today: Date; members: { id: Id; name: string }[] }): QuickTask {
  const mentions: string[] = [];
  let assigneeId: Id | null = null;
  const rest = text.replace(MENTION, (whole, lead: string, q: string) => {
    const word = q.replace(/[.'’-]+$/, "");
    const who = !assigneeId && word.length >= 2 ? matchMember(word, ctx.members) : undefined;
    if (who) assigneeId = who.id;
    else if (word) mentions.push(word);
    else return whole;
    return lead;
  });
  const p = parseTask(rest, { today: ctx.today, kinds: ["date"] });
  // "every Monday" gives the first day here, and the words stay: readRepeatingTask (taskRepeat.ts) makes the repeat of them
  const r = p.dueDate ? null : parseTask(rest, { today: ctx.today, kinds: ["repeat"] });
  if (r?.recurrence && r.dueDate) {
    return { title: rest.replace(/\s+/g, " ").trim(), dueDate: r.dueDate, dueLabel: `Starts ${dayAhead(r.dueDate, ctx.today)}`, assigneeId, mentions };
  }
  return {
    title: p.title.replace(/\s+/g, " ").trim(),
    dueDate: p.dueDate ?? null,
    dueLabel: p.spans.find((s) => s.kind === "date")?.label ?? null,
    assigneeId, mentions,
  };
}

/** The "@…" being typed at the caret: where it starts and what's typed so far. Null when there isn't one. */
export function mentionAt(text: string, caret: number): { from: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^@\n]{0,40})$/.exec(before);
  if (!m || /\s\s/.test(m[2]) || m[2].split(" ").length > 4) return null;
  return { from: before.length - m[2].length - 1, query: m[2] };
}
