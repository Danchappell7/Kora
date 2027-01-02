/* KANBO — Calendar: the menu on a block: a right click, a long press, or the key for it. */
import { useRef, useState } from "react";
import { eventCalendarKeys } from "../../lib/calendars";
import { safeHref } from "../../lib/cal/html";
import { isYours } from "../../lib/cal/people";
import type { TaskBlock } from "../../lib/cal/types";
import { Popover } from "../primitives/Popover";
import { useToast } from "../Toast";
import { AWAY, Item } from "./panel/bits";
import { Swatches } from "./panel/Calendars";
import type { MenuProps } from "./parts";
import "./panels.css";

export function BlockMenu(p: MenuProps) {
  const { block: b, at, onClose, data, readOnly } = p, toast = useToast(), spot = useRef<HTMLSpanElement>(null), some = p.chosen && p.chosen.length > 1 && p.chosen.some((x) => x.id === b.id) ? p.chosen : [b];
  const go = (f: () => void) => () => { onClose(); f(); }, e = b.kind === "event" ? b.event : null, ids = some.filter((x) => x.movable).map((x) => x.id), gone = some.filter((x) => x.kind === "event" && x.movable);
  const call = e?.join && safeHref(e.join.url), link = e && safeHref(e.link), account = e && data.accounts.find((a) => a.id === e.connectionId), tasks = some.filter((x): x is TaskBlock => x.kind === "task" && !x.done && !x.fixed);
  const copy = (text: string) => { navigator.clipboard.writeText(text).then(() => toast.success("Link copied"), () => toast.error("Couldn't copy that.")); };
  const move = (days: number) => p.onMove?.(ids, { days, minutes: 0 });
  const one = some.length === 1, [to, setTo] = useState(false), cals = data.writes ? data.accounts.flatMap((a) => a.calendars).filter((c) => c.canWrite) : [];
  const answers = one && e?.mine && !e.attendees?.some((a) => a.self && a.organizer) && data.writes && account?.canWrite && p.onAnswer, moves = ids.length > 0 && p.onMove && b.kind !== "offer";
  const into = one && e?.canEdit && p.onMoveTo ? cals.filter((c) => b.kind === "event" && c.key !== b.cal && !eventCalendarKeys(e).includes(c.key) && (c.connectionId === e.connectionId || isYours(e))) : [];
  // (an event that can only be read, and has no address: there's nothing to do to it but look, and it's open already)
  if (b.kind === "busy" || b.kind === "draft" || (b.kind === "event" && !(one && (call || link || answers || cals.length)) && !moves && !tasks.length)) return null;
  if (to) return (
    <>
      <span ref={spot} aria-hidden="true" style={{ position: "fixed", left: at.x, top: at.y, width: 0, height: 0 }} />
      <Popover open anchorRef={spot} onClose={onClose} label="Move to" offset={2} minWidth={232}>
        {into.map((c, i) => <div key={c.key}>{(i === 0 || into[i - 1].connectionId !== c.connectionId) && <div className="kmenu-label">{c.accountEmail}</div>}<Item onClick={go(() => { void p.onMoveTo!(e!, c.key); })}><span className="kcp-dot" style={{ "--c": c.color } as React.CSSProperties} aria-hidden="true" />{c.name}</Item></div>)}
        {into.some((c) => c.connectionId !== e!.connectionId) && <p className="kcp-menuhint">{AWAY}</p>}
      </Popover>
    </>
  );
  return (
    <>
      <span ref={spot} aria-hidden="true" style={{ position: "fixed", left: at.x, top: at.y, width: 0, height: 0 }} />
      <Popover open anchorRef={spot} onClose={onClose} label={some.length > 1 ? `${some.length} chosen` : b.title || "No title"} offset={2} minWidth={212}>
        {some.length > 1 && <div className="kmenu-label">{some.length} chosen</div>}
        {some.length === 1 && call && <Item icon="video" onClick={go(() => window.open(call, "_blank", "noopener"))}>Join{e!.join!.name ? ` ${e!.join!.name}` : ""}</Item>}
        {some.length === 1 && call && <Item icon="copy" onClick={go(() => copy(call))}>Copy the call's link</Item>}
        {some.length === 1 && b.kind === "task" && <Item icon="arrowRight" onClick={go(() => p.onOpenTask(b.id))}>Open task</Item>}
        {tasks.length > 0 && !readOnly && <Item icon="check" onClick={go(() => tasks.forEach((t) => p.onToggleTask(t.id)))}>{tasks.length === 1 ? "Tick it off" : `Tick ${tasks.length} tasks off`}</Item>}
        {answers && <><div className="kmenu-sep" /><div className="kmenu-label">Going?</div>{(["yes", "maybe", "no"] as const).map((a) => <Item key={a} on={e!.mine === a} onClick={go(() => { void p.onAnswer!(e!, a); })}>{a === "yes" ? "Yes" : a === "maybe" ? "Maybe" : "No"}</Item>)}</>}
        {moves && <><div className="kmenu-sep" /><Item icon="arrowRight" onClick={go(() => move(1))}>A day later</Item><Item icon="arrowLeft" onClick={go(() => move(-1))}>A day earlier</Item><Item icon="calendar" onClick={go(() => move(7))}>A week later</Item></>}
        {into.length > 0 && <Item icon="calendar" onClick={() => setTo(true)}>Move to…</Item>}
        {one && b.kind === "event" && cals.length > 0 && <Item icon="copy" onClick={go(() => p.onCopy(b))}>Make a copy</Item>}
        {some.length === 1 && link && <Item icon="arrowUpRight" onClick={go(() => window.open(link, "_blank", "noopener"))}>Open in {e!.provider === "microsoft" ? "Outlook" : "Google Calendar"}</Item>}
        {some.length === 1 && e?.canEdit && data.writes && <><div className="kmenu-sep" /><Swatches value={e.ownColor ? e.color ?? null : null} none="The calendar's" onPick={(color) => { onClose(); void p.onChange(e, { color }); }} /></>}
        {tasks.length > 0 && !readOnly && <Item icon="x" onClick={go(() => p.onPlace?.(tasks.map((t) => t.id), null, null))}>{tasks.length === 1 ? "Take its day off" : "Take their days off"}</Item>}
        {(gone.length > 0 || b.kind === "offer") && <><div className="kmenu-sep" /><Item icon="trash" tone="danger" kbd="⌫" onClick={go(() => { void p.onRemove(b.kind === "offer" ? [b] : gone); })}>{gone.length > 1 ? `Delete ${gone.length} events` : "Delete"}</Item></>}
      </Popover>
    </>
  );
}
