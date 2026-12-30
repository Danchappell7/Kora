/* ============================================================
   KANBO CRM — Campaigns: pictures. One is drawn again before it goes up:
   never wider than 1,200 px (twice the email, so it's sharp on a good
   screen), always a PNG or a JPEG (some mail apps show nothing else), and
   without where it was taken. A GIF goes as it is, or it would stop moving.
   Its own copy on this computer shows while it's on its way, and one that
   doesn't arrive can be tried again.
   ============================================================ */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { avatarMime } from "../../../lib/avatarUpload";
import { formatSize } from "../../../lib/mail/mailFrame";
import { Button, Icon } from "../../../components/primitives";
import { cx } from "../../kit/base";
import { useCrm } from "../../data/store";
import { errorText } from "../email/lib";
import { Glyph } from "./blocks";
import "./designer.css";

/* ------------------------------------------------------------ making one ready */

export const PICTURE_WIDE = 1200, PICTURE_MAX = 5 * 1024 * 1024;
/** About what a picture should weigh: an email full of heavy ones opens slowly on a phone. */
const AIM = 200 * 1024;
/** For `<input accept>`. (Without HEIC, an iPhone hands over a JPEG.) */
export const PICTURE_TYPES = "image/png,image/jpeg,image/gif,image/webp";
export interface Ready { blob: Blob; name: string; w: number; h: number }

export const isPicture = (f: File): boolean => avatarMime(f).startsWith("image/");
const pixels = (file: Blob): Promise<HTMLImageElement> => new Promise((ok, no) => {
  const url = URL.createObjectURL(file), img = new Image();
  const end = (fine: boolean) => { window.clearTimeout(t); URL.revokeObjectURL(url); if (fine && img.naturalWidth && img.naturalHeight) ok(img); else no(new Error("unreadable")); };
  const t = window.setTimeout(() => end(false), 15_000);
  img.onload = () => end(true); img.onerror = () => end(false);
  img.src = url;
});
const drawn = (img: HTMLImageElement, w: number, h: number, paper?: string): HTMLCanvasElement => {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext("2d");
  if (!x) throw new Error("no canvas");
  if (paper) { x.fillStyle = paper; x.fillRect(0, 0, w, h); }
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
  x.drawImage(img, 0, 0, w, h);
  return c;
};
const seeThrough = (img: HTMLImageElement): boolean => { const d = drawn(img, 64, 64).getContext("2d")!.getImageData(0, 0, 64, 64).data; for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true; return false; };
const saved = (c: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b && b.size && b.type === type ? ok(b) : no(new Error("no blob"))), type, quality));

/** What goes up. Throws an Error whose words can be shown as they are. */
export async function preparePicture(file: File, wide = PICTURE_WIDE): Promise<Ready> {
  const mime = avatarMime(file), stem = file.name.replace(/\.[^.]*$/, "").slice(0, 80) || "picture";
  if (mime === "image/svg+xml") throw new Error("Mail apps don’t show SVG pictures. Save it as a PNG and add that.");
  if (!mime.startsWith("image/")) throw new Error(`“${file.name}” isn’t a picture. Choose a PNG, JPG or GIF.`);
  if (file.size <= 0) throw new Error("That file is empty. Choose another picture.");
  const img = await pixels(file).catch(() => { throw new Error(/hei[cf]/.test(mime) ? "This browser can’t open HEIC photos. Save it as a JPG and add that." : "Kanbo couldn’t open that picture. Try another PNG or JPG."); });
  if (mime === "image/gif") {
    if (file.size > PICTURE_MAX) throw new Error(`That GIF is ${formatSize(file.size)}, and 5 MB is the most. Make it shorter or smaller, then add it again.`);
    return { blob: file.type === mime ? file : new Blob([file], { type: mime }), name: `${stem}.gif`, w: img.naturalWidth, h: img.naturalHeight };
  }
  try {
    const glass = mime !== "image/jpeg" && seeThrough(img);
    for (let scale = Math.min(1, wide / img.naturalWidth), n = 0; n < 8; n++, scale *= 0.8) {
      const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
      let best: Blob | null = null;
      if (glass) best = await saved(drawn(img, w, h), "image/png");
      else {
        const flat = drawn(img, w, h, "#ffffff");
        for (const q of [0.86, 0.78, 0.7, 0.62]) { best = await saved(flat, "image/jpeg", q); if (best.size <= AIM) break; }
        // a drawing or a screenshot is sharper as a PNG, and often lighter
        if (mime !== "image/jpeg") { const png = await saved(flat, "image/png"); if (png.size <= Math.max(best!.size * 1.2, 60_000)) best = png; }
      }
      if (best && best.size <= PICTURE_MAX) return { blob: best, name: `${stem}.${best.type === "image/png" ? "png" : "jpg"}`, w, h };
    }
  } catch { throw new Error("This browser couldn’t get that picture ready. Try a smaller one, or another browser."); }
  throw new Error("That picture stays over 5 MB however small it’s made. Save it as a JPG and add that.");
}

