/* KANBO CRM — who is in a sequence: where they've got to, what's next, and stopping or starting any of them. */
import { useMemo, useRef, useState } from "react";
import type { Enrollment, Id, Sequence } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import type { useSide } from "../../data/store";
import { useCrm, useRecordNames } from "../../data/store";
import { MemberChip, Menu, RecordChip, Skeleton, useConfirm } from "../../kit";
import { useOverlays } from "../../shell/overlays";
import { mailChanged } from "../email/drafts";
import { errorText, plural, whenLabel } from "../email/lib";
import { Notice } from "../email/parts";
import { Button, EmptyState, IconButton, Pill, Segmented } from "../email/ui";
import { awayTill, ENROLLMENT_LABEL } from "./model";

type Show = "all" | "on" | "replied" | "done";
const IN: Record<Show, (s: Enrollment["status"]) => boolean> = {
  all: () => true, on: (s) => s === "active" || s === "paused", replied: (s) => s === "replied" || s === "meeting", done: (s) => !["active", "paused", "replied", "meeting"].includes(s),
};
const PAGE = 100;

export function People({ sequence, side, canEnroll, onEnroll }: { sequence: Sequence; side: ReturnType<typeof useSide<Enrollment[]>>; canEnroll: boolean; onEnroll(ids?: Id[]): void }) {
  const crm = useCrm();
  const overlays = useOverlays();
  const toast = useToast();
  const confirm = useConfirm();
  const [show, setShow] = useState<Show>("all");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<Id>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const all = useMemo(() => [...(side.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [side.data]);
  const names = useRecordNames(useMemo(() => all.map((e) => e.recordId), [all]));
  const words = q.trim().toLowerCase();
  const rows = all.filter((e) => IN[show](e.status) && (!words || `${names.get(e.recordId)?.name ?? ""} ${e.email}`.toLowerCase().includes(words)));
  const steps = sequence.published?.steps.length ?? sequence.steps.length;
  const chosen = rows.filter((e) => picked.has(e.id));

  const move = async (list: Enrollment[], to: "active" | "paused" | "exited") => {
    const waiting = to === "active" && list.every((e) => e.status === "active"); // "Send anyway"
    const ids = new Set(list.map((e) => e.id));
    side.set((d) => d?.map((e) => (ids.has(e.id) ? { ...e, status: to, ...(to === "active" ? { awayUntil: null, error: null } : {}), ...(to === "exited" ? { nextAt: null, endedAt: new Date().toISOString() } : {}) } : e)));
    setPicked(new Set());
    const results = await Promise.allSettled(list.map((e) => crm.backend.updateEnrollment(e.id, to)));
    const saved = new Map(results.flatMap((r) => (r.status === "fulfilled" ? [[r.value.id, r.value] as const] : [])));
    const back = new Map(list.map((e) => [e.id, e]));
    side.set((d) => d?.map((e) => saved.get(e.id) ?? (ids.has(e.id) ? back.get(e.id)! : e)));
    mailChanged();
    const bad = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (bad) toast.error(errorText(bad.reason, "That didn't save. Try again."));
    else toast.success(`${list.length === 1 ? names.get(list[0].recordId)?.name ?? "1 person" : plural(list.length, "person", "people")} ${to === "exited" ? "taken out" : to === "paused" ? "paused" : "carrying on"}${waiting ? ", away or not" : ""}`);
  };
  const takeOut = async (list: Enrollment[]) => {
    if (await confirm({ title: `Take ${list.length === 1 ? names.get(list[0].recordId)?.name ?? "them" : plural(list.length, "person", "people")} out?`, body: "They get no more of these emails. You can add them again later, from the start.", action: "Take out", danger: true })) void move(list, "exited");
  };

  if (side.state === "loading" && !side.data) return <Skeleton rows={6} label="Loading people" />;
  if (side.state === "error" && !side.data) return <Notice tone="error" action={<Button size="sm" onClick={side.reload}>Try again</Button>}>{side.error}</Notice>;
  if (!all.length) return <EmptyState size="sm" art="users" title="Nobody is in this yet" body={canEnroll ? "Add people here, or tick them in any table and choose Add to a sequence." : "Publish the sequence first, then add people."} action={canEnroll ? <Button variant="primary" icon="plus" onClick={() => onEnroll()}>Add people</Button> : undefined} />;
  const allOn = rows.length > 0 && rows.every((e) => picked.has(e.id));
  return (
    <div className="kce-sq-people">
      <div className="kce-bar">
        <Segmented<Show> ariaLabel="Show" value={show} onChange={(v) => { setShow(v); setPicked(new Set()); }} options={[{ value: "all", label: "Everyone" }, { value: "on", label: "In progress" }, { value: "replied", label: "Replied" }, { value: "done", label: "Ended" }]} />
        <input className="kfield" data-variant="search" type="search" placeholder="Find a person" aria-label="Find a person" value={q} onChange={(e) => setQ(e.target.value)} />
        {chosen.length > 0 && <>
          <span className="kce-grow" /><span className="kce-quiet" role="status">{chosen.length} ticked</span>
          {chosen.some((e) => e.status === "active") && <Button size="sm" onClick={() => void move(chosen.filter((e) => e.status === "active"), "paused")}>Pause</Button>}
          {chosen.some((e) => e.status === "paused") && <Button size="sm" onClick={() => void move(chosen.filter((e) => e.status === "paused"), "active")}>Carry on</Button>}
          {chosen.some((e) => awayTill(e)) && <Button size="sm" onClick={() => void move(chosen.filter((e) => awayTill(e)), "active")}>Send anyway</Button>}
          {chosen.some((e) => IN.on(e.status)) && <Button size="sm" onClick={() => void takeOut(chosen.filter((e) => IN.on(e.status)))}>Take out</Button>}
        </>}
      </div>
      {!rows.length ? <p className="kce-hint">Nobody matches.</p> : (
        <div className="kce-sq-scroll"><table className="kce-sq-table kce-sq-who-in">
          <thead><tr>
            <th className="kce-sq-tick"><input type="checkbox" aria-label="Tick everyone shown" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(rows.map((e) => e.id)))} /></th>
            <th>Person</th><th>Status</th><th>Emails</th><th>Next</th><th className="kce-sq-wide">From</th><th className="kce-sq-wide">Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{rows.slice(0, limit).map((e) => {
            const st = ENROLLMENT_LABEL[e.status], away = awayTill(e), box = crm.mailboxes.find((m) => m.id === e.mailboxId);
            const person = names.get(e.recordId)?.name ?? e.email;
            return (
              <tr key={e.id} data-on={picked.has(e.id) || undefined}>
                <td className="kce-sq-tick"><label><input type="checkbox" aria-label={`Tick ${person}`} checked={picked.has(e.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (!n.delete(e.id)) n.add(e.id); return n; })} /></label></td>
                <td><RecordChip id={e.recordId} onOpen={(id) => overlays.peekRecord(id, rows.map((x) => x.recordId))} /><span className="kce-quiet kce-sq-mail" title={e.email}>{e.email}</span></td>
                <td data-th="Status">{away ? <span className="kce-sq-away"><Pill tone="warn" title="Their out-of-office answered, so the next email waits">Away until {away}</Pill><button type="button" className="kce-link" aria-label={`Send to ${person} anyway`} onClick={() => void move([e], "active")}>Send anyway</button></span> : <Pill tone={st.tone} title={e.error ?? undefined}>{st.label}</Pill>}{e.error && <span className="kce-sq-err">{e.error}</span>}</td>
                <td className="kce-num" data-th="Emails">{Math.min(e.step, steps)} of {steps}</td>
                <td className="kce-num" data-th="Next" data-none={e.status !== "active" || undefined}>{e.status === "active" && e.nextAt ? whenLabel(e.nextAt) : e.status === "active" ? "In the queue" : "–"}</td>
                <td className="kce-sq-wide"><MemberChip id={box?.userId ?? e.userId} size={16} />{box && box.userId !== e.userId && <span className="kce-quiet kce-sq-for">added by {crm.member(e.userId)?.name.split(" ")[0] ?? "someone who left"}</span>}</td>
                <td className="kce-num kce-sq-wide">{whenLabel(e.createdAt)}</td>
                <td><PersonMenu e={e} name={person} onMove={(to) => (to === "exited" ? void takeOut([e]) : void move([e], to))} onWrite={() => overlays.compose({ recordIds: [e.recordId] })} onAgain={canEnroll ? () => onEnroll([e.recordId]) : undefined} /></td>
              </tr>);
          })}</tbody></table></div>
      )}
      {rows.length > limit && <div className="kce-more"><Button size="sm" onClick={() => setLimit(limit + PAGE * 4)}>Show more ({(rows.length - limit).toLocaleString("en-GB")})</Button></div>}
    </div>
  );
}
function PersonMenu({ e, name, onMove, onWrite, onAgain }: { e: Enrollment; name: string; onMove(to: "active" | "paused" | "exited"): void; onWrite(): void; onAgain?: () => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const on = e.status === "active" || e.status === "paused";
  return (<>
    <IconButton ref={anchor} size="sm" icon="more" label={`More for ${name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
    <Menu anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" label={name} items={[
      ...(e.status === "active" ? [{ id: "pause", label: "Pause", icon: "pause", onSelect: () => onMove("paused") }] : []),
      ...(awayTill(e) ? [{ id: "anyway", label: "Send anyway", icon: "send", onSelect: () => onMove("active") }] : []),
      ...(e.status === "paused" ? [{ id: "resume", label: "Carry on", icon: "play", onSelect: () => onMove("active") }] : []),
      ...(["failed", "exited", "finished"].includes(e.status) && onAgain ? [{ id: "again", label: "Add again from the start", icon: "refresh", onSelect: onAgain }] : []),
      { id: "write", label: "Write to them yourself", icon: "pen", onSelect: onWrite },
      ...(on ? [{ id: "out", label: "Take out", icon: "x", danger: true, divider: true, onSelect: () => onMove("exited") }] : []),
    ]} />
  </>);
}
