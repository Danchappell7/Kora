import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSafety } from "../../lib/safety";
import "./safety.css";

/** What `by` wrote, folded to one line when you've blocked them. `Show` opens this one, for now. */
export function Folded({ by, what = "Comment", children }: { by: string | null | undefined; what?: string; children: ReactNode }) {
  const { blocked } = useSafety();
  const [shown, setShown] = useState(false), words = useRef<HTMLDivElement>(null);
  useEffect(() => { if (shown) words.current?.focus({ preventScroll: true }); }, [shown]);          // (Show itself has gone)
  if (!by || !blocked.has(by)) return <>{children}</>;
  if (shown) return <div ref={words} tabIndex={-1} className="ksafe-shown">{children}</div>;
  return (
    <div className="ksafe-fold">
      <span>{what} from someone you blocked</span>
      <button type="button" className="ksafe-show" onClick={() => setShown(true)}>Show</button>
    </div>
  );
}
