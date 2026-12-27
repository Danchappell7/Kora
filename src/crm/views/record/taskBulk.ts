/* ============================================================
   KANBO CRM: several tasks at once. Changed on screen straight away,
   saved five at a time behind, and one Undo puts every one back. What
   didn't save is put back by itself, and said.
   ============================================================ */
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { CrmTask, Id } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import { pageGoing } from "../../../lib/pageGoing";
import { useCrm } from "../../data/store";
import { leftBehind, poke, sayError, type Side } from "./around";
import { isoDay, plural } from "./dates";
import type { TaskPatch } from "./tasks";

/** Runs `fn` over every item, `width` at a time. Gives back what failed, with why. */
export async function eachOf<T>(items: T[], width: number, fn: (x: T) => Promise<unknown>): Promise<{ item: T; error: unknown }[]> {
  const failed: { item: T; error: unknown }[] = [];
  let next = 0;
  const lane = async () => { while (next < items.length) { const item = items[next++]; try { await fn(item); } catch (error) { failed.push({ item, error }); } } };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return failed;
}

/* deleted together, while their Undo is on screen */
let gone: ReadonlySet<Id> = new Set();
const subs = new Set<() => void>();
const setGone = (next: ReadonlySet<Id>) => { gone = next; for (const f of [...subs]) f(); };
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
/** Leaves out tasks deleted together a moment ago. */
export function useWithoutBulkGone(list: CrmTask[] | undefined): CrmTask[] | undefined {
  const g = useSyncExternalStore(subscribe, () => gone, () => gone);
  return useMemo(() => (list && g.size ? list.filter((t) => !g.has(t.id)) : list), [list, g]);
}

const about = (ts: CrmTask[]): Id[] => [...new Set(ts.flatMap((t) => t.recordIds))];

export function useBulkTasks(side: Pick<Side<CrmTask[]>, "set" | "reload">) {
  const crm = useCrm();
  const toast = useToast();
  const t = useRef(toast); t.current = toast;
  const sideRef = useRef(side); sideRef.current = side;

  /** each task to its own change: what Undo needs */
  const write = useCallback(async (list: { task: CrmTask; patch: TaskPatch }[]): Promise<number> => {
    const by = new Map(list.map((x) => [x.task.id, x.patch]));
    sideRef.current.set((l) => l?.map((x) => { const p = by.get(x.id); return p ? { ...x, ...p, ...(p.done === undefined ? {} : { completedAt: p.done ? isoDay(new Date()) : null }) } : x; }));
    const failed = await eachOf(list, 5, ({ task, patch }) => crm.backend.saveTask({ id: task.id, ...patch }));
    poke("tasks", about(list.map((x) => x.task)));
    sideRef.current.reload();
    if (failed.length) t.current.error(failed.length === list.length ? sayError(failed[0].error) : `${failed.length} of ${plural(list.length, "task")} didn't save. Try those again.`);
    return list.length - failed.length;
  }, [crm]);

  const change = useCallback((tasks: CrmTask[], patch: TaskPatch, said: string) => {
    const todo = tasks.filter((x) => (Object.keys(patch) as (keyof TaskPatch)[]).some((k) => x[k] !== patch[k]));
    if (!todo.length) { t.current.toast("Nothing to change: they were like that already."); return; }
    const before = todo.map((task) => ({ task, patch: Object.fromEntries((Object.keys(patch) as (keyof TaskPatch)[]).map((k) => [k, task[k]])) as TaskPatch }));
    const going = write(todo.map((task) => ({ task, patch })));
    // Undo waits for the changes still on their way, or one of them would land after it and win
    t.current.action(`${plural(todo.length, "task")} ${said}`, "Undo", () => { void going.then(() => write(before)); }, {});
  }, [write]);

  const remove = useCallback((tasks: CrmTask[]) => {
    const ids = tasks.map((x) => x.id);
    const left = leftBehind("task", crm);
    setGone(new Set([...gone, ...ids])); ids.forEach(left.waits);
    const back = (list: Id[]) => { const n = new Set(gone); list.forEach((id) => n.delete(id)); setGone(n); };
    t.current.action(`${plural(tasks.length, "task")} deleted`, "Undo", () => { ids.forEach(left.settled); back(ids); }, {
      onExpire: () => {
        // (all at once as the page closes: nothing after the first few would be sent)
        void eachOf(tasks, pageGoing() ? tasks.length : 5, (x) => crm.backend.deleteTask(x.id)).then((failed) => {
          const not = new Set(pageGoing() ? failed.map((f) => f.item.id) : []);
          ids.filter((id) => !not.has(id)).forEach(left.settled);
          if (failed.length) { back(failed.map((f) => f.item.id)); t.current.error(`${plural(failed.length, "task")} didn't delete. ${sayError(failed[0].error)}`); }
          poke("tasks", about(tasks));
        });
      },
    });
  }, [crm]);

  return { change, remove };
}
