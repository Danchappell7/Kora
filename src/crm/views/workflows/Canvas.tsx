/* ============================================================
   KANBO CRM — the workflow canvas: a tree drawn from the trigger down,
   panned and zoomed by mouse, trackpad, touch or keys. It draws and it
   reports what was asked for; the editor (or a run) owns the graph.
   Blocks are real buttons laid over one SVG of lines, so the keyboard,
   screen readers and text all work as anywhere else.
   ============================================================ */
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { WorkflowGraph } from "../../../../supabase/functions/_shared/crm/types";
import { Icon, IconButton } from "../../../components/primitives";
import type { IconName } from "../../../data/types";
import { canMove, sameSlot, slotKey, subtree, withInside, type OutcomesOf, type Slot } from "./graph";
import { fitView, layoutGraph, neighbour, openView, reveal, zoomAt, type Layout, type NodeBox, type View } from "./layout";

export type Tone = "trigger" | "logic" | "records" | "lists" | "work" | "email" | "ai" | "data" | "outside";
export interface CardInfo { icon: IconName; tone: Tone; /** "If", "Create a record" */ kind: string; title: string; summary: string; empty?: boolean /* the summary asks for something */ }
export type StepState = "ok" | "failed" | "stopped" | "waiting" | "running" | "skipped";
export interface CardMark { state: StepState; count?: number; note?: string }
/** undefined: nothing · null: the trigger · else a block */
export type Selection = string | null | undefined;

export interface CanvasProps {
  graph: WorkflowGraph; outcomes: OutcomesOf;
  card(id: string | null): CardInfo;
  selected: Selection; onSelect(id: Selection): void;
  label: string;
  readOnly?: boolean;
  problems?: Map<string, string[]>;              // "" is the trigger
  marks?: Map<string, CardMark>;                 // a run: what happened at each block
  taken?: Set<string>;                           // a run: slotKey()s of the paths it took
  /** the last word under a loop's steps ("Then the next company") */
  loopFoot?(id: string): string;
  onAdd?(slot: Slot, anchor: HTMLElement): void;
  onMove?(id: string, to: Slot, alone: boolean): void;
  onMenu?(id: string, anchor: HTMLElement): void;
  /** Enter or a double click: go into the panel */
  onOpen?(id: string | null): void;
  onKey?(e: ReactKeyboardEvent<HTMLElement>): boolean;   // true: handled
  tools?: ReactNode;
  addingAt?: Slot | null;                        // the + whose picker is open
}
export interface CanvasHandle { fit(): void; reveal(id: string | null): void; focus(id: string | null): void }

const nodeSel = (id: string | null) => `[data-wf-node="${id ?? ""}"]`;
const HOLD_MS = 320, DRAG_PX = 5;

