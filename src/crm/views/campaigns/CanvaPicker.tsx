/* ============================================================
   KANBO CRM — Campaigns: "Choose from Canva", one sheet for every way a
   design comes in: their own Canva once it's connected, or a file from
   it. An email comes in whole, anything else as a picture of each page.
   Nothing changes until all of it is here, and what did arrive isn't
   asked for twice.
   ============================================================ */
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode, type RefObject } from "react";
import type { CanvaDesign, CanvaJob, CanvaPlace } from "../../../../supabase/functions/_shared/campaigns/types";
import type { IsoTime } from "../../../../supabase/functions/_shared/crm/types";
import { CrmError, type CrmBackend } from "../../data/backend";
import { useCrm, useWrong } from "../../data/store";
import { RelTime, Skeleton } from "../../kit";
import { useDebounced } from "../../kit/base";
import { errorText } from "../email/lib";
import { Notice, useLooks } from "../email/parts";
import { Button, EmptyState, Icon, Meter, Segmented, Sheet } from "../email/ui";
import { useNarrow } from "../workflows/hooks";
import { Glyph } from "./blocks";
import { ASK_MS, QUICK_MS, within } from "./campaignModel";
import { asItCame, bringInEmail, bringInPictures, dropped, MAIL_FILES, openMail, withFrom, without, type Dropped, type Going, type Opened, type Up } from "./mailFile";
import type { Picture } from "./PictureField";
import { CANVA, useCanva } from "./useCanva";
import "./designer.css";
import "./canva.css";

/** A picture that knows which page of which design it is. */
export type Placed = Picture & { canva?: CanvaPlace };
export type Brought = { kind: "email"; html: string; name: string } | { kind: "pictures"; pictures: Placed[]; name: string };
export interface CanvaPickerProps {
  /** it's for a picture: a whole email can't go in there */ only?: "pictures";
  /** what's said first, when it takes the place of something */ instead?(kind: Brought["kind"]): string | null;
  /** these were dropped, or chosen already */ files?: Dropped[] | Promise<Dropped[]>;
  /** the newer version of one that's here (`page`: null when it isn't known which) */ latest?: { id: string; page: number | null; title: string };
  /** a newer file of one that came as a file */ byFile?: boolean;
  /** Puts it where it belongs. When that doesn't work (it rejects) they can try again without waiting for Canva once more. `off`: they stopped it, or closed the sheet, while it was being put there. */ onBrought(b: Brought, off: AbortSignal): void | Promise<void>;
  onClose(): void;
}

/* ---------------- fetching it ---------------- */
/** One thing on its way in, and how far it's got. */
interface Work {
  design?: { id: string; title: string; /** none: it isn't known yet */ pages: number[]; at?: IsoTime }; files?: Dropped[] | Promise<Dropped[]>;
  /** yes, in place of what's there · yes, without the pictures that aren't in it */ agreed?: boolean; without?: boolean;
  job?: string; email?: boolean; of?: number; blobs: Blob[]; opened?: Opened; there: Map<string, string>; made: Map<File, Picture>; brought?: Brought;
}
const work = (w: Pick<Work, "design" | "files">): Work => ({ ...w, blobs: [], there: new Map(), made: new Map() });
type Say = (words: string, going?: Going) => void;
/** How long one picture, or one file of Canva's, may take on a slow line. */
const FILE_MS = 120_000;
const NOT_THEIRS = "It isn’t in the Canva you’re connected to: it may be somebody else’s, or gone. Download it where it is, and bring in the new file.";
const INSTEAD = "It takes the place of the version that’s here now, and you can undo it. If anything in it has changed, Kanbo asks again where its buttons go, with the old addresses one press away.";
const UNTITLED = "Untitled design", WHOLE = "This one is a whole email. Bring it in from Add, or start a new campaign with it.", FLAT = "That’s only a picture of it. Choose HTML and images in Canva, so its words stay words and its buttons work.";
const nf = (n: number) => n.toLocaleString("en-GB");
const notAll = (failed: { path: string; why: string }[]) => `${failed.length === 1 ? `“${failed[0].path}” didn’t come in.` : `${nf(failed.length)} of its pictures didn’t come in.`} ${failed[0].why}`;
const lessWords = (n: number) => `Bring it in without ${n === 1 ? "it" : "them"}`;
const lineGone = (e: unknown) => e instanceof CrmError && e.code === "OFFLINE";
const still = (s: AbortSignal) => { if (s.aborted) throw new Error("stopped"); };
const pause = (ms: number, s: AbortSignal) => new Promise<void>((ok, no) => { const t = window.setTimeout(ok, ms); s.addEventListener("abort", () => { window.clearTimeout(t); no(new Error("stopped")); }, { once: true }); });

