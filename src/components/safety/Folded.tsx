import { useState, type ReactNode } from "react";
import { useSafety } from "../../lib/safety";
import "./safety.css";

/** What `by` wrote, folded to one line when you've blocked them. `Show` opens this one, for now. */
export function Folded({ by, what = "Comment", children }: { by: string | null | undefined; what?: string; children: ReactNode }) {
  const { blocked } = useSafety();
  const [shown, setShown] = useState(false);
  if (!by || shown || !blocked.has(by)) return <>{children}</>;
  return (
    <div className="ksafe-fold">
      <span>{what} from someone you blocked</span>
      <button type="button" className="ksafe-show" onClick={() => setShown(true)}>Show</button>
    </div>
  );
}