export const Canvas = forwardRef<CanvasHandle, CanvasProps>(function Canvas(p, ref) {
  const { graph, outcomes, selected, onSelect, readOnly } = p;
  const open = !readOnly && !!p.onAdd;
  const layout = useMemo(() => layoutGraph(graph, outcomes, open), [graph, outcomes, open]);
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 48, k: 1 });
  const viewRef = useRef(view); viewRef.current = view;
  const layoutRef = useRef(layout); layoutRef.current = layout;
  const [smooth, setSmooth] = useState(false);
  const smoothTimer = useRef(0);
  const size = () => ({ width: box.current?.clientWidth ?? 0, height: box.current?.clientHeight ?? 0 });

  const glide = useCallback((v: View | ((v: View) => View)) => {
    setSmooth(true);
    window.clearTimeout(smoothTimer.current);
    smoothTimer.current = window.setTimeout(() => setSmooth(false), 180);
    setView(v);
  }, []);
  useEffect(() => () => window.clearTimeout(smoothTimer.current), []);

  // open on the trigger, and stay centred if the first measure came too early (a hidden pane)
  const placed = useRef(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = () => { if (!placed.current && el.clientWidth) { placed.current = true; setView(openView(layoutRef.current, size())); } };
    place();
    if (typeof ResizeObserver !== "function") return;
    let last = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (!placed.current) return place();
      const w = el.clientWidth;                      // the panel opened or closed: keep the middle in the middle
      if (w && w !== last) { const by = (w - last) / 2; last = w; setView((v) => ({ ...v, x: v.x + by })); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // when the tree grows sideways, hold the trigger still rather than letting everything jump
  const rootX = layout.nodes[0].x;
  const lastRoot = useRef(rootX);
  useLayoutEffect(() => {
    const by = lastRoot.current - rootX;
    lastRoot.current = rootX;
    if (by && placed.current) setView((v) => ({ ...v, x: v.x + by * v.k }));
  }, [rootX]);

  const show = useCallback((id: string | null) => {
    const n = layoutRef.current.nodes.find((x) => x.id === id);
    if (n) glide((v) => reveal(v, n, size()));
  }, [glide]);
  const focusNode = useCallback((id: string | null) => {
    box.current?.querySelector<HTMLElement>(nodeSel(id))?.focus({ preventScroll: true });
  }, []);
  const fit = useCallback(() => glide(fitView(layoutRef.current, size())), [glide]);
  useImperativeHandle(ref, () => ({ fit, reveal: show, focus: focusNode }), [fit, show, focusNode]);
  const zoomBy = useCallback((f: number) => glide((v) => { const s = size(); return zoomAt(v, v.k * f, s.width / 2, s.height / 2); }), [glide]);

  // wheel: two fingers pan, pinch (or ⌘/Ctrl) zooms. Not passive, so the page behind stays put.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest?.("[data-wf-controls]")) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) setView((v) => zoomAt(v, v.k * Math.exp(-e.deltaY * unit * 0.008), e.clientX - r.left, e.clientY - r.top));
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * unit, y: v.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * unit }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  /* ---- pointers: pan, pinch, drag a block ---- */
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pan = useRef<{ moved: boolean; onNode: boolean } | null>(null);
  const press = useRef<{ id: string; pointer: number; x: number; y: number; touch: boolean; timer: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; over: Slot | null; alone: boolean } | null>(null);
  const dragRef = useRef(drag); dragRef.current = drag;
  const justDragged = useRef(false);
  const lifted = useMemo(() => new Set(drag ? (drag.alone ? withInside(graph, drag.id, outcomes) : subtree(graph, drag.id)) : []), [drag?.id, drag?.alone, graph]); // eslint-disable-line react-hooks/exhaustive-deps

  const slotNear = (id: string, cx: number, cy: number): Slot | null => {
    const r = box.current!.getBoundingClientRect(), v = viewRef.current;
    const gx = (cx - r.left - v.x) / v.k, gy = (cy - r.top - v.y) / v.k;
    let best: Slot | null = null, cost = 130;
    for (const s of layoutRef.current.slots) {
      const d = Math.hypot((s.x - gx) * 0.7, s.y - gy);
      if (d < cost && canMove(graph, id, s.slot)) { cost = d; best = s.slot; }
    }
    return best;
  };
  const startDrag = (id: string, x: number, y: number, alone: boolean) => {
    setDrag({ id, x, y, over: null, alone });
    try { navigator.vibrate?.(8); } catch { /* not on this device */ }
  };
  const endPress = () => { if (press.current) { window.clearTimeout(press.current.timer); press.current = null; } };
  const finish = (drop: boolean) => {
    const d = dragRef.current;
    if (!d) return;
    setDrag(null);
    justDragged.current = true;
    window.setTimeout(() => { justDragged.current = false; }, 0);
    if (drop && d.over) p.onMove?.(d.id, d.over, d.alone);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const t = e.target as Element;
    if (t.closest("[data-wf-controls]") || (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size > 1) { endPress(); finish(false); pan.current = { moved: true, onNode: false }; return; }
    const id = t.closest<HTMLElement>("[data-wf-node]")?.dataset.wfNode;
    const touch = e.pointerType !== "mouse";
    if (id && !readOnly && p.onMove && !t.closest("[data-wf-more]") && e.button === 0) {
      const { clientX: x, clientY: y, pointerId } = e, alone = e.altKey;
      press.current = { id, pointer: pointerId, x, y, touch, timer: touch ? window.setTimeout(() => { endPress(); pan.current = null; box.current?.setPointerCapture?.(pointerId); startDrag(id, x, y, alone); }, HOLD_MS) : 0 };
    }
    if (!id || touch || e.button === 1) pan.current = { moved: false, onNode: !!t.closest("[data-wf-node],[data-wf-slot]") };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const was = fingers.current.get(e.pointerId);
    if (!was) return;
    const now = { x: e.clientX, y: e.clientY };
    if (dragRef.current) {
      fingers.current.set(e.pointerId, now);
      const d = dragRef.current;
      setDrag({ ...d, ...now, alone: e.altKey, over: slotNear(d.id, now.x, now.y) });
      return;
    }
    const held = press.current;
    if (held && held.pointer === e.pointerId && Math.hypot(now.x - held.x, now.y - held.y) > DRAG_PX) {
      endPress();
      if (!held.touch) { box.current?.setPointerCapture?.(e.pointerId); fingers.current.set(e.pointerId, now); startDrag(held.id, now.x, now.y, e.altKey); return; }
    }
    if (!pan.current) return;
    const others = [...fingers.current.entries()].filter(([k]) => k !== e.pointerId).map(([, v]) => v);
    if (others.length) {                              // two fingers: pinch about their middle, and pan with it
      const o = others[0], r = box.current!.getBoundingClientRect();
      const d0 = Math.hypot(was.x - o.x, was.y - o.y) || 1, d1 = Math.hypot(now.x - o.x, now.y - o.y) || 1;
      const mx = (now.x + o.x) / 2 - r.left, my = (now.y + o.y) / 2 - r.top;
      setView((v) => { const z = zoomAt(v, v.k * (d1 / d0), mx, my); return { ...z, x: z.x + (now.x - was.x) / 2, y: z.y + (now.y - was.y) / 2 }; });
      fingers.current.set(e.pointerId, now);
      return;
    }
    if (!pan.current.moved) {
      if (Math.hypot(now.x - was.x, now.y - was.y) < DRAG_PX) return;     // still a click
      pan.current.moved = true;
      box.current?.setPointerCapture?.(e.pointerId);
    }
    fingers.current.set(e.pointerId, now);
    setView((v) => ({ ...v, x: v.x + now.x - was.x, y: v.y + now.y - was.y }));
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    fingers.current.delete(e.pointerId);
    endPress();
    if (dragRef.current) return finish(e.type !== "pointercancel");
    const at = pan.current;
    if (fingers.current.size) return;
    pan.current = null;
    if (!at) return;
    if (at.moved) { justDragged.current = true; window.setTimeout(() => { justDragged.current = false; }, 0); } else if (!at.onNode) onSelect(undefined);
  };
  useEffect(() => () => endPress(), []);

  // while dragging: Escape puts it back, and near an edge the canvas scrolls along
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } };
    window.addEventListener("keydown", onKey, true);
    const t = window.setInterval(() => {
      const d = dragRef.current, r = box.current?.getBoundingClientRect();
      if (!d || !r) return;
      const push = (at: number, lo: number, hi: number) => (at < lo + 48 ? (lo + 48 - at) / 4 : at > hi - 48 ? (hi - 48 - at) / 4 : 0);
      const dx = push(d.x, r.left, r.right), dy = push(d.y, r.top, r.bottom);
      if (dx || dy) { setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy })); setDrag({ ...d, over: slotNear(d.id, d.x, d.y) }); }
    }, 16);
    return () => { window.removeEventListener("keydown", onKey, true); window.clearInterval(t); };
  }, [!!drag]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- keys ---- */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest("[data-wf-controls]")) return;
    if (p.onKey?.(e)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key.startsWith("Arrow")) {
      const to = selected === undefined ? layout.nodes[0].id : neighbour(layout, graph, selected, e.key as "ArrowUp");
      stop();
      if (to !== undefined) { onSelect(to); show(to); focusNode(to); }
    } else if (e.key === "+" || e.key === "=") { stop(); zoomBy(1.2); }
    else if (e.key === "-" || e.key === "_") { stop(); zoomBy(1 / 1.2); }
    else if (e.key === "0") { stop(); glide((v) => { const s = size(); return zoomAt(v, 1, s.width / 2, s.height / 2); }); }
    else if (e.key === "1") { stop(); fit(); }
    else if (e.key === "Escape" && selected !== undefined) { stop(); onSelect(undefined); }
  };
  const onClickCapture = (e: ReactMouseEvent) => { if (justDragged.current) { e.preventDefault(); e.stopPropagation(); } };

  const pick = useCallback((id: string | null) => { onSelect(id); show(id); }, [onSelect, show]);

  return (
    <div className="kcw-canvas" ref={box} data-panning={pan.current?.moved || undefined} data-dragging={drag ? "" : undefined} data-readonly={readOnly || undefined}
      role="group" aria-label={p.label} style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${dots(view.k)}px ${dots(view.k)}px` }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown} onClickCapture={onClickCapture}>
      <div className="kcw-scene" data-smooth={smooth || undefined} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, width: layout.width, height: layout.height, ["--far" as string]: Math.max(1, 0.8 / view.k) }}>
        <Scene layout={layout} graph={graph} card={p.card} selected={selected} readOnly={readOnly} problems={p.problems} marks={p.marks} taken={p.taken}
          loopFoot={p.loopFoot} onAdd={p.onAdd} onMenu={p.onMenu} onOpen={p.onOpen} onPick={pick} lifted={lifted} dropAt={drag?.over ?? null} dragId={drag?.id ?? null} addingAt={p.addingAt ?? null} />
      </div>
      {drag && <Ghost info={p.card(drag.id)} more={lifted.size - 1} x={drag.x} y={drag.y} box={box.current} />}
      {drag && <p className="kcw-draghint" role="status">{drag.over ? "Let go to put it here" : lifted.size > 1 ? "Drop it on a +. Hold Alt to move only this step" : "Drop it on a +"}</p>}
      <div className="kcw-controls" data-wf-controls="">
        {p.tools}
        <div className="kcw-zoom" role="group" aria-label="Zoom">
          <button type="button" className="kcw-minus" aria-label="Zoom out" title="Zoom out" onClick={() => zoomBy(1 / 1.25)} />
          <button type="button" className="kcw-pct" aria-label={`Zoom ${Math.round(view.k * 100)}%. Back to 100%`} onClick={() => glide((v) => { const s = size(); return zoomAt(v, 1, s.width / 2, s.height / 2); })}>{Math.round(view.k * 100)}%</button>
          <IconButton icon="plus" size="sm" label="Zoom in" onClick={() => zoomBy(1.25)} />
          <button type="button" className="kcw-fit" onClick={fit}>Fit</button>
        </div>
      </div>
    </div>
  );
});

/* ---------- what's drawn (memoised: panning moves the layer, not the blocks) ---------- */
interface SceneProps extends Pick<CanvasProps, "graph" | "card" | "selected" | "readOnly" | "problems" | "marks" | "taken" | "loopFoot" | "onAdd" | "onMenu" | "onOpen"> {
  layout: Layout; onPick(id: string | null): void; lifted: Set<string>; dropAt: Slot | null; dragId: string | null; addingAt: Slot | null;
}
/** the dots thin out as you zoom out, so a big workflow isn't lost in them */
const dots = (k: number) => 24 * k * (k < 0.3 ? 4 : k < 0.6 ? 2 : 1);
const Scene = memo(function Scene(s: SceneProps) {
  const { layout, graph } = s;
  const after = useMemo(() => {
    const m = new Map<string, Layout["slots"]>();
    for (const x of layout.slots) { const k = x.slot.parent ?? ""; m.set(k, [...(m.get(k) ?? []), x]); }
    return m;
  }, [layout]);
  const labelOf = (id: string | null) => s.card(id).title;
  const taken = (x: Slot) => !!s.taken?.has(slotKey(x)), gone = (id: string | null) => id !== null && s.lifted.has(id);
  // the paths a run took are drawn last, over the ones they share a stretch with
  const lines = [
    ...layout.edges.map((e) => ({ key: slotKey(e.slot), d: e.d, tone: e.tone, taken: taken(e.slot), lifted: gone(e.slot.parent) })),
    ...layout.joins.map((j) => ({ key: `${slotKey(j.from)}>${j.to}`, d: j.d, tone: "plain" as const, taken: taken(j.from) && taken({ parent: j.to, outcome: "next" }), lifted: gone(j.from.parent) || gone(j.to) })),
  ].sort((a, b) => Number(a.taken) - Number(b.taken));
  return (
    <>
      {layout.loops.map((l) => (
        <div key={l.id} className="kcw-loop" style={{ left: l.x, top: l.y, width: l.w, height: l.h }} data-lifted={s.lifted.has(l.id) || undefined} aria-hidden="true">
          <span className="kcw-loop-foot"><Icon name="refresh" size={12} sw={2} />{s.loopFoot?.(l.id) ?? "Then the next one"}</span>
        </div>
      ))}
      <svg className="kcw-lines" width={Math.max(1, layout.width)} height={Math.max(1, layout.height)} aria-hidden="true" focusable="false">
        {lines.map((l) => <path key={l.key} d={l.d} data-tone={l.tone} data-taken={l.taken || undefined} data-lifted={l.lifted || undefined} />)}
      </svg>
      {layout.edges.map((e) => e.label && (
        <span key={slotKey(e.slot)} className="kcw-branch" data-tone={e.tone} data-taken={s.taken?.has(slotKey(e.slot)) || undefined} style={{ left: e.labelX, top: e.labelY }} title={e.label}>{e.label}</span>
      ))}
      {layout.nodes.map((n) => (
        <Fragmentish key={n.id ?? ""}>
          <Card n={n} info={s.card(n.id)} selected={s.selected === n.id} lifted={!!n.id && s.lifted.has(n.id)} problems={s.problems?.get(n.id ?? "")} mark={s.marks?.get(n.id ?? "")}
            dim={!!s.marks && !s.marks.has(n.id ?? "")} readOnly={s.readOnly} onPick={s.onPick} onMenu={s.onMenu} onOpen={s.onOpen} />
          {(after.get(n.id ?? "") ?? []).map((x) => (s.readOnly || !s.onAdd
            ? x.end && !x.joined ? <span key={slotKey(x.slot)} className="kcw-stop" style={{ left: x.x, top: x.y }} aria-hidden="true" /> : null
            : (
              <button key={slotKey(x.slot)} type="button" className="kcw-slot" data-wf-slot="" data-slot={slotKey(x.slot)} data-end={x.end || undefined} style={{ left: x.x, top: x.y }}
                data-drop={s.dragId ? (canMove(graph, s.dragId, x.slot) ? "yes" : "no") : undefined} data-over={sameSlot(s.dropAt, x.slot) || undefined} data-open={sameSlot(s.addingAt, x.slot) || undefined}
                aria-label={x.after ? `Add a step afterwards, whichever way ${labelOf(x.slot.parent)} goes` : `Add a step after ${labelOf(x.slot.parent)}${branchWords(layout, x.slot)}`} onClick={(e) => s.onAdd!(x.slot, e.currentTarget)}>
                <Icon name="plus" size={14} sw={2} />{x.end && <span>{x.after ? "Add a step afterwards" : "Add a step"}</span>}
              </button>
            )))}
        </Fragmentish>
      ))}
    </>
  );
});
function Fragmentish({ children }: { children: ReactNode }) { return <>{children}</>; }
const branchWords = (l: Layout, s: Slot) => { const e = l.edges.find((x) => sameSlot(x.slot, s)); return e?.label ? `, ${e.label}` : s.outcome === "each" ? ", inside the loop" : ""; };

const STATE_WORDS: Record<StepState, string> = { ok: "Done", failed: "Failed", stopped: "Stopped here", waiting: "Waiting", running: "Running", skipped: "Not reached" };
const STATE_ICON: Record<StepState, IconName> = { ok: "check", failed: "alert", stopped: "pause", waiting: "clock", running: "refresh", skipped: "dot" };

interface CardProps { n: NodeBox; info: CardInfo; selected: boolean; lifted: boolean; dim: boolean; problems?: string[]; mark?: CardMark; readOnly?: boolean; onPick(id: string | null): void; onMenu?(id: string, el: HTMLElement): void; onOpen?(id: string | null): void }
function Card({ n, info, selected, lifted, dim, problems, mark, readOnly, onPick, onMenu, onOpen }: CardProps) {
  const more = useRef<HTMLButtonElement>(null);
  const said = [info.kind !== info.title ? info.kind : "", info.summary, problems?.length ? `Needs attention: ${problems.join(" ")}` : "", mark ? STATE_WORDS[mark.state] + (mark.count && mark.count > 1 ? `, ${mark.count} times` : "") : ""].filter(Boolean).join(". ");
  return (
    <div className="kcw-node" style={{ left: n.x, top: n.y, width: n.w, height: n.h }} data-selected={selected || undefined} data-lifted={lifted || undefined} data-dim={dim || undefined}
      data-problem={problems?.length ? "" : undefined} data-state={mark?.state} data-trigger={n.id === null || undefined}>
      <button type="button" className="kcw-card" data-wf-node={n.id ?? ""} aria-pressed={selected} aria-label={`${n.id === null ? "Trigger: " : ""}${info.title}. ${said}`}
        onClick={() => onPick(n.id)} onDoubleClick={() => onOpen?.(n.id)}
        onKeyDown={(e) => { if (e.key === "Enter" && onOpen && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onPick(n.id); onOpen(n.id); } }}
        onContextMenu={(e) => { if (n.id && onMenu && !readOnly) { e.preventDefault(); onPick(n.id); onMenu(n.id, more.current ?? e.currentTarget); } }}>
        <span className="kcw-ico" data-tone={info.tone}><Icon name={info.icon} size={16} sw={1.75} /></span>
        <span className="kcw-text">
          <span className="kcw-title">{info.title}</span>
          <span className="kcw-sum" data-empty={info.empty || undefined}>{info.summary}</span>
        </span>
        {mark && (
          <span className="kcw-mark" data-state={mark.state} title={mark.note ?? STATE_WORDS[mark.state]}>
            <Icon name={STATE_ICON[mark.state]} size={12} sw={2.25} />{mark.count && mark.count > 1 ? <b>{mark.count}</b> : null}
          </span>
        )}
        {!mark && !!problems?.length && <span className="kcw-warn" title={problems.join("\n")}><Icon name="alert" size={14} sw={2} /></span>}
      </button>
      {n.id !== null && onMenu && !readOnly && (
        <IconButton ref={more} icon="more" size="sm" className="kcw-more" data-wf-more="" label={`More for ${info.title}`} onClick={(e) => { onPick(n.id); onMenu(n.id!, e.currentTarget); }} />
      )}
    </div>
  );
}

function Ghost({ info, more, x, y, box }: { info: CardInfo; more: number; x: number; y: number; box: HTMLElement | null }) {
  const r = box?.getBoundingClientRect();
  return (
    <div className="kcw-ghost" aria-hidden="true" style={{ transform: `translate(${x - (r?.left ?? 0) + 8}px, ${y - (r?.top ?? 0) + 8}px)` }}>
      <span className="kcw-ico" data-tone={info.tone}><Icon name={info.icon} size={16} sw={1.75} /></span>
      <span className="kcw-title">{info.title}</span>
      {more > 0 && <span className="kcw-ghost-more">+{more}</span>}
    </div>
  );
}
