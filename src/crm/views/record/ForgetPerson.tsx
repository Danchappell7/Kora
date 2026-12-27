/* ============================================================
   KANBO CRM: forget a person completely, because they asked. Admins
   only. Says what goes and what stays, waits for their name to be typed,
   and can't be undone.
   ============================================================ */
import { useId, useRef, useState } from "react";
import type { CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { fold } from "../../../../supabase/functions/_shared/crm/values";
import { Button, Icon, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { useCrm, useSide } from "../../data/store";
import { sayError } from "./around";
import { clip, plural } from "./dates";

const tidy = (s: string) => fold(s).replace(/\s+/g, " ").trim();
const listed = (parts: string[]): string => (parts.length < 2 ? parts[0] ?? "" : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

export function ForgetPerson({ record, onClose, onDone }: { record: CrmRecord; onClose(): void; onDone(id: Id): void }): JSX.Element {
  const crm = useCrm();
  const toast = useToast();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const [name] = useState(record.name);
  const who = name || "this person";
  const counts = useSide(`rec:forget:${record.id}`, async (b) => {
    const [notes, comments, calls, files, entries] = await Promise.all([b.notes({ recordId: record.id }), b.comments(record.id), b.calls({ recordId: record.id }), b.files(record.id), b.entriesOfRecord(record.id)]);
    return ([[notes.length, "note"], [comments.length, "comment"], [calls.length, "call"], [files.length, "file"], [entries.length, "place in a list", "places in lists"]] as [number, string, string?][]).filter(([n]) => n > 0).map(([n, w, ws]) => plural(n, w, ws));
  });
  const right = name ? tidy(typed) === tidy(name) : tidy(typed) === "forget";
  const forget = async () => {
    if (!right || busy) return;
    setBusy(true); setError(null);
    try {
      const n = await crm.backend.forgetPerson(record.id, name);
      const parts = ([[n.emails, "email or meeting", "emails and meetings"], [n.notes, "note"], [n.files, "file"]] as [number, string, string?][]).filter(([x]) => x > 0).map(([x, w, ws]) => plural(x, w, ws));
      toast.success(`${clip(name) || "They"} ${name ? "has" : "have"} been forgotten.${parts.length ? ` ${listed(parts)} went too.` : ""}`);
      onClose(); onDone(record.id);
    } catch (e) { setBusy(false); setError(sayError(e)); field.current?.focus(); }
  };
  return (
    <Sheet open onClose={busy ? () => {} : onClose} label={`Forget ${who}`} title={`Forget ${clip(who, 60)}`} width={520} initialFocus={field} footer={
      <><span className="kcr-merge-warn"><Icon name="alert" size={14} sw={1.9} />This can't be undone.</span><span className="kcr-grow" /><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={!right} onClick={() => void forget()}>Forget for good</Button></>}>
      <form className="kcr-form kcr-forget" onSubmit={(e) => { e.preventDefault(); void forget(); }}>
        <p>For when someone asks you to delete everything you hold about them.</p>
        <section aria-labelledby={`${id}a`}>
          <h3 id={`${id}a`} className="kcr-h">What goes</h3>
          <ul>
            <li>Their record, everything on it, and its history</li>
            <li>{counts.data?.length ? <>{listed(counts.data)}</> : counts.data ? "Any notes, comments, calls and files (there are none now)" : "Their notes, comments, calls, files and places in lists"}</li>
            <li>Emails and meetings with nobody else outside your team on them, and anything waiting to be sent to them</li>
            <li>AI summaries, notices and chats with Ask that are about them</li>
          </ul>
        </section>
        <section aria-labelledby={`${id}b`}>
          <h3 id={`${id}b`} className="kcr-h">What stays</h3>
          <ul>
            <li>Emails and meetings other people were on, without this person's name or address</li>
            <li>What your team wrote elsewhere. A note, comment, call, file or field on another record can still name them, and so can a task. Search for their name to find any</li>
            <li>A one-way code of their address, so email never brings them back. Nobody can read the address from it</li>
            <li>Whatever is in your team's own mailboxes and calendars. Delete that there</li>
          </ul>
        </section>
        <div className="kcr-field">
          <label className="kcr-label" htmlFor={`${id}t`}>Type <b>{name || "forget"}</b> to confirm</label>
          <input ref={field} id={`${id}t`} className="kfield" value={typed} autoComplete="off" spellCheck={false} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}e` : undefined} disabled={busy} onChange={(e) => { setTyped(e.target.value); setError(null); }} />
          {error && <p id={`${id}e`} className="kcr-err" role="alert">{error}</p>}
        </div>
      </form>
    </Sheet>
  );
}
export default ForgetPerson;
