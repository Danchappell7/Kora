/* ============================================================
   KANBO CRM — something Kanbo suggests doing. The card shows exactly
   what would change; nothing happens until someone presses the button,
   and an email only ever opens as a draft.
   ============================================================ */
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Attribute, Id, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { formatDay } from "../../../../supabase/functions/_shared/crm/time";
import { formatValue, isEmpty } from "../../../../supabase/functions/_shared/crm/values";
import { Button } from "../../../components/primitives";
import { Icon } from "../../../components/primitives/Icon";
import { useToast } from "../../../components/Toast";
import { blockPlainText } from "../../../lib/docBlocks";
import { markdownToBlocks } from "../../../lib/docs";
import type { Crm } from "../../contracts";
import type { AskAction } from "../../data/backend";
import { useCrm, useRecord } from "../../data/store";
import { mayAddBack, mayBringBack, newAddresses, MemberChip, RecordChip, ValueField } from "../../kit";
import { CrmLink } from "../../router";
import { useOverlays } from "../../shell/overlays";
import type { IconName } from "../../../data/types";
import { Markdown } from "./markdown";
import type { ActionState } from "./session";

const ICON: Record<AskAction["kind"], IconName> = { create_record: "plus", update_record: "pen", add_to_list: "list", create_task: "tasks", create_note: "notes", draft_email: "mail" };
const DO: Record<AskAction["kind"], string> = { create_record: "Create it", update_record: "Make the change", add_to_list: "Add it", create_task: "Create the task", create_note: "Save the note", draft_email: "Open the draft" };
const DID: Record<AskAction["kind"], string> = { create_record: "Created", update_record: "Changed", add_to_list: "Added", create_task: "Task created", create_note: "Note saved", draft_email: "Draft opened. Nothing is sent until you send it." };

/** The values this workspace has an attribute for and lets people write, in the attributes' own order. */
export function knownValues(crm: Crm, objectId: Id | undefined, values: Values): { attr: Attribute; value: Value | null }[] {
  if (!objectId) return [];
  return crm.attrsOf({ objectId }).filter((a) => a.id in values && !["formula", "interaction", "strength"].includes(a.type)).map((attr) => ({ attr, value: values[attr.id] ?? null }));
}
const asValues = (rows: { attr: Attribute; value: Value | null }[]): Values => Object.fromEntries(rows.map((r) => [r.attr.id, r.value]));

function Shown({ attr, value }: { attr: Attribute; value: Value | null | undefined }) {
  const crm = useCrm();
  if (isEmpty(value ?? null)) return <span className="kcg-ask-none">Empty</span>;
  if (attr.type === "record" && Array.isArray(value)) return <span className="kcg-ask-chips">{value.map((id) => <RecordChip key={String(id)} id={String(id)} />)}</span>;
  if (attr.type === "user") return <span className="kcg-ask-chips">{(Array.isArray(value) ? value : [value]).map((id) => <MemberChip key={String(id)} id={String(id)} />)}</span>;
  return <>{formatValue(attr, value, crm.evalCtx())}</>;
}
const Line = ({ label, children }: { label: string; children: ReactNode }) => <div><dt>{label}</dt><dd>{children}</dd></div>;

