/* Full screen, one report at a time. Arrows move, P plays, Escape leaves. */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconButton } from "../../../components/primitives";
import { useFocusTrap } from "../../../hooks/useFocusTrap";
import { useCrm } from "../../data/store";
import { asShown, shownName, subtitle, type CardConfig, type Person } from "./config";
import type { CardReport } from "./ReportCard";
import { ReportView } from "./ReportView";

const EVERY = 15_000;
export function Presenter({ title, reports, range, person = null, onClose }: { title: string; reports: CardReport[]; range: CardConfig["range"] | null; person?: Person | null; onClose(): void }) {
  const crm = useCrm();
  const [at, setAt] = useState(0), [playing, setPlaying] = useState(false), [height, setHeight] = useState(480);
  const n = reports.length, i = Math.min(at, n - 1), r = reports[i];
  const root = useFocusTrap<HTMLDivElement>(true, onClose);
  const stage = useRef<HTMLDivElement>(null);
  const go = useCallback((by: number) => setAt((x) => (Math.min(x, n - 1) + by + n) % n), [n]);

  useEffect(() => {
    const el = root.current;
    let full = false;
    el?.requestFullscreen?.().then(() => { full = true; }, () => { /* not allowed: it still fills the window */ });
    // the browser's own way out of full screen (Escape, F11) leaves presenting too
    const change = () => { if (full && !document.fullscreenElement) onClose(); };
    document.addEventListener("fullscreenchange", change);
    return () => { document.removeEventListener("fullscreenchange", change); if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {}); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const read = () => setHeight(Math.max(240, (stage.current?.clientHeight ?? 560) - 40));
    read(); window.addEventListener("resize", read); document.addEventListener("fullscreenchange", read);
    return () => { window.removeEventListener("resize", read); document.removeEventListener("fullscreenchange", read); };
  }, []);
  useEffect(() => { if (!playing || n < 2) return; const t = window.setInterval(() => go(1), EVERY); return () => window.clearInterval(t); }, [playing, n, go]);

  if (!r) return null;
  const shown = asShown(crm, r, range, person);
  return createPortal(
    <div ref={root} className="kcg-present" role="dialog" aria-modal="true" aria-label={`Presenting ${title}`} onKeyDown={(e) => {
      if (e.defaultPrevented) return;                        // an arrow already used inside the chart
      if (e.key === "ArrowRight" || e.key === "PageDown") go(1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(-1);
      else if (e.key.toLowerCase() === "p" && !e.metaKey && !e.ctrlKey) setPlaying((v) => !v);
      else return;
      e.preventDefault();
    }}>
      <header>
        <div><h2>{shownName(crm, r, shown)}</h2><p>{subtitle(crm, { type: r.type, config: shown }, person)}</p></div>
        <div className="kcg-row">
          {n > 1 && <>
            <IconButton icon="chevronLeft" label="Previous report" onClick={() => go(-1)} />
            <span className="kcg-present-at" role="status">{i + 1} of {n}</span>
            <IconButton icon="chevronRight" label="Next report" onClick={() => go(1)} />
            <IconButton icon={playing ? "pause" : "play"} label={playing ? "Stop changing by itself" : "Change every 15 seconds"} pressed={playing} onClick={() => setPlaying((v) => !v)} />
          </>}
          <IconButton icon="x" label="Stop presenting" onClick={onClose} />
        </div>
      </header>
      <div ref={stage} className="kcg-present-stage"><ReportView key={r.id} report={r} range={range} person={person} height={height} big /></div>
      <footer>{title}</footer>
    </div>, document.body);
}
