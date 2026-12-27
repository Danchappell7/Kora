/* ============================================================
   KANBO CRM — files going with an email. They go up as soon as they're
   added, so sending never waits longer than it has to. Closing or
   tucking away the window doesn't stop one: it lands on the draft.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { MailFile } from "../../../../supabase/functions/_shared/crm/types";
import { formatSize } from "../../../lib/mail/mailFrame";
import type { ThreadMessage } from "../../data/backend";
import { useCrm } from "../../data/store";
import { getDraft, saveDraft, type Draft } from "./drafts";
import { copyReceived, filesLimit, refuseFile, totalSize } from "./files";
import { errorText } from "./lib";
import type { QuoteRef } from "./quote";
import { Icon, IconButton } from "./ui";

export interface Upload { key: string; name: string; size: number; error?: string; again(): void; /** which of a forwarded email's files it is */ from?: string }
let nth = 0;
type Change = (fn: (d: Draft) => Draft) => void;

export function useUploads({ draft, live, change, each }: { draft: Draft; live: RefObject<Draft>; change: Change; each: boolean }) {
  const crm = useCrm();
  const [list, setList] = useState<Upload[]>([]);
  const now = useRef(list);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const put = useCallback((fn: (l: Upload[]) => Upload[]) => { now.current = fn(now.current); if (alive.current) setList(now.current); }, []);
  const change_ = useRef(change); change_.current = change;
  /** onto the draft: in the window, or where it's kept when the window has gone */
  const land = useCallback((fn: (d: Draft) => Draft) => {
    if (alive.current) { change_.current(fn); return; }
    const kept = live.current && getDraft(live.current.id);
    if (kept) saveDraft(fn(kept));
  }, [live]);

  const run = useCallback((u: { key: string; name: string; size: number; from?: string }, go: () => Promise<MailFile>) => {
    const start = () => {
      put((l) => [...l.filter((x) => x.key !== u.key), { ...u, again: start }]);
      go().then((f) => {
        const wanted = now.current.some((x) => x.key === u.key); // taken off while it was going up
        put((l) => l.filter((x) => x.key !== u.key));
        if (wanted) land((d) => ({ ...d, attachments: [...(d.attachments ?? []), f], filesAt: d.attachments?.length && d.filesAt ? d.filesAt : Date.now(), ...(u.from ? { forwarded: { ...d.forwarded, [u.from]: f.id } } : {}) }));
      }, (e) => put((l) => l.map((x) => (x.key === u.key ? { ...x, error: errorText(e, "It didn't upload.") } : x))));
    };
    start();
  }, [land, put]);

  const onIt = () => [...(live.current?.attachments ?? []), ...now.current];
  /** Takes what it can; says why about the rest. */
  const add = (files: File[]): string | null => {
    let why: string | null = null;
    for (const f of files) {
      const no = refuseFile(f, onIt(), each);
      if (no) { why ??= no; continue; }
      run({ key: `up-${++nth}`, name: f.name, size: f.size }, () => crm.backend.uploadAttachment(f));
    }
    return why;
  };
  const copy = (q: Pick<QuoteRef, "interactionId" | "messageId">, a: ThreadMessage["attachments"][number]): string | null => {
    if (now.current.some((x) => x.from === a.id)) return null;
    const no = refuseFile(a, onIt(), each);
    if (!no) run({ key: `from-${a.id}`, name: a.name, size: a.size, from: a.id }, () => copyReceived(crm.backend, q, a));
    return no;
  };
  const stop = (key: string) => put((l) => l.filter((x) => x.key !== key));
  const busy = list.filter((u) => !u.error), failed = list.filter((u) => !!u.error);
  return { list, busy, failed, add, copy, stop, total: totalSize([...(draft.attachments ?? []), ...busy]) };
}

/** The files on this email, those still going up, and a forwarded email's own to choose from. */
export function FileList({ draft, uploads, each, from, onTake, onRemove }: {
  draft: Draft; uploads: ReturnType<typeof useUploads>; each: boolean;
  /** the files on the email being forwarded */ from: ThreadMessage["attachments"];
  onTake(a: ThreadMessage["attachments"][number], on: boolean): void; onRemove(f: MailFile): void;
}) {
  const taken = new Set(Object.values(draft.forwarded ?? {}));
  const own = (draft.attachments ?? []).filter((f) => !taken.has(f.id)), up = uploads.list.filter((u) => !u.from);
  if (!own.length && !up.length && !from.length) return null;
  const limit = filesLimit(each), many = (draft.attachments?.length ?? 0) + uploads.busy.length;
  return (
    <section className="kce-attach" aria-label="Files on this email">
      {from.length > 0 && (
        <fieldset className="kce-attach-from">
          <legend>From the email you're forwarding</legend>
          {from.map((a) => {
            const u = uploads.list.find((x) => x.from === a.id), have = draft.forwarded?.[a.id], on = !!have && have !== "off";
            return (
              <div key={a.id} className="kce-attach-row">
                <label><input type="checkbox" checked={on} onChange={(e) => onTake(a, e.target.checked)} /><span className="kce-attach-name">{a.name}</span><span className="kce-attach-size">{formatSize(a.size)}</span></label>
                {u && !u.error && <span className="kspin" role="status" aria-label={`Adding ${a.name}`} />}
                {u?.error && <span className="kce-attach-bad" role="alert">{u.error} <button type="button" className="kce-link" onClick={u.again}>Try again</button></span>}
              </div>);
          })}
        </fieldset>)}
      {(own.length > 0 || up.length > 0) && (
        <ul className="kce-files">
          {own.map((f) => <li key={f.id} className="kce-file"><Icon name="paperclip" size={13} /><b title={f.name}>{f.name}</b><span>{formatSize(f.size)}</span><IconButton size="sm" icon="x" label={`Take off ${f.name}`} onClick={() => onRemove(f)} /></li>)}
          {up.map((u) => <li key={u.key} className="kce-file" data-bad={u.error ? "" : undefined}>
            {u.error ? <Icon name="alert" size={13} /> : <i className="kspin" role="status" aria-label={`Uploading ${u.name}`} />}
            <b title={u.name}>{u.name}</b>
            {u.error ? <em role="alert">{u.error}</em> : <span>{formatSize(u.size)}</span>}
            {u.error && <button type="button" className="kce-link" onClick={u.again}>Try again</button>}
            <IconButton size="sm" icon="x" label={u.error ? `Take off ${u.name}` : `Stop ${u.name}`} onClick={() => uploads.stop(u.key)} />
          </li>)}
        </ul>)}
      {(many > 1 || uploads.total > limit) && <p className="kce-quiet" data-over={uploads.total > limit || undefined}>{many} files, {formatSize(uploads.total)} of {formatSize(limit).replace(".0", "")}{uploads.total > limit ? ". Take something off, or share a link instead." : ""}</p>}
    </section>
  );
}

/** Files dropped anywhere on the window, or pasted into it. */
export function useDropFiles(onFiles: (f: File[]) => void, on: boolean) {
  const [over, setOver] = useState(false);
  const has = (e: React.DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  return {
    over: over && on,
    props: on ? {
      onDragOver: (e: React.DragEvent) => { if (!has(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setOver(true); },
      onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
      onDrop: (e: React.DragEvent) => { if (!has(e)) return; e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); },
      onPasteCapture: (e: React.ClipboardEvent) => {
        const files = [...(e.clipboardData?.files ?? [])];
        if (!files.length || e.clipboardData.getData("text/plain").trim()) return; // copied words often come with a picture of themselves
        e.preventDefault(); e.stopPropagation(); onFiles(files);
      },
    } : {},
  };
}
