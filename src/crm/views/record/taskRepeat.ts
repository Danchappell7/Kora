/* ============================================================
   KANBO CRM: tasks that come round again. Ticking one off makes the
   next (the back end does that); here are the words for it, and reading
   "every Monday" out of what's typed.
   ============================================================ */
import type { TaskRecurrence } from "../../../../supabase/functions/_shared/crm/types";
import { parseTask } from "../../../../supabase/functions/_shared/nlp";
import { readQuickTask } from "./quickAdd";

export const REPEATS: { value: TaskRecurrence; label: string }[] = [
  { value: "none", label: "Doesn't repeat" }, { value: "daily", label: "Every day" }, { value: "weekdays", label: "Every weekday" },
  { value: "weekly", label: "Every week" }, { value: "biweekly", label: "Every 2 weeks" }, { value: "monthly", label: "Every month" },
];
export const repeats = (r: TaskRecurrence | undefined): r is TaskRecurrence => !!r && r !== "none";
export const repeatWords = (r: TaskRecurrence | undefined): string => REPEATS.find((x) => x.value === (r ?? "none"))?.label ?? REPEATS[0].label;

type Read = ReturnType<typeof readQuickTask> & { recurrence: TaskRecurrence };
/** readQuickTask, and how often: "Chase the invoice every Monday" is a task called "Chase the invoice", every week from Monday. */
export function readRepeatingTask(text: string, ctx: Parameters<typeof readQuickTask>[1]): Read {
  const read = readQuickTask(text, ctx), r = parseTask(read.title, { today: ctx.today, kinds: ["repeat"] });
  const first = read.dueDate ?? r.dueDate;
  if (!r.recurrence || r.recurrence === "none" || !first || !r.title.trim()) return { ...read, recurrence: "none" };
  const [y, m, d] = first.split("-").map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return { ...read, title: r.title.replace(/\s+/g, " ").trim(), dueDate: first, dueLabel: `${repeatWords(r.recurrence)} from ${day.replace(",", "")}`, recurrence: r.recurrence };
}
