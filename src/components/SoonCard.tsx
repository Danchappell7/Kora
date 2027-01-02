/* ============================================================
   KANBO — before a meeting: the card in the corner, over whichever area
   is open (Root.tsx). Top right, under the page's own bar: messages and
   the focus timer are at the bottom left, half-written emails at the
   bottom right. In the Calendar it's under that page's second bar, and
   on a phone over the bar at the bottom (soonCard.css). It never takes
   the focus; it's the last thing on the page for the Tab key, and in a
   dialog the stop after its last one (useFocusTrap), and Esc in it
   closes it. Its code comes with the clock's (lib/soon.ts soonChunk).
   ============================================================ */
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Button, IconButton } from "./primitives";
import { localZone } from "../lib/cal/days";
import { readPrefs } from "../lib/cal/prefs";
import { soonOwner, type Shown } from "../lib/soon";
import { closeSoon, goSoon } from "../lib/soonClock";
import { inWords, pathOf, spoken, timeOf } from "../lib/soonRules";
import "./soonCard.css";

export { watchSoon } from "../lib/soonClock";

export function SoonCard({ cards, now }: Pick<Shown, "cards" | "now">) {
  const zone = localZone(), twelve = readPrefs(soonOwner() ?? undefined).twelve, box = useRef<HTMLElement>(null), from = useRef<Element | null>(null);
  // said once for each, politely: the words that count down are not the ones that are read out. (There first, and filled after: that's what gets read.)
  const told = useRef(new Set<string>()), [says, setSays] = useState("");
  const ids = cards.map((m) => m.id).join(" ");
  useEffect(() => {
    const fresh = cards.filter((m) => !m.ids.some((id) => told.current.has(id)));
    if (!fresh.length) return;
    const t = setTimeout(() => { fresh.forEach((m) => m.ids.forEach((id) => told.current.add(id))); setSays(fresh.map((m) => spoken(m, now, zone, twelve)).join(" ")); }, 150);
    return () => clearTimeout(t);
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = (which: string[]) => {
    // (whoever came here by the keyboard goes back to where they were, unless there's another line to go to)
    const back = box.current?.contains(document.activeElement) ? from.current : null;
    closeSoon(which);
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  };
  const came = (e: FocusEvent) => { if (!box.current?.contains(e.relatedTarget)) from.current = e.relatedTarget; };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(cards.flatMap((m) => m.ids)); } };
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">{says}</span>
      <section ref={box} className="ksoon" data-focus-trap-ignore="" data-trap-stop="" aria-label={cards.length === 1 ? "Next meeting" : "Next meetings"} onFocus={came} onKeyDown={onKey}>
        <ul>
          {cards.map((m) => (
            <li key={m.id}>
              <div className="ksoon-text">
                <b title={m.title}>{m.title}</b>
                <span><em>{inWords(m.starts, now)}</em>, {timeOf(m, zone, twelve)}</span>
                {m.place && <span className="ksoon-place" title={m.place}>{m.place}</span>}
              </div>
              {m.join ? <a className="kbtn" data-variant="primary" data-size="sm" href={m.join} target="_blank" rel="noopener noreferrer" aria-label={`Join ${m.title}`} onClick={() => close(m.ids)}><span className="kbtn-label">Join</span></a>
                : <Button size="sm" variant="primary" aria-label={`Open ${m.title} in Calendar`} onClick={() => { close(m.ids); goSoon(pathOf(m, zone)); }}>Open</Button>}
            </li>
          ))}
        </ul>
        <IconButton icon="x" size="sm" label="Close" onClick={() => close(cards.flatMap((m) => m.ids))} />
      </section>
    </>
  );
}
