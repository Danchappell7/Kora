/* KANBO CRM — undo and redo for the workflow editor: a list of graphs. Typing in one field is one step, not one per key. */
import { useCallback, useMemo, useReducer } from "react";

export interface History<T> { past: { value: T; label: string }[]; now: T; future: { value: T; label: string }[]; tag: string | null; at: number }
export type HistoryAction<T> = { type: "set"; value: T; label: string; /** edits with the same tag, close together, merge */ tag?: string; at?: number } | { type: "undo" } | { type: "redo" } | { type: "reset"; value: T } | { type: "swap"; value: T };
const LIMIT = 100, MERGE_MS = 1500;

export const startHistory = <T,>(value: T): History<T> => ({ past: [], now: value, future: [], tag: null, at: 0 });
export function historyReducer<T>(h: History<T>, a: HistoryAction<T>): History<T> {
  switch (a.type) {
    case "set": {
      if (a.value === h.now) return h;
      const at = a.at ?? Date.now();
      if (a.tag && a.tag === h.tag && at - h.at < MERGE_MS && h.past.length) return { ...h, now: a.value, future: [], at };
      return { past: [...h.past, { value: h.now, label: a.label }].slice(-LIMIT), now: a.value, future: [], tag: a.tag ?? null, at };
    }
    case "undo": {
      const last = h.past[h.past.length - 1];
      return last ? { past: h.past.slice(0, -1), now: last.value, future: [{ value: h.now, label: last.label }, ...h.future], tag: null, at: 0 } : h;
    }
    case "redo": {
      const next = h.future[0];
      return next ? { past: [...h.past, { value: h.now, label: next.label }], now: next.value, future: h.future.slice(1), tag: null, at: 0 } : h;
    }
    // the same thing, as it was saved: not a step anyone took
    case "swap": return { ...h, now: a.value };
    case "reset": return startHistory(a.value);
  }
}

export function useHistory<T>(initial: T) {
  const [h, dispatch] = useReducer(historyReducer as (h: History<T>, a: HistoryAction<T>) => History<T>, initial, startHistory);
  const set = useCallback((value: T, label: string, tag?: string) => dispatch({ type: "set", value, label, tag }), []);
  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const redo = useCallback(() => dispatch({ type: "redo" }), []);
  const reset = useCallback((value: T) => dispatch({ type: "reset", value }), []);
  const swap = useCallback((value: T) => dispatch({ type: "swap", value }), []);
  return useMemo(() => ({
    value: h.now, set, undo, redo, reset, swap,
    undoLabel: h.past[h.past.length - 1]?.label ?? null, redoLabel: h.future[0]?.label ?? null,
  }), [h, set, undo, redo, reset, swap]);
}
