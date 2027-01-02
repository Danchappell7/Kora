/* KANBO — Calendar: tasks that could be put on it (pure): late ones, this week's without a time, and the ones with no day at all. */
import type { Task } from "../../data/types";
import { isPlaced } from "../../components/views/planCanvas";
import { addDays, weekStartOf } from "./days";

const FIRST = ["urgent", "high", "medium", "low"];
const rank = (t: Task) => { const i = FIRST.indexOf(t.priority); return i < 0 ? FIRST.length : i; };
export function toPlace(tasks: Task[], me: string, today: string, startsOn: number, q = ""): { late: Task[]; week: Task[]; none: Task[] } {
  const want = q.trim().toLowerCase(), end = addDays(weekStartOf(today, startsOn), 6), late: Task[] = [], week: Task[] = [], none: Task[] = [];
  for (const t of tasks) {
    if (t.status === "done" || t.archivedAt || isPlaced(t) || (t.assigneeId !== me && !t.collaborators?.includes(me)) || (want && !t.title.toLowerCase().includes(want))) continue;
    const day = t.dueDate?.slice(0, 10);
    if (!day) none.push(t); else if (day < today) late.push(t); else if (want || (day <= end && !t.dueTime)) week.push(t);
  }
  const pressing = (a: Task, b: Task) => rank(a) - rank(b), byDay = (a: Task, b: Task) => (a.dueDate! < b.dueDate! ? -1 : a.dueDate! > b.dueDate! ? 1 : pressing(a, b));
  return { late: late.sort(byDay), week: week.sort(byDay), none: none.sort(pressing) };
}