export interface ActionCardProps { action: AskAction; state: ActionState; madeId?: Id; onChange(p: Partial<{ action: AskAction; state: ActionState; madeId: Id }>): void }
export function ActionCard({ action, state, madeId, onChange }: ActionCardProps) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const uid = useId();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<AskAction | null>(null);
  const [invalid, setInvalid] = useState<Record<Id, string | null>>({});
  const running = useRef(false);
  const editBtn = useRef<HTMLButtonElement>(null);
  const a = draft ?? action;
  const target = useRecord(a.kind === "update_record" || a.kind === "add_to_list" || a.kind === "create_note" ? a.recordId : null).record;
  const objectId = a.kind === "create_record" ? a.objectId : a.kind === "update_record" ? target?.objectId ?? crm.peek(a.recordId)?.objectId : undefined;
  const rows = useMemo(() => (a.kind === "create_record" || a.kind === "update_record" ? knownValues(crm, objectId, a.values) : []), [a, crm, objectId]);
  const list = a.kind === "add_to_list" ? crm.list(a.listId) : undefined;

  // what can't be done here is said before anyone presses, not after
  const blocked = a.kind === "create_record" ? (!crm.object(a.objectId) ? "That kind of record isn't in this workspace any more." : crm.level({ objectId: a.objectId }) < 2 ? "You can look at these records but not add to them." : null)
    : a.kind === "update_record" ? (objectId && crm.level({ objectId }) < 2 ? "You can look at this record but not change it." : objectId && !rows.length ? "There's nothing here this workspace can save." : null)
    : a.kind === "add_to_list" ? (!list ? "That list isn't here any more." : crm.level({ listId: list.id }) < 2 ? "You can look at this list but not add to it." : null)
    : null;
  const incomplete = (a.kind === "create_task" && !a.title.trim()) || (a.kind === "create_note" && !a.title.trim() && !a.text.trim()) || Object.values(invalid).some(Boolean);

  const run = async () => {
    if (running.current || state !== "waiting" || blocked || incomplete) return;
    running.current = true; setBusy(true); setError(null);
    const done = (madeId?: Id) => onChange({ state: "done", ...(draft ? { action: draft } : {}), ...(madeId ? { madeId } : {}) });
    try {
      switch (a.kind) {
        case "create_record": { const values = asValues(rows); if (!(await mayAddBack(crm, a.objectId, values))) break; const [r] = await crm.act.saveRecords(a.objectId, [{ values }], { undo: true }); done(r?.id); break; }
        case "update_record": { const values = asValues(rows); if (!(await mayBringBack(crm, newAddresses(crm, [{ objectId: objectId!, was: crm.peek(a.recordId)?.values, values }])))) break; await crm.act.saveRecords(objectId!, [{ id: a.recordId, values }], { undo: true }); done(a.recordId); break; }
        case "add_to_list": await crm.act.saveEntries(a.listId, [{ recordId: a.recordId, values: {} }]); done(); break;
        case "create_task": { const t = await crm.backend.saveTask({ title: a.title.trim(), dueDate: a.dueDate, assigneeId: a.assigneeId, recordIds: a.recordIds }); done(t.id); break; }
        case "create_note": { const n = await crm.backend.saveNote({ recordId: a.recordId, title: a.title.trim(), body: markdownToBlocks(a.text), text: markdownToBlocks(a.text).map((b) => (b.type === "divider" ? "" : blockPlainText(b))).filter(Boolean).join("\n") }); done(n.id); break; }
        case "draft_email": overlays.compose({ ...(a.recordId ? { recordIds: [a.recordId] } : {}), subject: a.subject, body: a.body }); done(); break;
      }
      setDraft(null);
    } catch (e) { setError(e instanceof Error && e.message ? e.message : "That didn't work. Try again."); }
    finally { running.current = false; setBusy(false); }
  };
  const edit = () => {
    setError(null);
    if (a.kind === "create_record") overlays.createRecord({ objectId: a.objectId, values: asValues(rows), onCreated: (r) => onChange({ state: "done", madeId: r.id }) });
    else setDraft(action);
  };
  const stopEditing = () => { setDraft(null); setInvalid({}); window.setTimeout(() => editBtn.current?.focus(), 0); };
  const dismiss = () => {
    onChange({ state: "dismissed" });
    toast.action("Suggestion dismissed.", "Undo", () => onChange({ state: "waiting" }));
  };
  if (state === "dismissed") return null;

  const setValue = (attr: Attribute, value: Value | null) => setDraft((d) => (d && d.kind === "update_record" ? { ...d, values: { ...d.values, [attr.id]: value } } : d));
  return (
    <section className="kcg-ask-act" data-state={state} aria-labelledby={`${uid}h`}>
      <h4 id={`${uid}h`}><Icon name={state === "done" ? "check" : ICON[a.kind]} size={16} /><span>{a.label}</span></h4>
      {draft ? (
        <form className="kcg-ask-form" onSubmit={(e) => { e.preventDefault(); void run(); }} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); stopEditing(); } }}>
          {draft.kind === "update_record" && rows.map(({ attr, value }) => <ValueField key={attr.id} layout="stack" attr={attr} value={value} recordId={draft.recordId} onChange={(v) => setValue(attr, v)} onInvalid={(m) => setInvalid((s) => ({ ...s, [attr.id]: m }))} />)}
          {draft.kind === "add_to_list" && <label>List
            <select className="kfield" autoFocus value={draft.listId} onChange={(e) => setDraft({ ...draft, listId: e.target.value })}>
              {crm.lists.filter((l) => l.id === draft.listId || (!l.archived && (!target || l.objectId === target.objectId) && crm.level({ listId: l.id }) >= 2)).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select></label>}
          {draft.kind === "create_task" && <>
            <label>Task<input className="kfield" autoFocus value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
            <div className="kcg-ask-two">
              <label>Due<input type="date" className="kfield" value={draft.dueDate ?? ""} onChange={(e) => setDraft({ ...draft, dueDate: e.target.value || null })} /></label>
              <label>For<select className="kfield" value={draft.assigneeId ?? ""} onChange={(e) => setDraft({ ...draft, assigneeId: e.target.value || null })}><option value="">Nobody yet</option>{crm.members.filter((m) => m.role !== "guest").map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === crm.me.id ? " (you)" : ""}</option>)}</select></label>
            </div>
          </>}
          {draft.kind === "create_note" && <>
            <label>Title<input className="kfield" autoFocus value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
            <label>Note<textarea className="kfield" rows={6} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} /></label>
          </>}
          <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
        </form>
      ) : (
        <dl>
          {(a.kind === "update_record" || a.kind === "add_to_list" || a.kind === "create_note") && <Line label={a.kind === "add_to_list" ? "Record" : "On"}><RecordChip id={a.recordId} onOpen={(id) => overlays.peekRecord(id)} /></Line>}
          {rows.map(({ attr, value }) => {
            const was = a.kind === "update_record" ? target?.values[attr.id] ?? null : null;
            return <Line key={attr.id} label={attr.title}>{a.kind === "update_record" && state === "waiting" && !isEmpty(was) && <><s><Shown attr={attr} value={was} /></s><Icon name="arrowRight" size={12} /><span className="kcg-ask-sr"> changes to </span></>}<Shown attr={attr} value={value} /></Line>;
          })}
          {a.kind === "add_to_list" && <Line label="List">{list?.name ?? "Not available"}</Line>}
          {a.kind === "create_task" && <>
            <Line label="Task">{a.title || "No title yet"}</Line>
            <Line label="Due">{a.dueDate ? formatDay(a.dueDate) : "No date"}</Line>
            <Line label="For">{a.assigneeId ? <MemberChip id={a.assigneeId} /> : "Nobody yet"}</Line>
            {a.recordIds.length > 0 && <Line label="About"><span className="kcg-ask-chips">{a.recordIds.map((id) => <RecordChip key={id} id={id} onOpen={(x) => overlays.peekRecord(x)} />)}</span></Line>}
          </>}
          {a.kind === "create_note" && <><Line label="Title">{a.title || "No title"}</Line>{a.text.trim() && <Line label="Note"><div className="kcg-ask-text kcg-md"><Markdown text={a.text} /></div></Line>}</>}
          {a.kind === "draft_email" && <>{a.recordId && <Line label="To"><RecordChip id={a.recordId} onOpen={(id) => overlays.peekRecord(id)} /></Line>}<Line label="Subject">{a.subject || "No subject"}</Line><Line label="Email"><span className="kcg-ask-text">{a.body}</span></Line></>}
        </dl>
      )}
      {error && <p role="alert" className="kcg-ask-bad">{error}</p>}
      {state === "done" ? (
        <p className="kcg-ask-did" role="status">{DID[a.kind]}{(a.kind === "create_record" && madeId) && <RecordChip id={madeId} onOpen={(id) => overlays.peekRecord(id)} />}
          {a.kind === "create_task" && <CrmLink className="kcg-ask-see" to={madeId ? { page: "tasks", id: madeId } : { page: "tasks" }}>{madeId ? "See the task" : "See tasks"}</CrmLink>}
          {a.kind === "create_note" && madeId && <CrmLink className="kcg-ask-see" to={{ page: "notes", id: madeId }}>See the note</CrmLink>}
          {a.kind === "add_to_list" && list && <CrmLink className="kcg-ask-see" to={{ page: "list", id: list.id }}>See the list</CrmLink>}
          {a.kind === "draft_email" && <Button size="sm" variant="ghost" onClick={() => overlays.compose({ ...(a.recordId ? { recordIds: [a.recordId] } : {}), subject: a.subject, body: a.body })}>Open it again</Button>}</p>
      ) : (
        <div className="kcg-ask-do">
          <Button size="sm" variant="primary" loading={busy} disabled={!!blocked || incomplete} aria-describedby={blocked ? `${uid}b` : undefined} onClick={() => void run()}>{DO[a.kind]}</Button>
          {draft ? <Button size="sm" variant="ghost" onClick={stopEditing}>Cancel changes</Button>
            : <>{a.kind !== "draft_email" && !blocked && <Button ref={editBtn} size="sm" disabled={busy} onClick={edit}>Edit</Button>}
              <Button size="sm" variant="ghost" disabled={busy} onClick={dismiss}>Dismiss</Button></>}
          {blocked && <p id={`${uid}b`} className="kcg-ask-why">{blocked}</p>}
        </div>
      )}
    </section>
  );
}
