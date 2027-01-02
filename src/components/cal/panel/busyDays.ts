/* KANBO — Calendar: the days that have something on them, for the dots of the small month. */
import { useMemo } from "react";
import { blockDays, eventBlock, taskBlock } from "../../../lib/cal/blocks";
import { addDays, dayAt } from "../../../lib/cal/days";
import type { Cal } from "../../../lib/cal/types";
import type { PanelProps } from "../parts";

/** wanted: false where there's no small month to see them in */
export function useBusyDays({ data, tasks, hidden, zone, zones, prefs }: Pick<PanelProps, "data" | "tasks" | "hidden" | "zone" | "zones" | "prefs">, wanted = true): ReadonlySet<string> {
  const home = zones?.home ?? zone;
  return useMemo(() => {
    const out = new Set<string>(), none = new Map<string, Cal>(); if (!wanted) return out;
    for (const e of data.events) { const b = eventBlock(e, zone, none, hidden); if (!b || hidden.has(b.cal) || e.mine === "no") continue; const on = blockDays(b, zone); for (let d = on.first, i = 0; d <= on.last && i < 62; d = addDays(d, 1), i++) out.add(d); }
    if (prefs.tasks) for (const t of tasks) if (t.dueDate && t.status !== "done" && !t.archivedAt) out.add(home === zone || !t.dueTime ? t.dueDate.slice(0, 10) : dayAt(taskBlock(t, zone, "", "", false, undefined, home)!.start, zone));
    return out;
  }, [data.events, tasks, hidden, zone, home, prefs.tasks, wanted]);
}