/* ------------------------------------------------------------ sending it up */

export interface Picture { url: string; w: number; h: number }
export interface Upload {
  name: string; /** the one on this computer, to look at meanwhile */ look: string; step: "ready" | "sending"; /** how wide it will be, once that's known */ w?: number; /** in words: it's making slow work of it */ slow?: string;
  error?: string; /** it can't be used at all: trying it again wouldn't help */ refused?: boolean;
}

/** (a TypeError is the browser's way to say there's no line, in words nobody should have to read) */
const ADRIFT = "It didn’t arrive. Check you’re online and try again.";
/** Pictures on their way, by whatever they're for (a block's id). They carry on when another block is chosen. */
export function useUploads(onDone: (key: string, p: Picture) => void) {
  const { backend } = useCrm();
  const [all, setAll] = useState<Record<string, Upload>>({});
  const files = useRef(new Map<string, { file: File; run: number; look: string }>()), runs = useRef(0), done = useRef(onDone);
  done.current = onDone;
  // (nobody's left to hand it to: what's under way finds its file gone, and says nothing)
  useEffect(() => { const mine = files.current; return () => { for (const f of mine.values()) URL.revokeObjectURL?.(f.look); mine.clear(); }; }, []);

  const drop = useCallback((key: string) => {
    const f = files.current.get(key);
    if (!f) return;
    files.current.delete(key); URL.revokeObjectURL?.(f.look);
    setAll(({ [key]: _gone, ...rest }) => rest);
  }, []);
  const go = useCallback(async (key: string, wide?: number) => {
    const f = files.current.get(key);
    if (!f) return;
    const run = (f.run = ++runs.current), mine = () => files.current.get(key)?.run === run;
    const say = (u: Partial<Upload>) => { if (mine()) setAll((a) => ({ ...a, [key]: { ...a[key], name: f.file.name, look: f.look, step: "ready", error: undefined, refused: undefined, slow: undefined, ...u } })); };
    say({});
    let r: Ready, slow = 0;
    try { r = await preparePicture(f.file, wide); } catch (e) { say({ error: errorText(e, "Kanbo couldn’t open that picture. Try another PNG or JPG."), refused: true }); return; }
    if (!mine()) return;
    try {
      say({ step: "sending", w: r.w });
      slow = window.setTimeout(() => say({ step: "sending", w: r.w, slow: `Still going. It’s ${formatSize(r.blob.size)}.` }), 8000);
      const url = await backend.mktUploadPicture(r.blob, r.name);
      if (!mine()) return;
      done.current(key, { url, w: r.w, h: r.h });
      drop(key);
    } catch (e) { say({ w: r.w, error: e instanceof TypeError ? ADRIFT : errorText(e, ADRIFT) }); }
    finally { window.clearTimeout(slow); }
  }, [backend, drop]);
  const start = useCallback((key: string, file: File, wide?: number) => {
    drop(key);
    files.current.set(key, { file, run: 0, look: typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : "" });
    void go(key, wide);
  }, [drop, go]);
  return { all, start, again: go, drop };
}

/* ------------------------------------------------------------ the field */

/** Opens the computer's own chooser. */
export function ChooseFile({ onFile, children, className, disabled, label }: { onFile(f: File): void; children: ReactNode; className?: string; disabled?: boolean; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (<>
    <Button size="sm" className={className} disabled={disabled} aria-label={label} onClick={() => input.current?.click()}>{children}</Button>
    <input ref={input} type="file" accept={PICTURE_TYPES} hidden tabIndex={-1} aria-hidden="true" data-kcm-file="" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} />
  </>);
}