/** Asks until Canva has made it, each time by the name it got last: what couldn't be made one way is made another, under a new one. (Kanbo waits a while with each answer.) A line that drops for a moment doesn't end it. */
async function untilMade(backend: CrmBackend, first: Pick<CanvaJob, "job" | "ready" | "files" | "looks">, s: AbortSignal, slow?: () => void, began = Date.now()): Promise<Pick<CanvaJob, "job" | "files" | "looks">> {
  let j = first;
  for (let wait = 500, missed = 0; !j.ready; wait = Math.min(wait * 1.5, 4_000)) {
    if (Date.now() - began > 15_000) slow?.();
    await pause(wait, s);
    if (Date.now() - began > 10 * 60_000) throw new CrmError("UNKNOWN", "Canva hasn’t made the file yet. Try again in a few minutes.");
    try { j = await within(ASK_MS, backend.mktCanvaExport({ job: j.job })); missed = 0; } catch (e) { if (!lineGone(e) || ++missed > 2) throw e; }
  }
  return j;
}
/** A design, as if its file had been dropped here. */
async function fromCanva(backend: CrmBackend, w: Work, d: NonNullable<Work["design"]>, s: AbortSignal, say: Say): Promise<Opened> {
  const began = Date.now();
  if (!w.job) {
    // (how old it is as it's asked for, so it can be told later that it has changed)
    const [now, first] = await Promise.all([within(QUICK_MS, backend.mktCanvaDesign(d.id)).catch(() => null), within(ASK_MS, backend.mktCanvaExport({ design: d.id, pages: d.pages }))]);
    if (now) { d.title = now.title; d.at = now.changedAt; }
    w.job = first.job; w.email = first.kind === "email"; w.of = first.ready ? first.files : 0;
    still(s);
  }
  if (!w.of) { const made = await untilMade(backend, { job: w.job, ready: false, files: 0 }, s, () => say("Canva is still making the file. A big design takes a minute or two."), began); w.job = made.job; w.of = made.files || 1; }
  while (w.blobs.length < w.of) {
    say("Getting it from Canva…", w.of > 1 ? { done: w.blobs.length, of: w.of } : undefined);
    w.blobs.push(await within(FILE_MS, backend.mktCanvaFile(w.job, w.blobs.length)));
    still(s);
  }
  if (!w.email) return { kind: "pictures", name: d.title, files: w.blobs.map((b, i) => new File([b], `${d.title || "design"}-${d.pages[i]}.png`, { type: "image/png" })) };
  const o = await openMail([{ file: new File([w.blobs[0]], "design.zip", { type: "application/zip" }), path: "design.zip" }]);
  if (o.kind === "trouble") { w.blobs = []; throw new CrmError("UNKNOWN", o.words); }
  return o;
}

/* ---------------- the sheet ---------------- */
type Step =
  | { at: "choose"; /** the file part, though their designs are there */ file?: boolean; /** what was wrong with the last one */ no?: string }
  | { at: "pages"; design: CanvaDesign }
  | { at: "instead"; w: Work; name: string; words: string }
  | { at: "lost"; w: Work; lost: string[] }
  | { at: "work"; name: string; words: string; going?: Going }
  | { at: "trouble"; w: Work; words: string; /** Canva doesn't know it, or won't give it to them: only a file helps */ gone?: boolean; /** these pictures can't be used, however often it's tried */ out?: string[] };

