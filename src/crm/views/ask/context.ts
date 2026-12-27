/* What "this" is when someone asks: the page, the record beside it and what's ticked, as ids. The server reads them again as
   the person asking; here they only become a name on a chip and questions worth asking. */
import { useMemo } from "react";
import type { AskContext, Id } from "../../../../supabase/functions/_shared/crm/types";
import type { Crm, CrmRoute } from "../../contracts";
import { useCrm, useRecordNames } from "../../data/store";
import type { ActionTarget } from "../../shell/overlays";

export const MOST_RECORDS = 50;
/** Names of things the model doesn't hold (a report), told by the screen that shows them. */
const names = new Map<Id, string>();
export const nameForAsk = (id: Id, name: string) => { names.set(id, name); };

/** The context a page gives on its own. */
export function contextOf(crm: Pick<Crm, "object">, r: CrmRoute, target: ActionTarget | null = null): AskContext {
  const beside = target?.from === "peek" ? target.recordIds[0] : undefined, ticked = target?.from === "selection" ? target.recordIds.slice(0, MOST_RECORDS) : [];
  const objectId = r.page === "object" ? crm.object(r.slug)?.id : undefined;
  return {
    page: r.page,
    ...(r.page === "record" ? { recordId: r.id } : {}), ...(objectId ? { objectId } : {}),
    ...(r.page === "list" ? { listId: r.id } : {}), ...((r.page === "object" || r.page === "list") && r.view ? { viewId: r.view } : {}),
    ...(beside ? { recordId: beside } : {}), ...(ticked.length ? { recordIds: ticked } : {}),
  };
}
/** Is there anything here Ask could use? The Home page, say, tells it nothing. */
export const knows = (c: AskContext | null | undefined): c is AskContext => !!c && !!(c.recordId || c.recordIds?.length || c.objectId || c.listId || c.interactionId || c.reportId);
export const sameContext = (a: AskContext | null, b: AskContext | null) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** The records it's about, the ticked ones before the page's own. */
export const recordsIn = (c: AskContext | null | undefined): Id[] => (c?.recordIds?.length ? c.recordIds : c?.recordId ? [c.recordId] : []);

export interface About { label: string; /** for {{name}} in a saved prompt */ name: string | null; kind: "record" | "records" | "list" | "object" | "report" | "meeting" }
const join = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
export function useAbout(c: AskContext | null): About | null {
  const crm = useCrm();
  const ids = useMemo(() => recordsIn(c), [c]), found = useRecordNames(ids);
  return useMemo(() => {
    if (!knows(c)) return null;
    if (ids.length > 1) {
      const got = ids.map((id) => found.get(id)?.name).filter((x): x is string => !!x);
      return { kind: "records", label: `${ids.length} ticked records`, name: got.length === ids.length && ids.length <= 10 ? join(got) : `these ${ids.length} records` };
    }
    if (ids.length) { const r = found.get(ids[0]); return { kind: "record", label: r ? r.name || "No name" : "this record", name: r?.name || null }; }
    if (c.interactionId) return { kind: "meeting", label: "this meeting", name: null };
    if (c.reportId) { const n = names.get(c.reportId); return { kind: "report", label: n ?? "this report", name: n ?? null }; }
    const list = c.listId ? crm.list(c.listId) : undefined, object = !list && c.objectId ? crm.object(c.objectId) : undefined;
    const view = c.viewId ? crm.views.find((v) => v.id === c.viewId)?.name : undefined;
    const name = list?.name ?? object?.plural;
    return name ? { kind: list ? "list" : "object", label: view ? `${name}, ${view}` : name, name } : null;
  }, [c, ids, found, crm]);
}

export const NAME_TOKEN = /\{\{\s*name\s*\}\}/;
const EVERY_NAME = new RegExp(NAME_TOKEN.source, "g");
/** A saved prompt, ready to send: {{name}} is whatever's on screen. With nothing on screen it stays, for the person to fill in. */
export const fillPrompt = (text: string, name: string | null | undefined): string => (name ? text.replace(EVERY_NAME, () => name) : text);
