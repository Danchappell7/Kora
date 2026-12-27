/* ============================================================
   KANBO CRM — what's kept of an import on the server (crm_imports): its
   name, the choices made for its columns, how far it got and its counts.
   Never the file's rows. A draft is saved as the choices are made, so
   leaving loses nothing but the file, which is asked for again.
   ============================================================ */
import { useEffect, useMemo, useRef } from "react";
import type { CrmImport, Id } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmBackend } from "../../data/backend";
import type { FileTable } from "./engine";

export interface SavedPlan {
  v: 1; step: number;
  headers: string[]; rows: number; /** tells whether a file chosen later is the same one */ print: string;
  /** the last row dealt with; -1: none */ through: number;
  columns: unknown[]; options: unknown;
  /** records made to link to, beside the counts */ links?: number;
  /** what it made that isn't a record, and stays when the rest is deleted */ made?: Made;
}
/** Attributes an import made, and options it added to ones that were there. */
export interface Made { attributes: number; options: number }
export const madeAll = (...x: (Made | null | undefined)[]): Made => x.reduce<Made>((n, m) => ({ attributes: n.attributes + (m?.attributes ?? 0), options: n.options + (m?.options ?? 0) }), { attributes: 0, options: 0 });

/** How many an import has added: its rows, and the records made to link to. The database counts them as they go in; what the page
 *  told it (`said`) is behind when the tab was closed before it heard, or the connection went with the answer on its way. */
export function addedIn(i: Pick<CrmImport, "kind" | "objectId" | "made">, said: { created: number; links: number }): { created: number; links: number } {
  const all = Object.values(i.made ?? {}).reduce((n, x) => n + (Number(x) || 0), 0);
  if (!all) return said;
  const links = Math.max(said.links, i.kind === "records" && i.objectId ? all - (Number(i.made![i.objectId]) || 0) : 0);
  return { links, created: Math.max(said.created, all - links) };
}

export const NOTHING: CrmImport["counts"] = { rows: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
/** A past import being carried on with. */
export interface Carry { imp: CrmImport; plan: SavedPlan }

const MOST = 230_000;      // the table takes 256 KB
const hash = (h: number, t: string): number => { for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return h; };
const prints = new WeakMap<string[][], string>();
/** A short code for what's in a file: the same rows always give the same one. */
export function printOf(table: Pick<FileTable, "headers" | "rows">): string {
  const had = prints.get(table.rows);
  if (had) return had;
  let h = hash(5381, table.headers.join("\u0001"));
  for (const r of table.rows) for (const c of r) h = hash(hash(h, c), "\u0001");
  const print = `${table.rows.length}.${h.toString(36)}`;
  prints.set(table.rows, print);
  return print;
}
export function planFor(table: FileTable, more: { step: number; columns: unknown[]; options: unknown; through?: number; links?: number; made?: Made }): SavedPlan {
  const plan: SavedPlan = { v: 1, step: more.step, headers: table.headers, rows: table.rows.length, print: printOf(table), through: more.through ?? -1, columns: more.columns, options: more.options, ...(more.links ? { links: more.links } : {}), ...(more.made && (more.made.attributes || more.made.options) ? { made: more.made } : {}) };
  if (JSON.stringify(plan).length < MOST) return plan;
  // thousands of values put right by hand: where the columns go matters more
  const light = { ...plan, columns: more.columns.map((c) => { const { replacements: _r, people: _p, ...rest } = c as Record<string, unknown>; return rest; }) };
  return JSON.stringify(light).length < MOST ? light : { ...plan, columns: [], headers: [] };
}
/** The choices an import was saved with, or null when there's nothing there to use. */
export function readPlan(i: Pick<CrmImport, "plan">): SavedPlan | null {
  const p = i.plan as Partial<SavedPlan> | null;
  return p && p.v === 1 && Array.isArray(p.headers) && Array.isArray(p.columns) && p.columns.length === p.headers.length && p.headers.length ? { v: 1, step: Number(p.step) || 1, headers: p.headers.map(String), rows: Number(p.rows) || 0, print: String(p.print ?? ""), through: Number.isInteger(p.through) ? p.through! : -1, columns: p.columns, options: p.options ?? {}, links: Number(p.links) || 0, ...(p.made ? { made: { attributes: Number(p.made.attributes) || 0, options: Number(p.made.options) || 0 } } : {}) } : null;
}
/** Saved choices for a file whose columns may have moved: each goes by its name. `all`: every column of the file had one. */
export function byHeader<T>(plan: Pick<SavedPlan, "headers" | "columns">, headers: readonly string[], guess: T[]): { columns: T[]; all: boolean } {
  const at = new Map(plan.headers.map((h, i) => [h.toLowerCase(), i]));
  let all = headers.length === plan.headers.length;
  const columns = headers.map((h, i) => { const n = at.get(h.toLowerCase()); if (n === undefined) { all = false; return guess[i]; } return { ...guess[i], ...(plan.columns[n] as T) }; });
  return { columns, all };
}

export interface Draft {
  /** saves soon; what's put together in between goes in one call */ put(patch: Partial<CrmImport>): void;
  /** saves now. Its ID, or null when it couldn't be kept: the import works, it just isn't in the list. */ flush(): Promise<Id | null>;
  /** nothing more to save (the import has started, or there's nothing worth keeping) */ stop(): void;
  /** it's on the server, and the last save went through */ safe(): boolean;
  /** why it couldn't be saved */ why(): string | null;
  /** something is waiting to be saved */ waiting(): boolean;
}
export function draftOf(backend: Pick<CrmBackend, "saveImport">, id: Id | null = null): Draft {
  let next: Partial<CrmImport> | null = null, timer: ReturnType<typeof setTimeout> | undefined, line: Promise<void> = Promise.resolve(), failed = false, why: string | null = null, busy = 0;
  const send = (): Promise<void> => {
    clearTimeout(timer);
    line = line.then(async () => {
      if (!next) return;
      const patch = next; next = null; busy++;
      try { const saved = await backend.saveImport({ ...patch, ...(id ? { id } : {}) }); id = saved.id; failed = false; why = null; }
      catch (e) { failed = true; why = e instanceof Error && e.message ? e.message : null; next = { ...patch, ...(next ?? {}) }; }      // kept for the next try
      finally { busy--; }
    });
    return line;
  };
  return {
    put(patch) { next = { ...next, ...patch }; clearTimeout(timer); timer = setTimeout(() => { void send(); }, 600); },
    async flush() { await send(); return failed ? null : id; },
    stop() { clearTimeout(timer); next = null; },
    safe: () => id !== null && !failed,
    why: () => why,
    waiting: () => !!next || busy > 0,
  };
}
/** The draft behind a page. What's still waiting is sent when the page goes. */
export function useDraft(backend: CrmBackend, id: Id | null): Draft {
  const draft = useMemo(() => draftOf(backend, id), [backend, id]);
  const now = useRef(draft); now.current = draft;
  useEffect(() => () => { if (now.current.waiting()) void now.current.flush(); }, []);
  return draft;
}
