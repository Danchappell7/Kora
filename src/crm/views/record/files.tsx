/* ============================================================
   KANBO CRM: a record's files. Drop them anywhere on the tab, watch
   each one go up, look at pictures and PDFs without leaving. 25 MB each.
   A link to something kept elsewhere sits among them. F2 renames.
   A note's own pictures stay in the note.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import type { CrmFile, CrmRecord, Id } from "../../../../supabase/functions/_shared/crm/types";
import { Button, EmptyState, Icon, IconButton, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { elsewhere } from "../../../lib/native";
import { useCrm, useWrong } from "../../data/store";
import { MemberChip, Menu, Pop, RelTime, Skeleton } from "../../kit";
import type { MenuItem } from "../../contracts";
import { poke, sayError, useAround, useDeleteWithUndo, useQuickSave, useWithoutGone } from "./around";
import { Fail } from "./bits";
import { fileSize, plural } from "./dates";
import { useReport } from "../../shell/useReport";
import { useTakePhoto } from "../../../components/TakePhoto";

export const MAX_FILE = 25 * 1024 * 1024;
const isImage = (f: Pick<CrmFile, "mime" | "name">) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(f.mime);
const isPdf = (f: Pick<CrmFile, "mime" | "name">) => f.mime === "application/pdf" || /\.pdf$/i.test(f.name);
const kindWord = (f: Pick<CrmFile, "mime" | "name">) => (isImage(f) ? "IMG" : isPdf(f) ? "PDF" : (/\.([a-z0-9]{1,4})$/i.exec(f.name)?.[1] ?? "FILE").toUpperCase());

/** Where a link goes: only ever a proper https address (the server refuses anything else; this never trusts it). */
export const linkOf = (f: Pick<CrmFile, "url">): string | null => (f.url && /^https:\/\/[^\s<>"]+$/i.test(f.url) ? f.url : null);
const siteOf = (url: string): string => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
/** "docs.google.com/x" and "http://…" become the https address someone meant; anything else isn't one. */
export function readLink(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  const full = /^https:\/\//i.test(t) ? t : /^http:\/\//i.test(t) ? t.replace(/^http/i, "https") : /^[a-z][a-z0-9+.-]*:/i.test(t) ? null : `https://${t}`;
  if (!full || /[<>"]/.test(full)) return null;
  try { const u = new URL(full); return /\.[a-z]{2,}$/i.test(u.hostname) ? full : null; } catch { return null; }
}

interface Going { key: string; file: File; state: "waiting" | "sending" | "failed"; error?: string }

/** Sends files two at a time; what fails stays listed with its reason and a Retry. */
function useUploads(recordId: string, onSaved: (f: CrmFile) => void) {
  const crm = useCrm();
  const toast = useToast();
  const [going, setGoing] = useWrong<Going[]>([], "It didn’t upload.");
  const [batch, setBatch] = useState({ done: 0, of: 0 });
  const saved = useRef(onSaved); saved.current = onSaved;
  const active = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const set = (key: string, p: Partial<Going> | null) => { if (alive.current) setGoing((l) => (p ? l.map((g) => (g.key === key ? { ...g, ...p } : g)) : l.filter((g) => g.key !== key))); };
  useEffect(() => {
    const next = going.find((g) => g.state === "waiting");
    if (!next || active.current >= 2) return;
    active.current++;
    set(next.key, { state: "sending" });
    crm.backend.uploadFile(recordId, next.file).then(
      (f) => { saved.current(f); set(next.key, null); if (alive.current) setBatch((b) => ({ ...b, done: b.done + 1 })); },
      (e) => set(next.key, { state: "failed", error: sayError(e) }),
    ).finally(() => { active.current--; if (alive.current) setGoing((l) => [...l]); });
  }, [going, crm, recordId]);
  useEffect(() => { if (!going.length && batch.of) { const t = window.setTimeout(() => setBatch({ done: 0, of: 0 }), 1200); return () => window.clearTimeout(t); } }, [going.length, batch.of]);
  // leaving mid-upload: the browser asks first
  const busy = going.some((g) => g.state !== "failed");
  useEffect(() => {
    if (!busy) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [busy]);
  const add = useCallback((files: File[]) => {
    const ok = files.filter((f) => f.size > 0 && f.size <= MAX_FILE), big = files.filter((f) => f.size > MAX_FILE), empty = files.filter((f) => f.size === 0);
    if (big.length) toast.error(big.length === 1 ? `${big[0].name} is over 25 MB, so it wasn't added.` : `${big.length} files are over 25 MB, so they weren't added.`);
    if (empty.length) toast.error(`${empty[0].name} is empty, so it wasn't added.`);
    if (!ok.length) return;
    setGoing((l) => [...l, ...ok.map((file, i): Going => ({ key: `${Date.now()}-${i}-${file.name}`, file, state: "waiting" }))]);
    setBatch((b) => ({ done: b.done, of: b.of + ok.length }));
  }, [toast]);
  return { going, batch, add, retry: (k: string) => set(k, { state: "waiting", error: undefined }), forget: (k: string) => { set(k, null); setBatch((b) => ({ ...b, of: Math.max(0, b.of - 1) })); } };
}

function Thumb({ file }: { file: CrmFile }) {
  const crm = useCrm();
  const [src, setSrc] = useState<string | null>(null);
  const link = linkOf(file), image = !link && isImage(file) && file.size < 8 * 1024 * 1024;
  useEffect(() => { if (!image) return; let live = true; crm.backend.fileUrl(file).then((u) => { if (live) setSrc(u); }, () => {}); return () => { live = false; }; }, [crm, file, image]);
  if (link) return <span className="kcr-thumb" aria-hidden="true"><Icon name="link" size={16} sw={1.75} /></span>;
  return <span className="kcr-thumb" aria-hidden="true">{src ? <img src={src} alt="" loading="lazy" onError={() => setSrc(null)} /> : <span>{kindWord(file)}</span>}</span>;
}

/** A picture or a PDF, over the page. Left and right go through the record's files. */
function Preview({ file, files, onFile, onClose }: { file: CrmFile; files: CrmFile[]; onFile(f: CrmFile): void; onClose(): void }) {
  const crm = useCrm();
  const [url, setUrl] = useWrong<{ id: string; src?: string; error?: string }>({ id: "" }, "Close it and try again.");
  // a browser (or this site's own rules) may refuse to show a PDF inside the page: then it opens in a tab instead
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let live = true;
    setBlocked(false);
    crm.backend.fileUrl(file).then((src) => { if (live) setUrl({ id: file.id, src }); }, (e) => { if (live) setUrl({ id: file.id, error: sayError(e) }); });
    const refused = (e: SecurityPolicyViolationEvent) => { if (/frame|child|object|default/.test(e.effectiveDirective)) setBlocked(true); };
    document.addEventListener("securitypolicyviolation", refused);
    return () => { live = false; document.removeEventListener("securitypolicyviolation", refused); };
  }, [crm, file]);
  const i = files.findIndex((f) => f.id === file.id), step = (n: number) => { const f = files[(i + n + files.length) % files.length]; if (f) onFile(f); };
  const src = url.id === file.id ? url.src : undefined, error = url.id === file.id ? url.error : undefined;
  return (
    <Sheet open onClose={onClose} label={file.name} title={file.name} width={960} footer={
      <>
        <span className="kcr-quiet">{fileSize(file.size)}</span><span className="kcr-grow" />
        {files.length > 1 && <><IconButton icon="arrowLeft" label="Previous file" onClick={() => step(-1)} /><IconButton icon="arrowRight" label="Next file" onClick={() => step(1)} /></>}
        {src && <a className="kbtn" data-variant="secondary" data-size="md" href={src} target="_blank" rel="noopener noreferrer"><Icon name="arrowUpRight" size={16} sw={1.75} />Open {elsewhere()}</a>}
      </>}>
      <div className="kcr-preview" onKeyDown={(e) => { if (files.length > 1 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { e.preventDefault(); step(e.key === "ArrowLeft" ? -1 : 1); } }}>
        {error ? <EmptyState size="sm" title="This file didn't open" body={error} />
          : !src ? <span className="kspin" role="status" aria-label="Opening" />
            : isImage(file) ? <img src={src} alt={file.name} />
              : isPdf(file) && !blocked ? <iframe src={src} title={file.name} />
                : <EmptyState size="sm" title={isPdf(file) ? `Open it ${elsewhere()}` : "No preview for this kind of file"} body={isPdf(file) ? "This PDF can't be shown inside the page." : `Open it ${elsewhere()} to download it.`} />}
      </div>
    </Sheet>
  );
}

/** A web address and what to call it. */
function AddLink({ onAdd, onClose }: { onAdd(name: string, url: string): Promise<string | null>; onClose(): void }) {
  const [url, setUrl] = useState(""), [name, setName] = useState("");
  const [error, setError] = useWrong(), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const at = readLink(url);
    if (!at) { setError("Paste the link's full address, like https://docs.example.com/plan."); return; }
    setBusy(true);
    const wrong = await onAdd(name.trim() || siteOf(at), at);
    setBusy(false);
    if (wrong) setError(wrong); else onClose();
  };
  return (
    <form className="kcr-popform" noValidate onSubmit={(e) => { void submit(e); }}>
      <label className="kcr-label" htmlFor="kcr-linkurl">Link</label>
      <input id="kcr-linkurl" className="kfield" type="url" inputMode="url" autoFocus autoComplete="off" value={url} placeholder="https://" aria-invalid={error ? true : undefined} aria-describedby={error ? "kcr-linkerr" : undefined}
        onChange={(e) => { setUrl(e.target.value); setError(null); }} />
      <label className="kcr-label" htmlFor="kcr-linkname">Name</label>
      <input id="kcr-linkname" className="kfield" autoComplete="off" maxLength={300} value={name} placeholder={(() => { const at = readLink(url); return at ? siteOf(at) : "What it is"; })()} onChange={(e) => setName(e.target.value)} />
      {error && <p className="kcr-err" id="kcr-linkerr" role="alert"><Icon name="alert" size={14} sw={1.75} />{error}</p>}
      <Button type="submit" size="sm" variant="primary" loading={busy}>Add link</Button>
    </form>
  );
}

/** One file or link: its name opens it, F2 or the menu renames it. */
function FileRow({ file: f, canWrite, onShow, onRename, onDelete }: { file: CrmFile; canWrite: boolean; onShow(f: CrmFile): void; onRename(name: string): void; onDelete(): void }) {
  const toast = useToast();
  const crm = useCrm(), report = useReport();
  const [naming, setNaming] = useState(false), [menu, setMenu] = useState(false);
  const more = useRef<HTMLButtonElement>(null), row = useRef<HTMLLIElement>(null), done = useRef(false);
  const link = linkOf(f);
  const start = () => { done.current = false; setNaming(true); };
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    setNaming(false);
    const next = name?.trim();
    if (next && next !== f.name) onRename(next);
    window.setTimeout(() => row.current?.querySelector<HTMLElement>(".kcr-file-name")?.focus(), 0);
  };
  const items: MenuItem[] = [
    { id: "open", label: link ? "Open link" : "Open", icon: "arrowUpRight", onSelect: () => { if (link) window.open(link, "_blank", "noopener,noreferrer"); else onShow(f); } },
    ...(link ? [{ id: "copy", label: "Copy link", icon: "copy", onSelect: () => { void navigator.clipboard?.writeText(link).then(() => toast.success("Link copied"), () => toast.error("The link didn't copy.")); } }] : []),
    ...(report && f.createdBy !== crm.me.id ? [{ id: "report", label: "Report", icon: "flag", divider: true, onSelect: () => report("crm_file", f.id, { by: f.createdBy, text: link ? `${f.name}\n${link}` : f.name }) }] : []),
    ...(canWrite ? [{ id: "rename", label: "Rename", icon: "pen", hint: "F2", onSelect: start }, { id: "delete", label: "Delete", icon: "trash", danger: true, divider: true, onSelect: onDelete }] : []),
  ];
  return (
    <li ref={row} className="kcr-file" onKeyDown={(e) => { if (e.key === "F2" && canWrite && !naming) { e.preventDefault(); start(); } }}>
      <Thumb file={f} />
      <span className="kcr-file-main">
        {naming
          ? <input className="kcr-task-in kcr-file-in" autoFocus aria-label={`Name of ${f.name}`} defaultValue={f.name} maxLength={300}
              // the name without its ending, so typing keeps ".pdf"
              onFocus={(e) => { const dot = link ? -1 : f.name.lastIndexOf("."); e.currentTarget.setSelectionRange(0, dot > 0 ? dot : f.name.length); }}
              onBlur={(e) => finish(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") { e.preventDefault(); finish(e.currentTarget.value); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(null); } }} />
          : link
            ? <a className="kcr-file-name" href={link} target="_blank" rel="noopener noreferrer" title={link}>{f.name}<span className="sr-only"> (opens in a new tab)</span></a>
            : <button type="button" className="kcr-file-name" onClick={() => onShow(f)} title={f.name}>{f.name}</button>}
        <span className="kcr-file-sub">{link ? (siteOf(link) !== f.name && <span className="kcr-file-site">{siteOf(link)}</span>) : <span className="kcr-num">{fileSize(f.size)}</span>}<MemberChip id={f.createdBy} size={14} /><RelTime iso={f.createdAt} /></span>
      </span>
      <IconButton ref={more} icon="more" size="sm" label={`More for ${f.name}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(true)} />
      <Menu anchorRef={more} open={menu} onClose={() => setMenu(false)} items={items} align="end" label={f.name} />
    </li>
  );
}

export function RecordFiles({ record, canWrite, openId }: { record: CrmRecord; canWrite: boolean; /** the one to open first */ openId?: Id | null }) {
  const crm = useCrm();
  const remove = useDeleteWithUndo();
  const side = useAround<CrmFile[]>("files", record.id, (b) => b.files(record.id));
  const quick = useQuickSave();
  const kept = useWithoutGone(side.data);
  const list = useMemo(() => kept?.filter((f) => !f.noteId), [kept]);
  const linkBtn = useRef<HTMLButtonElement>(null);
  const [linking, setLinking] = useState(false);
  const addLink = (name: string, url: string): Promise<string | null> => crm.backend.addFileLink(record.id, { name, url }).then((f) => { side.set((l) => [f, ...(l ?? []).filter((x) => x.id !== f.id)]); return null; }, (e) => sayError(e));
  const up = useUploads(record.id, (f) => side.set((l) => [f, ...(l ?? []).filter((x) => x.id !== f.id)]));
  const photo = useTakePhoto(up.add);
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState<CrmFile | null>(null);
  const wanted = useRef(openId ?? null);
  useEffect(() => { const f = wanted.current && list?.find((x) => x.id === wanted.current); if (f) { wanted.current = null; if (!linkOf(f)) setOpen(f); } }, [list]);
  const input = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const drop = canWrite ? {
    onDragEnter: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); depth.current++; setOver(true); } },
    onDragOver: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } },
    onDragLeave: () => { if (over && --depth.current <= 0) { depth.current = 0; setOver(false); } },
    onDrop: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); depth.current = 0; setOver(false); up.add(Array.from(e.dataTransfer.files)); } },
  } : {};
  const viewable = (list ?? []).filter((f) => !linkOf(f) && (isImage(f) || isPdf(f)));
  const show = (f: CrmFile) => {
    if (isImage(f) || isPdf(f)) { setOpen(f); return; }
    // opened now, inside the click, so nothing blocks it; pointed at the file when its address comes
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    crm.backend.fileUrl(f).then((u) => { if (tab) tab.location.href = u; else setOpen(f); }, () => { tab?.close(); setOpen(f); });
  };
  if (side.state === "error" && !list) return <Fail what="Files" message={side.error} onRetry={side.reload} />;
  const sending = up.going.filter((g) => g.state !== "failed").length;
  return (
    <section className="kcr-tab kcr-files" aria-label="Files" data-over={over || undefined} {...drop}>
      {canWrite && (
        <div className="kcr-tab-head">
          <p className="kcr-quiet kcr-grow" role="status">{sending ? `Uploading, ${up.batch.done} of ${up.batch.of} done` : <><span className="kcr-drop-say">Drop files anywhere here. </span>Up to 25 MB each.</>}</p>
          <Button ref={linkBtn} size="sm" variant="ghost" icon="link" aria-haspopup="dialog" aria-expanded={linking} onClick={() => setLinking(true)}>Add link</Button>
          {photo.take && <Button size="sm" variant="ghost" icon="camera" onClick={photo.take}>Take a photo</Button>}
          <Button size="sm" icon="paperclip" onClick={() => input.current?.click()}>Choose files</Button>
          <Pop anchorRef={linkBtn} open={linking} onClose={() => setLinking(false)} align="end" width={320} label="Add a link"><AddLink onAdd={addLink} onClose={() => setLinking(false)} /></Pop>
          {photo.input}
          <input ref={input} type="file" multiple hidden aria-label="Choose files" onChange={(e) => { up.add(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        </div>
      )}
      {up.going.length > 0 && (
        <ul className="kcr-filelist" aria-label="Uploading">
          {up.going.map((g) => (
            <li key={g.key} className="kcr-file" data-state={g.state}>
              <span className="kcr-thumb" aria-hidden="true">{g.state === "sending" ? <span className="kspin" /> : <Icon name={g.state === "failed" ? "alert" : "clock"} size={16} sw={1.75} />}</span>
              <span className="kcr-file-main"><span className="kcr-file-name">{g.file.name}</span><span className="kcr-file-sub" role={g.state === "failed" ? "alert" : undefined}>{g.state === "failed" ? g.error : g.state === "sending" ? `Uploading ${fileSize(g.file.size)}…` : "Waiting"}</span></span>
              {g.state === "sending" && <span className="kcr-bar" aria-hidden="true" />}
              {g.state === "failed" && <><Button size="sm" onClick={() => up.retry(g.key)}>Try again</Button><IconButton icon="x" size="sm" label={`Forget ${g.file.name}`} onClick={() => up.forget(g.key)} /></>}
            </li>
          ))}
        </ul>
      )}
      {!list ? <Skeleton rows={3} /> : list.length === 0 && !up.going.length
        ? <EmptyState size="sm" art="folder" title="No files yet" body={canWrite ? "Contracts, decks and quotes for this record live here. Drop them in, or add a link to one kept elsewhere." : "Files your team adds show here."} action={canWrite ? <Button size="sm" onClick={() => input.current?.click()}>Choose files</Button> : undefined} />
        : (
          <ul className="kcr-filelist" aria-label={plural(list.length, "file")}>
            {list.map((f) => (
              <FileRow key={f.id} file={f} canWrite={canWrite} onShow={show}
                onRename={(name) => { void quick(side, (l) => l.map((x) => (x.id === f.id ? { ...x, name } : x)), () => crm.backend.renameFile(f.id, name), (l, saved) => l.map((x) => (x.id === f.id ? saved : x))); }}
                onDelete={() => remove({ id: f.id, message: `${f.name} deleted`, commit: () => crm.backend.deleteFile(f.id), left: ["file", f.id], done: () => poke("files", [record.id]) })} />
            ))}
          </ul>
        )}
      {over && <div className="kcr-dropover" aria-hidden="true"><Icon name="paperclip" size={20} sw={1.75} />Drop to add to {record.name}</div>}
      {open && <Preview file={open} files={viewable.some((f) => f.id === open.id) ? viewable : [open]} onFile={setOpen} onClose={() => setOpen(null)} />}
    </section>
  );
}
