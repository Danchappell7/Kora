/* KANBO, in the app: what came while somebody was away, for the one line above Today's brief (the website has no such moment). It's
   counted from what's unread in the Inbox, which is where the line goes, so it has gone once they've been there. */
import { useEffect, useState } from "react";
import type { Activity, NotificationSnooze, Task } from "../data/types";
import { groupOf, isNotification } from "./inboxTriage";

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + "s"}`;

/** "Since yesterday", "Since Monday", "Since 12 December"; and later on the same day "While you were away". */
export function sinceWhen(from: number, now = Date.now()): string {
  const day = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const days = Math.round((day(now) - day(from)) / 86_400_000), at = new Date(from);
  if (days <= 0) return "While you were away";
  if (days === 1) return "Since yesterday";
  if (days < 7) return `Since ${at.toLocaleDateString("en-GB", { weekday: "long" })}`;
  return `Since ${at.toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(at.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) })}`;
}

/** What's snoozed in the Inbox isn't on its list, so it isn't counted either: a task's thread, or (from before there were those) one item on
 *  this device. Null while it isn't known yet: better no line for a moment than one that says too much. If it can't be read, the Inbox can't
 *  hide them either. Read again each time it's wanted (`from`: when they were last here; null: it isn't). */
export function useSnoozed(me: string, from: number | null): ((a: Activity, now?: number) => boolean) | null {
  const [read, setRead] = useState<{ me: string; from: number; threads: NotificationSnooze[]; items: Record<string, number> } | null>(null);
  useEffect(() => {
    if (from === null) return;
    let here = true;
    void import("./notifyPrefs").then(async (m) => {
      const threads = await m.listSnoozes().catch((): NotificationSnooze[] => []);
      let items: Record<string, number> = {};
      try { items = (JSON.parse(localStorage.getItem(m.LEGACY_SNOOZE_KEY) ?? "{}") as Record<string, number> | null) ?? {}; } catch { /* unreadable */ }
      if (here) setRead({ me, from, threads, items });
    }, () => { if (here) setRead({ me, from, threads: [], items: {} }); });
    return () => { here = false; };
  }, [me, from]);
  if (!read || read.me !== me || read.from !== from) return null;
  return (a, now = Date.now()) => (read.items[a.id] ?? 0) > now || (!!a.taskId && read.threads.some((s) => s.taskId === a.taskId && Date.parse(s.until) > now));
}

/** "Since yesterday: 3 comments, 2 new tasks", or null when nothing came. `inbox`: the Inbox as it is on this page. */
export function sinceLine(inbox: Activity[], tasks: ReadonlyMap<string, Task>, me: string, from: number | null, now = Date.now()): string | null {
  if (from === null) return null;
  const given = new Set<string>();
  let comments = 0, other = 0;
  for (const a of inbox) {
    if (a.readAt || Date.parse(a.createdAt) <= from) continue;
    // (your own history isn't news, except a request that came in by a form with your name on it)
    if (!isNotification(a) && groupOf(a, { me, task: a.taskId ? tasks.get(a.taskId) : undefined }) !== "newToYou") continue;
    if (a.kind === "comment" || a.kind === "mention") comments++;
    else if (a.taskId && (a.kind === "assigned" || a.kind === "created")) given.add(a.taskId);
    else other++;
  }
  const said = [comments && plural(comments, "comment"), given.size && plural(given.size, "new task")].filter(Boolean);
  if (other) said.push(plural(other, said.length ? "other thing" : "new thing"));
  return said.length ? `${sinceWhen(from, now)}: ${said.join(", ")}` : null;
}
