/* KANBO — Calendar: a question has come up, or the line about what isn't saved names another event. Nobody has read that yet in the same moment: a
   press that comes at once is the second of two quick ones, and was meant for what lay there before. (Only a mouse's or a finger's click has a
   count; with the keys, a question begins with the focus away from its buttons.) It goes by when it was pressed: a page that's busy hears of it late. */
import { useRef, type MouseEvent } from "react";

const READ_MS = 450;
/** what: what's there now; something else is read anew */
export function useRead(what: unknown = null): (f: () => void) => (e: MouseEvent) => void {
  const since = useRef({ what, at: performance.now() }); if (since.current.what !== what) since.current = { what, at: performance.now() };
  return (f) => (e) => { if (!e.detail || Math.min(e.timeStamp, performance.now()) - since.current.at >= READ_MS) f(); };
}
