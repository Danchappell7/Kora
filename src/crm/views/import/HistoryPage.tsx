/* Past imports: what each one did, taking back out what it added, and drafts to carry on with. */
import { useCallback, useEffect, useState } from "react";
import type { CrmImport, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { Crm, CrmRoute } from "../../contracts";
import { CrmError } from "../../data/backend";
import { useCrm, useWrong } from "../../data/store";
import { CrmPage, MemberChip, RelTime, Skeleton, useConfirm } from "../../kit";
import { CrmLink, go } from "../../router";
import { Note, count, lower, nf } from "../settings/bits";
import { addedIn, NOTHING, readPlan } from "./drafts";
import { CRUMBS } from "./ImportPage";
import { useActiveImport } from "./job";
import { useTakeBack } from "./takeBack";

const DAYS = 90, DAY = 86_400_000, PAGE = 50;
const NONE = NOTHING;
/** What it did. What it added is what the database counted: the page may have closed before it could say. */
function countsOf(i: CrmImport) {
  const said = { ...NONE, ...(i.counts as Partial<CrmImport["counts"]> | null) };
  return { ...said, ...addedIn(i, { created: said.created, links: readPlan(i)?.links ?? 0 }) };
}
/** Everything it added: its rows, and the records made to link to. */
const addedBy = (i: CrmImport) => { const c = countsOf(i); return c.created + c.links; };

export function whereOf(crm: Crm, i: CrmImport): { label: string; to: CrmRoute | null } {
  if (i.kind !== "records") return { label: i.kind === "notes" ? "Notes" : "Tasks", to: { page: "import", tab: i.kind } };
  const l = i.listId ? crm.list(i.listId) : undefined, o = i.objectId ? crm.object(i.objectId) : undefined;
  return l ? { label: l.name, to: { page: "import", listId: l.id } } : i.listId ? { label: "A list that's gone", to: null } : o ? { label: o.plural, to: { page: "import", objectSlug: o.slug } } : { label: "An object that's gone", to: null };
}

export function HistoryPage() {
  const crm = useCrm(), toast = useToast(), confirm = useConfirm(), active = useActiveImport(crm.workspaceId);
  const { backend } = crm;
  const [all, setAll] = useState<CrmImport[] | null>(null), [error, setError] = useWrong(null, "That didn’t load. Try again.");
  const [busy, setBusy] = useState<Id | null>(null), [many, setMany] = useState(PAGE);
  const load = useCallback(async () => {
    setError(null);
    try { setAll(await backend.imports()); } catch (e) { setError(e instanceof CrmError ? e.message : "Kanbo couldn't get the past imports. Check your connection."); }
  }, [backend]);
  const running = active && !active.result ? active.importId : null;
  useEffect(() => { void load(); }, [load, running]);

  const undo = useTakeBack();
  const takeBack = async (i: CrmImport) => {
    // records made to link to are of other kinds: with any of those, they're all "records"
    const plan = readPlan(i), { links } = countsOf(i), o = i.objectId && !links ? crm.object(i.objectId) : undefined;
    const [one, many] = i.kind === "notes" ? ["note", "notes"] : i.kind === "tasks" ? ["task", "tasks"] : o ? [lower(o.singular), lower(o.plural)] : ["record", "records"];
    setBusy(i.id);
    if (await undo({ importId: i.id, name: i.name, n: addedBy(i), one, many, links, updated: countsOf(i).updated, made: plan?.made, unfinished: i.status === "running" }) !== "no") await load();
    setBusy(null);
  };
  const drop = async (i: CrmImport) => {
    if (!(await confirm({ title: "Delete this draft?", body: `Your choices for “${i.name.slice(0, 60)}” are forgotten. Nothing from it is in the CRM.`, action: "Delete draft", danger: true }))) return;
    setBusy(i.id);
    try { await backend.deleteImport(i.id); setAll((a) => a?.filter((x) => x.id !== i.id) ?? null); toast.success("Draft deleted"); } catch (e) { toast.error(e instanceof Error && e.message ? e.message : "The draft wasn't deleted. Try again."); }
    setBusy(null);
  };

  const states = (i: CrmImport): { word: string; tone?: "ok" | "warn" } => i.status === "draft" ? { word: "Draft" } : i.status === "running" ? (i.id === running ? { word: "Running" } : { word: "Stopped part way", tone: "warn" }) : i.status === "undone" ? { word: "Deleted" } : { word: "Finished", tone: "ok" };
  return (
    <CrmPage title="Import history" crumbs={CRUMBS} actions={<Button size="sm" variant="primary" icon="plus" onClick={() => go({ page: "import" })}>New import</Button>}>
      <div className="kcx-import">
        <p className="kcx-body">{crm.isAdmin ? "Every import on the team, and your own drafts." : "Your imports and drafts."} What an import added can be deleted for {DAYS} days, apart from anything someone has changed or used since.</p>
        {error && <Note tone="error"><p>{error}</p><div className="kcx-acts"><Button size="sm" onClick={() => { void load(); }}>Try again</Button></div></Note>}
        {!all && !error && <Skeleton rows={6} label="Getting past imports" />}
        {all && !all.length && <EmptyState title="No imports yet" body="Bring in a file from a spreadsheet or another CRM. It's listed here afterwards, with what it added." action={<Button variant="primary" onClick={() => go({ page: "import" })}>Import a file</Button>} />}
        {all && all.length > 0 && (
          <ul className="kcx-plain kcx-past" aria-label="Past imports">
            {all.slice(0, many).map((i) => {
              const c = countsOf(i), at = whereOf(crm, i), s = states(i), mine = i.createdBy === crm.me.id, n = addedBy(i), fresh = Date.now() - Date.parse(i.finishedAt ?? i.createdAt) < DAYS * DAY, plan = readPlan(i);
              const words = i.status === "draft" ? [count(c.rows, "row")] : [`${nf(c.created)} new`, ...(i.kind === "records" ? [`${nf(c.updated)} updated`] : []), ...(c.links ? [`${nf(c.links)} linked`] : []), ...(c.skipped ? [`${nf(c.skipped)} skipped`] : []), ...(c.failed ? [`${nf(c.failed)} not imported`] : []), ...(i.status === "running" && plan ? [`${nf(Math.min(c.rows, Math.max(plan.through + 1, c.created)))} of ${count(c.rows, "row")} done`] : [])];
              const on = (i.status === "draft" || i.status === "running") && mine && i.id !== running && !!at.to && !!plan;
              const undo = (i.status === "done" || (i.status === "running" && mine && i.id !== running)) && n > 0 && fresh && (mine || crm.isAdmin);
              return (
                <li key={i.id} aria-label={i.name}>
                  <Icon name={i.kind === "notes" ? "notes" : i.kind === "tasks" ? "tasks" : "archive"} size={16} />
                  <div className="kcx-past-what">
                    <strong title={i.name}>{i.name}</strong>
                    <span>{at.label}<span aria-hidden="true"> · </span>{words.join(", ")}</span>
                  </div>
                  <span className="kcx-past-state" data-tone={s.tone}>{s.word}</span>
                  <span className="kcx-past-who"><MemberChip id={i.createdBy} /><RelTime iso={i.finishedAt ?? i.createdAt} /></span>
                  <span className="kcx-past-acts">
                    {on && <CrmLink className="kcx-link" to={{ ...at.to!, draftId: i.id } as CrmRoute} aria-label={`Continue ${i.name}`}>Continue</CrmLink>}
                    {i.id === running && at.to && <CrmLink className="kcx-link" to={at.to}>See it</CrmLink>}
                    {undo && <Button size="sm" variant="ghost" loading={busy === i.id} disabled={!!busy && busy !== i.id} aria-label={`Delete what ${i.name} added`} onClick={() => { void takeBack(i); }}>Delete what it added ({nf(n)})</Button>}
                    {i.status === "draft" && mine && <Button size="sm" variant="ghost" loading={busy === i.id} disabled={!!busy && busy !== i.id} aria-label={`Delete the draft ${i.name}`} onClick={() => { void drop(i); }}>Delete</Button>}
                    {i.status === "done" && n > 0 && !fresh && <span className="kcx-hint">Over {DAYS} days old</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {all && all.length > many && <Button size="sm" variant="ghost" onClick={() => setMany((x) => x + PAGE)}>Show more ({nf(all.length - many)} left)</Button>}
        {all?.some((i) => i.status === "draft" || i.status === "running") && <p className="kcx-hint">Kanbo keeps your choices, never a file's rows, so Continue asks for the file again.</p>}
      </div>
    </CrmPage>
  );
}
