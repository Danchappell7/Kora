/* The panel beside the canvas; on a phone, a sheet over it. */
import type { ReactNode, RefObject } from "react";
import { Sheet } from "../../../components/primitives";
import { ONE_PANE } from "../../../lib/breakpoints";
import { useNarrow } from "./hooks";

export function SidePanel({ label, onClose, children, sheet = true, innerRef, onEscape }: { label: string; onClose(): void; children: ReactNode; sheet?: boolean; innerRef?: RefObject<HTMLElement>; /** Escape in the panel, when nothing open inside it took it */ onEscape?(): void }) {
  const narrow = useNarrow(ONE_PANE);
  // on a phone the sheet itself takes the focus: a text box would bring the keyboard up over what was just opened
  if (narrow && sheet) return <Sheet open onClose={onClose} label={label} side="bottom"><div className="kcw-panel" data-sheet="" data-autofocus="" tabIndex={-1} ref={innerRef as RefObject<HTMLDivElement>}>{children}</div></Sheet>;
  return <aside className="kcw-panel" aria-label={label} ref={innerRef} onKeyDown={onEscape && ((e) => { if (e.key === "Escape" && !e.defaultPrevented && e.currentTarget.contains(e.target as Node)) { e.stopPropagation(); onEscape(); } })}>{children}</aside>;
}