export function CanvaPicker(props: CanvaPickerProps): JSX.Element {
  const { only, instead, files, latest, byFile, onClose } = props, host = useRef(props), /** a newer one of a whole email */ whole = !only && (!!byFile || !!latest); host.current = props;
  const { backend } = useCrm(), canva = useCanva(), { connected, data } = canva, demo = backend.kind === "demo";
  const [step, setStep] = useWrong<Step>(files ? { at: "work", name: "Your design", words: "Opening the file…" } : { at: "choose", file: byFile }, "That didn’t work. Try again."), [on, setOn] = useState<number[]>([]), [ended, setEnded] = useState<string | null>(null);
  // what's to be done as soon as it can be, and what's being done now
  const next = useRef<Work | null | undefined>(undefined), doing = useRef<Work | null>(null), stop = useRef<AbortController | null>(null);
  if (next.current === undefined) next.current = files ? work({ files }) : latest ? work({ design: { id: latest.id, title: latest.title, pages: latest.page ? [latest.page] : [] } }) : null;

  const run = async (w: Work): Promise<void> => {
    stop.current?.abort(); doing.current = w;
    const { signal } = (stop.current = new AbortController()), name = () => w.design?.title || (w.opened && w.opened.kind !== "trouble" && w.opened.name) || (w.design ? UNTITLED : "Your design");
    const say: Say = (words, going) => { if (!signal.aborted) setStep({ at: "work", name: name(), words, going }); };
    const up: Up = (blob, file, forCode) => within(FILE_MS, backend.mktUploadPicture(blob, file, forCode)), by = { signal, on: (g: Going) => say("Bringing in the pictures", g) };
    try {
      if (w.design && !w.design.pages.length) {
        // (each page is an email of its own, and a file doesn't say which one it was)
        say("Looking for it in Canva…");
        const d = await within(ASK_MS, backend.mktCanvaDesign(w.design.id));
        if (signal.aborted) return;
        if ((d.pages ?? 1) > 1) return setStep({ at: "pages", design: d });
        w.design.pages = [1];
      }
      if (!w.brought) {
        say(w.design ? "Canva is making the file…" : "Opening the file…");
        const o = (w.opened ??= w.design ? await fromCanva(backend, w, w.design, signal, say) : await Promise.resolve(w.files!).then(openMail, (): Opened => ({ kind: "trouble", words: "Kanbo couldn’t read that file. Try it again." })));
        if (signal.aborted) return;
        if (o.kind === "trouble") return setStep({ at: "choose", file: true, no: o.words });
        if (o.kind === "email" && only) return setStep({ at: "choose", file: !w.design, no: WHOLE });
        if (o.kind === "pictures" && whole) return setStep({ at: "choose", file: true, no: FLAT });
        if (o.kind === "email" && o.lost.length && !w.without) return setStep({ at: "lost", w, lost: o.lost });
        const first = w.agreed ? null : host.current.instead?.(o.kind);
        if (first) return setStep({ at: "instead", w, name: name(), words: first });
        const d = w.design, place = (page: number): CanvaPlace => ({ id: d!.id, page, at: d!.at ?? new Date().toISOString(), title: d!.title || UNTITLED });
        const r = o.kind === "email" ? await bringInEmail(o, up, { ...by, kept: w.there }) : await bringInPictures(o.files, up, { ...by, kept: w.made });
        if (signal.aborted) return;
        if ("failed" in r && o.kind === "email" && r.failed.every((f) => f.refused)) return setStep({ at: "trouble", w, words: notAll(r.failed), out: r.failed.map((f) => f.path) });
        if ("failed" in r) throw new CrmError("UNKNOWN", notAll(r.failed));
        w.brought = "html" in r ? { kind: "email", name: name(), html: asItCame(withFrom(r.html, d ? { by: "canva", ...place(d.pages[0]) } : { by: "file", title: name(), id: o.kind === "email" ? o.id : undefined })) }
          : { kind: "pictures", name: name(), pictures: d ? r.pictures.map((p, i) => ({ ...p, canva: place(d.pages[i]) })) : r.pictures };
      }
      const put = host.current.onBrought(w.brought, signal);
      if (put) await put;
      if (!signal.aborted) host.current.onClose();
    } catch (e) {
      if (signal.aborted) return;
      // what Canva was making is no use any more, unless it was only the line that dropped
      if (!w.opened && !lineGone(e)) { w.job = undefined; w.of = 0; }
      if (w.design) canva.reload();
      const no = latest && !w.opened && e instanceof CrmError ? e.code : "";
      setStep({ at: "trouble", w, gone: no === "CRM_NOT_FOUND" || no === "CRM_FORBIDDEN", words: no === "CRM_NOT_FOUND" ? NOT_THEIRS : e instanceof CrmError ? e.message : "Something went wrong on the way. Try again." });
    }
  };
  useEffect(() => { const w = next.current; if (w && (w.files || connected)) { next.current = null; void run(w); } // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  // closing it stops it. (While Kanbo is being worked on React shows everything twice: then it starts again)
  useEffect(() => () => { stop.current?.abort(); next.current ??= doing.current; }, []);
  // a small file that was dropped is in before a sheet would be worth showing
  const [seen, setSeen] = useState(!files);
  useEffect(() => { const t = window.setTimeout(() => setSeen(true), 300); return () => window.clearTimeout(t); }, []);

  /* each step says what it is, and going back finds what was pressed */
  const box = useRef<HTMLDivElement>(null), head = useRef<HTMLHeadingElement>(null), pressed = useRef<HTMLElement | null>(null), was = useRef(step.at);
  useEffect(() => {
    if (was.current === step.at) return;
    was.current = step.at;
    (step.at !== "choose" ? head.current : pressed.current?.isConnected ? pressed.current : box.current?.querySelector<HTMLElement>("[data-autofocus]"))?.focus();
  }, [step.at]);

  const alone = !!files || !!latest, back = () => setStep({ at: "choose", file: byFile || ("w" in step && !step.w.design) });
  const halt = () => { stop.current?.abort(); if (alone) onClose(); else setStep({ at: "choose", file: !!doing.current?.files }); };
  const begin = (d: CanvaDesign, pages: number[]) => {
    const w = work({ design: { id: d.id, title: d.title, pages, at: d.changedAt } }), words = instead?.(d.kind === "email" ? "email" : "pictures");
    if (words) setStep({ at: "instead", w, name: d.title || UNTITLED, words }); else void run(w);
  };
  const pick = (d: CanvaDesign) => { pressed.current = document.activeElement as HTMLElement | null; setOn([]); if ((d.pages ?? 1) > 1) setStep({ at: "pages", design: d }); else begin(d, [1]); };
  const take = (f: Dropped[] | Promise<Dropped[]>) => { pressed.current = null; void run(work({ files: f })); };
  // a file let go of anywhere on it is that file
  const over = (e: DragEvent) => {
    if (![...(e.dataTransfer?.types ?? [])].includes("Files")) return;
    e.preventDefault(); e.stopPropagation();
    if (step.at === "work") e.dataTransfer.dropEffect = "none"; else if (e.type === "drop") take(dropped(e.dataTransfer)); else e.dataTransfer.dropEffect = "copy";
  };

  // (nobody who only comes with a file, or for the latest of one, waits for the list)
  const ready = !!data?.ready, list = step.at === "choose" && !step.file && connected && !byFile && !next.current, browsing = useRef(false); if (list) browsing.current = true;
  const filePart = (main: boolean) => <FilePart main={main} demo={demo} what={only ?? (whole ? "email" : undefined)} onFiles={take} />, ghost = (words: string, act: () => void) => <Button variant="ghost" onClick={act}>{words}</Button>;
  const go = (words: string, act: () => void, off = false) => <Button variant="primary" disabled={off} onClick={act}>{words}</Button>, by = <span className="kcm-cv-by">Powered by Canva</span>;
  const newer = (latest || byFile) && <p className="kcm-hint">{INSTEAD}</p>;
  let body: ReactNode, foot: ReactNode;
  if (step.at === "choose") {
    // (whoever dropped a file, or is here for a newer one, isn't asked to connect anything)
    const byHand = !ready || byFile || (step.file && (connected || alone));
    body = <>
      {step.no ? <p className="kcm-cv-no" role="alert">{step.no}</p> : newer}
      {!data && canva.state === "loading" && !step.file ? <Skeleton kind="cards" rows={6} label="Looking for your Canva" /> : byHand ? filePart(true) : !connected && <>
        <section className="kcm-cv-part">
          <p>Connect your own Canva to choose from your designs here. Kanbo can look at them, and can’t change anything there.</p>
          {canva.waiting && <p role="status">Canva is open in another tab. Connect it there and this page carries on by itself.</p>}
          {!canva.waiting && (canva.error ?? ended) && <Notice tone="error">{canva.error ?? ended}</Notice>}
          <div><Button variant="primary" loading={canva.busy} {...FIRST} onClick={() => void canva.connect()}>{canva.waiting ? "Open Canva again" : "Connect to Canva"}</Button></div>
        </section>
        <section className="kcm-cv-or"><h3>Or bring in a file</h3>{filePart(false)}</section>
      </>}
      {!data && canva.state === "error" && <p className="kcm-hint" role="status">Kanbo couldn’t look for your Canva. {canva.lost} <button type="button" className="kcm-link" onClick={canva.reload}>Try again</button></p>}
    </>;
    if (!byHand && !connected) foot = by;
    if (connected && !byFile && !latest) foot = <>
      <span className="kcm-cv-who">{data?.name ? `Connected as ${data.name}` : "Connected to Canva"}<button type="button" className="kcm-link" onClick={() => void canva.leave()}>Disconnect</button></span>
      {by}<Button size="sm" onClick={() => setStep({ at: "choose", file: !byHand })}>{byHand ? "Back to your designs" : "Bring in a file instead"}</Button>
    </>;
  } else if (step.at === "pages") {
    const d = step.design, all = Array.from({ length: d.pages ?? 1 }, (_, i) => i + 1), every = on.length === all.length;
    body = <Pages design={d} all={all} on={on} setOn={setOn} head={head} onOne={(n) => begin(d, [n])} />;
    foot = <>{alone ? ghost("Close", onClose) : ghost("Back", back)}{d.kind !== "email" && <>{all.length <= MOST && ghost(every ? "Choose none" : "Choose all", () => setOn(every ? [] : all))}{go(on.length > 1 ? `Bring in ${on.length} pages` : on.length ? `Bring in page ${on[0]}` : "Bring in", () => begin(d, [...on].sort((a, b) => a - b)), !on.length)}</>}</>;
  } else if (step.at === "instead") {
    body = <Part head={head} title={`Bring in “${step.name}”?`}><p>{step.words}</p></Part>;
    foot = <>{ghost("Back", back)}{go("Bring it in", () => { step.w.agreed = true; void run(step.w); })}</>;
  } else if (step.at === "lost") {
    const { lost, w } = step, one = lost.length === 1;
    body = <Part head={head} title={one ? "One of its pictures isn’t there" : `${nf(lost.length)} of its pictures aren’t there`}><p className="kcm-cv-lost">{lost.slice(0, 4).join(", ")}{lost.length > 4 ? ` and ${nf(lost.length - 4)} more` : ""}</p>{!w.design && <><p><span className="kcm-d-drop">Drop the whole ZIP here, or the folder they’re in together.</span><span className="kcm-cv-touch">Choose the whole ZIP.</span></p>{filePart(true)}</>}</Part>;
    foot = <>{ghost(lessWords(lost.length), () => { w.without = true; void run(w); })}{w.design && go("Try again", () => { w.opened = undefined; w.job = undefined; w.blobs = []; void run(w); })}</>;
  } else if (step.at === "work") {
    const { words, going } = step;
    body = <Part head={head} title={step.name}>
      <p role="status">{words}{going ? `, ${nf(going.done)} of ${nf(going.of)}` : ""}</p>
      {going ? <Meter value={going.done} max={going.of} tone="accent" label={words} /> : <i className="kcm-d-bar" data-step="sending" aria-hidden="true" />}
      {newer}
    </Part>;
    foot = <Button onClick={halt}>Stop</Button>;
  } else {
    const { w, out } = step, off = !!w.design && !!data && !connected, file = () => setStep({ at: "choose", file: true });
    body = <Part head={head} title={w.design?.title ? `“${w.design.title}” didn’t come in` : "It didn’t come in"}><p role="alert">{step.words}</p>{!out && w.there.size + w.made.size > 0 && !w.brought && <p>What did arrive isn’t sent again.</p>}</Part>;
    foot = <>{alone ? ghost("Close", onClose) : ghost("Choose another", back)}{latest && !step.gone && ghost("Bring in a new file", file)}
      {step.gone ? go("Bring in a new file", file) : out ? go(lessWords(out.length), () => { if (w.opened?.kind === "email") w.opened = without(w.opened, out); w.without = true; void run(w); }) : off ? go("Connect to Canva", () => { next.current = w; setStep({ at: "choose" }); void canva.connect(); }) : go("Try again", () => void run(w))}</>;
  }
  return (
    <div className="kcm-cv-all" onDragEnter={over} onDragOver={over} onDrop={over}>
      <Sheet open={seen || step.at !== "work"} onClose={onClose} width={760} label="Choose from Canva" title={latest ? "Bring in the latest" : byFile ? "Bring in a new file" : files ? "Bring in a design" : "Choose from Canva"} footer={foot && <div className="kcm-cv-foot">{foot}</div>}>
        <div ref={box} className="kcm-cv" data-at={step.at}>
          {body}
          {/* (it stays while a page is chosen, so coming back finds it as it was) */}
          {browsing.current && connected && <div className="kcm-cv-designs" hidden={!list}><Designs only={only} demo={demo} onPick={pick} onLost={(words) => { setEnded(words); canva.reload(); }} /></div>}
        </div>
      </Sheet>
    </div>
  );
}

/** The one thing to press here: the keys start on it, also when it comes once the sheet is open. */
const FIRST = { autoFocus: true, "data-autofocus": "" };
const Part = ({ head, title, children }: { head: RefObject<HTMLHeadingElement>; title: string; children: ReactNode }) => <section className="kcm-cv-part"><h3 ref={head} tabIndex={-1}>{title}</h3>{children}</section>;

/* ---------------- a file ---------------- */
/** `main`: it's the one thing to do here */
function FilePart({ main, what, demo, onFiles }: { main: boolean; /** it can only be one of these here */ what?: "pictures" | "email"; demo: boolean; onFiles(f: Dropped[]): void }) {
  const one = useRef<HTMLInputElement>(null), all = useRef<HTMLInputElement>(null), [over, setOver] = useState(false);
  const chosen = (e: ChangeEvent<HTMLInputElement>) => { const f = [...(e.target.files ?? [])].map((file) => ({ file, path: file.webkitRelativePath || file.name })); e.target.value = ""; if (f.length) onFiles(f); };
  return (
    <div className="kcm-cv-file">
      <ol>
        <li>In Canva, open the design and choose Share, then Download.</li>
        <li>{what === "pictures" ? "Choose PNG." : what ? "Choose HTML and images." : "For an email, choose HTML and images. For anything else, choose PNG."}</li>
        <li><span className="kcm-d-drop">Drop the file here.</span><span className="kcm-cv-touch">Choose the file here.</span></li>
      </ol>
      <div className="kcm-cv-drop" data-over={over || undefined} onDragEnter={() => setOver(true)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }} onDrop={() => setOver(false)}>
        <Glyph name="image" size={24} />
        <Button variant={main ? "primary" : "secondary"} {...(main && FIRST)} onClick={() => one.current?.click()}>Choose a file</Button>
        <p className="kcm-d-drop">Has your computer opened the ZIP already? Drop its folder, or <button type="button" className="kcm-link" onClick={() => all.current?.click()}>choose it</button>.</p>
      </div>
      {!demo && <p><a className="kcm-link" href={CANVA} target="_blank" rel="noopener noreferrer">Open Canva</a></p>}
      <input ref={one} type="file" accept={MAIL_FILES} multiple hidden tabIndex={-1} aria-hidden="true" data-kcm-cv="file" onChange={chosen} />
      <input ref={all} type="file" multiple hidden tabIndex={-1} aria-hidden="true" data-kcm-cv="folder" {...{ webkitdirectory: "" }} onChange={chosen} />
    </div>
  );
}

/* ---------------- their designs ---------------- */
/** A small picture of Canva's: only looked at, never kept. */
function Look({ src }: { src: string | null | undefined }) {
  const [bad, setBad] = useState<string | null>(null);
  return <span className="kcm-cv-look">{src && src !== bad ? <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBad(src)} /> : <Glyph name="image" size={22} />}</span>;
}
type Kinds = "all" | "email" | "picture";
const WHAT: Record<Kinds, string> = { all: "designs", email: "emails", picture: "pictures" }, HINTS: Record<Kinds, string> = {
  all: "An email comes in as a real email: its words stay words, and its buttons work. Anything else comes in as a picture.",
  email: "These come in as real emails: words stay words, and buttons work.",
  picture: "These come in as a picture. Links in them don’t work, so add a button of your own.",
};
function Designs({ only, demo, onPick, onLost }: { only?: "pictures"; demo: boolean; onPick(d: CanvaDesign): void; /** they didn't come: Canva may have ended it */ onLost(words: string): void }) {
  const { backend } = useCrm(), narrow = useNarrow(), why = useId(), [find, setFind] = useState(""), asked = useDebounced(find.trim(), 300), [kind, setKind] = useState<Kinds>("all");
  const [got, setGot] = useState<{ rows: CanvaDesign[]; next: string | null; find: string } | null>(null), [error, setError] = useWrong(null, "That didn’t load. Try again."), [busy, setBusy] = useState(false), [looks] = useLooks();
  const turn = useRef(0), list = useRef<HTMLUListElement>(null), fresh = useRef(-1), lost = useRef(onLost); lost.current = onLost;
  const load = useCallback(async (after: string | null, quiet = false) => {
    const mine = ++turn.current;
    setBusy(true); if (!quiet) setError(null);
    try {
      const r = await within(ASK_MS, backend.mktCanvaDesigns({ find: asked, after }));
      if (turn.current === mine) setGot((g) => ({ find: asked, next: r.next, rows: after && g ? [...g.rows, ...r.rows.filter((d) => !g.rows.some((x) => x.id === d.id))] : r.rows }));
    } catch (e) { if (turn.current === mine && !quiet) { const words = errorText(e, "Your designs didn’t load. Try again."); setError(words); lost.current(words); } }
    finally { if (turn.current === mine) setBusy(false); }
  }, [backend, asked]);
  useEffect(() => { void load(null); const t = turn; return () => { t.current++; }; }, [load]);
  // back from Canva, where they may have just finished it
  useEffect(() => { if (looks && (got?.rows.length ?? 0) <= 50) void load(null, true); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looks]);

  const rows = (got?.rows ?? []).filter((d) => kind === "all" || d.kind === kind), what = WHAT[kind];
  useEffect(() => { if (fresh.current >= 0 && rows.length > fresh.current) { list.current?.querySelectorAll<HTMLElement>("li > button")[fresh.current]?.focus(); fresh.current = -1; } }, [rows.length]);
  const more = () => { fresh.current = rows.length; void load(got!.next); };
  return (<>
    <div className="kcm-cv-find">
      <input type="search" className="kfield" autoFocus={!narrow} value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search your designs" aria-label="Search your designs" />
      <Segmented<Kinds> ariaLabel="Which designs" value={kind} onChange={setKind} options={[{ value: "all", label: "All" }, ...(only ? [] : [{ value: "email" as const, label: "Emails" }]), { value: "picture", label: "Pictures" }]} />
    </div>
    <p className="kcm-hint" id={why}>{only ? "Each page comes in as a picture. An email is more than that: bring it in from Add, or start a new campaign with it." : HINTS[kind]}</p>
    {error && !got ? <Notice tone="error" action={<Button size="sm" onClick={() => void load(null)}>Try again</Button>}>{error}</Notice>
      : !got ? <Skeleton kind="cards" rows={8} label="Loading your designs" />
        : (<>
          {rows.length > 0 ? (
            <ul ref={list} className="kcm-cv-list" aria-label="Your designs" aria-busy={busy || undefined} data-old={got.find !== asked || undefined}>
              {rows.map((d) => {
                const pages = d.pages ?? 1, whole = d.kind === "email" && !!only, off = whole || d.kind === "no";
                return (
                  <li key={d.id}><button type="button" aria-disabled={off || undefined} aria-describedby={whole ? why : undefined} onClick={() => { if (!off) onPick(d); }}>
                    <Look src={d.look} />
                    <b>{d.title || UNTITLED}</b>
                    <span>{d.kind === "no" ? "Can’t be brought in" : <>{whole ? "A whole email" : d.kind === "email" ? (pages > 1 ? `Email, ${nf(pages)} pages` : "Email") : pages > 1 ? `${nf(pages)} pages` : "Picture"} · <RelTime iso={d.changedAt} /></>}</span>
                  </button></li>
                );
              })}
            </ul>
          ) : got.next === null && (
            <div role="status">{got.find ? <EmptyState size="sm" title={`Nothing by the name “${got.find}”`} body={kind === "all" ? "Try another word from its name." : "Try another word, or look in all of them."} />
              : <EmptyState size="sm" title={`There are no ${what} in your Canva yet`} body="Make one there, and it’s here when you come back." action={!demo && <a className="kcm-link" href={CANVA} target="_blank" rel="noopener noreferrer">Open Canva</a>} />}</div>
          )}
          {error ? <Notice tone="error" action={<Button size="sm" onClick={more}>Try again</Button>}>{error}</Notice>
            : got.next !== null && <div className="kcm-cv-more">{!rows.length && <p role="status">There are no {what} among the newest {nf(got.rows.length)}.</p>}<Button size="sm" loading={busy && fresh.current >= 0} onClick={more}>{rows.length ? "Show more" : "Look further back"}</Button></div>}
        </>)}
  </>);
}

