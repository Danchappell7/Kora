/* KANBO — Calendar: what the grids' tests share: a week of made-up things, and a page with sizes, which jsdom hasn't got. */
import { act, render } from "@testing-library/react";
import { useState } from "react";
import { vi } from "vitest";
import { addDays, instantOf } from "../../../lib/cal/days";
import { movedBlock, spotBlock } from "../../../lib/cal/hit";
import { cleanPrefs, type CalPrefs } from "../../../lib/cal/prefs";
import type { Block, Spot } from "../../../lib/cal/types";
import type { GridProps, MoveBy } from "../parts";

export const MON = "2027-01-04", WEEK = Array.from({ length: 7 }, (_, i) => addDays(MON, i)), LON = "Europe/London";
export const ev = (id: string, day: string, from: number, len: number, o: object = {}, zone = LON): Block => {
  const start = instantOf(day, from, zone);
  return { kind: "event", id, title: id, color: "#3f7fe0", allDay: false, movable: true, start, end: start + len * 60_000, cal: "c", event: { id, title: id, start: "", end: "", allDay: false, provider: "google" }, ...o } as Block;
};
export const whole = (id: string, first: string, last = first, o: object = {}): Block => ev(id, first, 0, 0, { allDay: true, end: instantOf(addDays(last, 1), 0, LON), ...o });
export const task = (id: string, day: string, from: number, status = "todo"): Block => ev(id, day, from, 30, { kind: "task", done: status === "done", task: { id, title: id, status } });

/* ---- sizes: seven columns of 100 from 56, hours of 48 from y = 100, the row for whole days from 60 to 100 ---- */
export const box = { scroll: 0, days: 7 };
const rect = (x: number, y: number, w: number, h: number) => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => "" }) as DOMRect;
if (typeof window.PointerEvent === "undefined") {
  (window as unknown as { PointerEvent: unknown }).PointerEvent = class extends MouseEvent {
    pointerId: number; pointerType: string; isPrimary: boolean;
    constructor(t: string, i: PointerEventInit = {}) { super(t, i); this.pointerId = i.pointerId ?? 1; this.pointerType = i.pointerType ?? "mouse"; this.isPrimary = i.isPrimary ?? true; }
  };
}
export function sizes() {
  box.scroll = 0; box.days = 7; window.dispatchEvent(new Event("pointerdown"));   // (the click that's caught after a drag is the last test's)
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const c = this.classList, month = this.closest(".kmg-weeks");
    if (month) { const w = this.closest(".kmg-row"), i = w ? [...month.children].indexOf(w) : 0; if (this === month) return rect(56, 100, 700, 600); return rect(56, 100 + i * 120, 700, 120); }
    if (c.contains("kcg-canvas")) return rect(56, 100 - box.scroll, 700, 1152);
    if (c.contains("kcg-bars")) return rect(56, 60, 700, 40);
    if (c.contains("kcg-scroll") || c.contains("kcg")) return rect(0, 0, 756, 800);
    return rect(60, 200, 90, 40);
  });
}
/** the middle of a column, at a minute (null: in the row above) */
export const spot = (col: number, minute: number | null) => ({ clientX: 56 + (col + 0.5) * (700 / box.days), clientY: minute == null ? 80 : 100 - box.scroll + (minute / 60) * 48 });
export const block = (id: string, n = 0) => document.querySelectorAll<HTMLElement>(`[data-block="${id}"]`)[n];
export const open = (id: string) => block(id).querySelector<HTMLElement>(".kcb-open")!;

/** a page round a grid: it does what it's told, as the real one does, and keeps what it was told */
export function show(Grid: (p: GridProps) => React.ReactNode, o: { blocks?: Block[]; prefs?: Partial<CalPrefs>; days?: string[]; today?: string; minute?: number; zone?: string; travel?: (days: string[], by: number) => string[] } & Partial<Pick<GridProps, "narrow" | "readOnly" | "selected" | "onMore">> = {}) {
  const zone = o.zone ?? LON, today = o.today ?? WEEK[2], put: { blocks?: (f: (l: Block[]) => Block[]) => void } = {}, told = { onSelect: vi.fn(), onDraw: vi.fn(), onMove: vi.fn(), onResize: vi.fn(), onDropTasks: vi.fn(), onToggleTask: vi.fn(), onMenu: vi.fn(), onOpenDay: vi.fn(), onTravel: vi.fn(), onPrefs: vi.fn(), onRemoveOffer: vi.fn() };
  function Page() {
    const [blocks, setBlocks] = useState(o.blocks ?? []), [days, setDays] = useState(o.days ?? WEEK), [prefs, setPrefs] = useState(() => cleanPrefs({ days: 7, hourPx: 48, ...o.prefs })), [selected, setSel] = useState<ReadonlySet<string>>(o.selected ?? new Set<string>());
    put.blocks = setBlocks;
    return <Grid days={days} today={today} now={instantOf(today, o.minute ?? 600, zone)} zone={zone} prefs={prefs} blocks={blocks} selected={selected} narrow={o.narrow ?? false} readOnly={o.readOnly ?? false} {...told} onMore={o.onMore}
      onPrefs={(p) => { told.onPrefs(p); setPrefs((w) => ({ ...w, ...p })); }} onSelect={(id, how) => { told.onSelect(id, how?.add); setSel(new Set(id ? [id] : [])); }}
      onMove={(ids: string[], by: MoveBy) => { told.onMove(ids, by); if (!by.copy) setBlocks((l) => l.map((b) => (ids.includes(b.id) ? movedBlock(b, by, zone, 30) : b))); }} onResize={(id: string, s: Spot) => { told.onResize(id, s); setBlocks((l) => l.map((b) => (b.id === id ? spotBlock(b, s, zone) : b))); }}
      onRemoveOffer={(id) => { told.onRemoveOffer(id); setBlocks((l) => l.filter((b) => b.id !== id)); }}
      onTravel={(n) => { told.onTravel(n); setDays((d) => (o.travel ? o.travel(d, n) : d.map((x) => addDays(x, n)))); }} />;
  }
  return { ...told, ...render(<Page />), /** the blocks change by themselves: somebody else did something */ put: (f: (l: Block[]) => Block[]) => act(() => put.blocks!(f)) };
}