export function Progress({ up, onFile, onAgain, onDrop }: { up: Upload; onFile(f: File): void; onAgain(): void; onDrop(): void }) {
  return up.error
    ? <div className="kcm-d-up" data-bad="" role="alert"><p>{up.error}</p><span>{up.refused ? <ChooseFile onFile={onFile}>Choose another</ChooseFile> : <Button size="sm" onClick={onAgain}>Try again</Button>}<Button size="sm" variant="ghost" onClick={onDrop}>Leave it</Button></span></div>
    : <div className="kcm-d-up" role="status"><p>{up.slow ?? (up.step === "ready" ? "Getting it ready…" : "Uploading…")}</p><i className="kcm-d-bar" data-step={up.step} aria-hidden="true" /></div>;
}

export interface PictureFieldProps {
  label: string; url: string | null; onPicture(p: Picture | null): void;
  /** the words that stand in for it. Leave `onAlt` out where they're known (a logo's are the brand's name). */ alt?: string; onAlt?(alt: string): void; /** that there are none yet has been said already */ told?: boolean;
  /** the widest it's ever drawn, in px, twice over */ wide?: number; /** what it stands on in the email, whatever this page's own colours are: a dark logo is lost on a dark page */ paper?: string; hint?: ReactNode; disabled?: boolean;
  /** the designer looks after its own uploads, so they outlive this field */ uploads?: { up: Upload | undefined; start(f: File): void; again(): void; drop(): void };
}
/** A picture, chosen or dropped here, with the words for it. */
export function PictureField({ label, url, onPicture, alt, onAlt, told, wide, paper = "#ffffff", hint, disabled, uploads }: PictureFieldProps) {
  const own = useUploads((_k, p) => onPicture(p)), id = useId(), [over, setOver] = useState(false);
  const u = uploads ?? { up: own.all.one, start: (f: File) => own.start("one", f, wide), again: () => void own.again("one", wide), drop: () => own.drop("one") };
  const shown = u.up?.look || url, has = (e: React.DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  return (
    <div className="kcm-d-picture">
      <div className={cx("kcm-d-frame", !shown && "kcm-d-frame-none")} data-over={over || undefined} role="group" aria-label={label}
        onDragOver={(e) => { if (!has(e) || disabled) return; e.preventDefault(); e.stopPropagation(); setOver(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { if (!has(e) || disabled) return; e.preventDefault(); e.stopPropagation(); setOver(false); const f = e.dataTransfer.files[0]; if (f) u.start(f); }}>
        {shown ? <img src={shown} alt="" style={{ background: paper }} data-waiting={u.up ? "" : undefined} /> : <span className="kcm-d-frame-art"><Glyph name="image" size={22} /></span>}
        {u.up ? <Progress up={u.up} onFile={u.start} onAgain={u.again} onDrop={u.drop} /> : (
          <div className="kcm-d-frame-acts">
            <ChooseFile disabled={disabled} onFile={u.start} label={shown ? `Change ${label.toLowerCase()}` : `Choose ${label.toLowerCase()}`}>{shown ? "Change" : "Choose a picture"}</ChooseFile>
            {shown && <Button size="sm" variant="ghost" disabled={disabled} aria-label={`Take off ${label.toLowerCase()}`} onClick={() => onPicture(null)}>Take off</Button>}
          </div>
        )}
      </div>
      {!shown && !u.up && <p className="kcm-d-hint">{hint ?? <><span className="kcm-d-drop">Or drop one here. </span>PNG, JPG or GIF: big ones are made smaller for you.</>}</p>}
      {onAlt && (
        <div className="kcm-d-stack">
          <label htmlFor={id} className="kcm-d-label">What it shows</label>
          <input id={id} className="kfield" value={alt ?? ""} disabled={disabled} maxLength={300} placeholder="Two people stretching in the big studio" aria-describedby={`${id}-n`} onChange={(e) => onAlt(e.target.value)} />
          <p id={`${id}-n`} className="kcm-d-hint">{alt?.trim() || !shown || told ? "Read out to people who can’t see it, and shown until it loads." : <span className="kcm-d-warn"><Icon name="alert" size={12} sw={2} />Say what it shows. Some people never see the picture.</span>}</p>
        </div>
      )}
    </div>
  );
}
