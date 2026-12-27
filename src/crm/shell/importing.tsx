/* KANBO CRM — a small sign that an import is still going while they use the rest of the CRM, leading back to it: a row at
   the sidebar's foot (its icon alone on the rail), or a strip above a phone's bar. An import only ever starts from the
   import page, so nothing is fetched to look for one until that page has been open. */
import { Suspense } from "react";
import { chunk, lazyComponent } from "../../lib/lazyLoad";
import { useCrmRoute } from "../router";

export interface ImportSignProps { as: "row" | "rail" | "strip"; onDone?(): void }
const Sign = lazyComponent(chunk(() => import("./ImportingSign")), (m) => m.ImportingSign, "ImportingSign");

let begun = false;
export function ImportSign(p: ImportSignProps): JSX.Element | null {
  const importing = useCrmRoute().page === "import";
  begun ||= importing;
  // (on its own page it says so itself)
  return begun && !importing ? <Suspense fallback={null}><Sign {...p} /></Suspense> : null;
}