/* ---------------- several pages ---------------- */
/** How many come in at once: every page is a block with a picture of its own. */
const MOST = 20;
/** Their small pictures come once Canva has made them. Until then, and if it doesn't, their numbers will do. */
function Pages({ design: d, all, on, setOn, head, onOne }: { design: CanvaDesign; all: number[]; on: number[]; setOn(on: number[]): void; head: RefObject<HTMLHeadingElement>; onOne(page: number): void }) {
  const { backend } = useCrm(), email = d.kind === "email", full = on.length >= MOST, [looks, setLooks] = useState<string[]>([]);
  useEffect(() => {
    const stop = new AbortController();
    backend.mktCanvaExport({ design: d.id, pages: Array.from({ length: Math.min(d.pages ?? 1, 30) }, (_, i) => i + 1), small: true })
      .then((j) => untilMade(backend, j, stop.signal)).then((j) => { if (!stop.signal.aborted) setLooks(j.looks ?? []); }).catch(() => { /* their numbers, then */ });
    return () => stop.abort();
  }, [backend, d]);
  return (
    <Part head={head} title={`Which ${email ? "page" : "pages"} of “${d.title || UNTITLED}”?`}>
      <p>{email ? "Each page is an email of its own." : `Each page comes in as a picture.${all.length > MOST ? ` Choose up to ${MOST}.` : ""}`}</p>
      <ul className="kcm-cv-list" aria-label="Its pages">
        {all.map((n) => {
          const chosen = on.includes(n);
          return <li key={n}><button type="button" aria-pressed={email ? undefined : chosen} aria-disabled={(!chosen && full) || undefined} onClick={() => { if (email) onOne(n); else if (chosen) setOn(on.filter((x) => x !== n)); else if (!full) setOn([...on, n]); }}><Look src={looks[n - 1]} />{chosen && <i aria-hidden="true"><Icon name="check" size={14} sw={2.5} /></i>}<b>Page {n}</b></button></li>;
        })}
      </ul>
    </Part>
  );
}
