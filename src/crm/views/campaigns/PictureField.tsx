/* ============================================================
   KANBO CRM — Campaigns: pictures. One is drawn again before it goes up:
   never wider than 1,200 px (twice the email, so it's sharp on a good
   screen), always a PNG or a JPEG (some mail apps show nothing else), and
   without where it was taken. A GIF goes as it is, or it would stop moving.
   A tall one goes up in pieces, cut between the lines: Outlook on Windows
   shows no more than 1,728 px of a picture. Its own copy on this computer
   shows while it's on its way, and one that doesn't arrive can be tried
   again.
   ============================================================ */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Piece } from "../../../../supabase/functions/_shared/campaigns/types";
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
/** About what a picture should weigh: an email full of heavy ones opens slowly on a phone. (`FINE`: a whole design, whose words are in the picture and mustn't go fuzzy) */
const AIM = 200 * 1024;
export const FINE = 600 * 1024;
/** The most and the least a piece of a tall one can be, in px. */
export const TALLEST = 1700;
const SHORTEST = 200;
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
/** The picture made `w` by `h`, or only what's in it from `top` down, `tall` px of it. */
const drawn = (img: HTMLImageElement, w: number, h: number, paper?: string, top = 0, tall = h): HTMLCanvasElement => {
  const c = document.createElement("canvas");
  c.width = w; c.height = tall;
  const x = c.getContext("2d");
  if (!x) throw new Error("no canvas");
  if (paper) { x.fillStyle = paper; x.fillRect(0, 0, w, tall); }
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
  x.drawImage(img, 0, -top, w, h);
  return c;
};
const seeThrough = (img: HTMLImageElement): boolean => { const d = drawn(img, 64, 64).getContext("2d")!.getImageData(0, 0, 64, 64).data; for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true; return false; };
const saved = (c: HTMLCanvasElement, type: "image/png" | "image/jpeg", quality?: number) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b && b.size && b.type === type ? ok(b) : no(new Error("no blob"))), type, quality));

/** Where to cut one that's too tall: the top of each piece after the first. `stir`: how much goes on in a row of dots, 0 when it's all one colour. Looking up from the most a piece can be, the first row like that, so no line of words is cut through. When there's none, the calmest. */
export function cutsOf(h: number, stir: (y: number) => number): number[] {
  const cuts: number[] = [];
  for (let top = 0; h - top > TALLEST; top = cuts[cuts.length - 1]) {
    let at = Math.min(top + TALLEST, h - SHORTEST), least = Infinity;
    for (let y = at; least > 1 && y >= top + TALLEST / 2; y--) {
      // rather a multiple of 8: at half the size those are whole dots, also on a screen set to 125%, and no line shows between the pieces
      const s = (stir(y) + 1) * ((y - top) % 8 ? 1.2 : 1);
      // (in a photo one row is much like another: it isn't worth more pieces to go up for next to nothing)
      if (s < least * 0.9) { least = s; at = y; }
    }
    cuts.push(at);
  }
  return cuts;
}
/** What `cutsOf` asks, looked up in the picture itself, a strip at a time: some browsers can't hold the whole of a tall one. */
const stirOf = (img: HTMLImageElement, w: number, h: number) => {
  const STRIP = 128; let top = Infinity, dots = new Uint8ClampedArray(0);
  return (y: number): number => {
    if (y < top || y >= top + STRIP) { top = Math.max(0, y - STRIP + 1); dots = drawn(img, w, h, undefined, top, STRIP).getContext("2d")!.getImageData(0, 0, w, STRIP).data; }
    let all = 0;
    // each dot against the next one (a step this small is a soft blend, or what a JPEG leaves around things)
    for (let i = (y - top) * w * 4, end = i + (w - 1) * 4; i < end; i++) { const step = Math.abs(dots[i] - dots[i + 4]); if (step > 6) all += step; }
    return all;
  };
};

/** What goes up, from top to bottom: one, or several when it's tall and needn't stay `whole`. */
async function prepared(file: File, wide: number, fine: boolean, whole: boolean): Promise<Ready[]> {
  const mime = avatarMime(file), stem = file.name.replace(/\.[^.]*$/, "").slice(0, 80) || "picture";
  if (mime === "image/svg+xml") throw new Error("Mail apps don’t show SVG pictures. Save it as a PNG and add that.");
  if (!mime.startsWith("image/")) throw new Error(`“${file.name}” isn’t a picture. Choose a PNG, JPG or GIF.`);
  if (file.size <= 0) throw new Error("That file is empty. Choose another picture.");
  const img = await pixels(file).catch(() => { throw new Error(/hei[cf]/.test(mime) ? "This browser can’t open HEIC photos. Save it as a JPG and add that." : "Kanbo couldn’t open that picture. Try another PNG or JPG."); });
  if (mime === "image/gif") {
    if (file.size > PICTURE_MAX) throw new Error("That GIF is over 5 MB. Make it shorter or smaller, then add it again.");
    return [{ blob: file.type === mime ? file : new Blob([file], { type: mime }), name: `${stem}.gif`, w: img.naturalWidth, h: img.naturalHeight }];
  }
  try {
    const glass = mime !== "image/jpeg" && seeThrough(img);
    for (let scale = Math.min(1, wide / img.naturalWidth), n = 0; n < 8; n++, scale *= 0.8) {
      const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale)), tops = [0, ...(whole ? [] : cutsOf(h, stirOf(img, w, h)))], made: Ready[] = [];
      for (const [i, top] of tops.entries()) {
        const tall = (tops[i + 1] ?? h) - top;
        let best: Blob | null = null;
        if (glass) best = await saved(drawn(img, w, h, undefined, top, tall), "image/png");
        else {
          const flat = drawn(img, w, h, "#ffffff", top, tall);
          for (const q of fine ? [0.86, 0.78] : [0.86, 0.78, 0.7, 0.62]) { best = await saved(flat, "image/jpeg", q); if (best.size <= (fine ? FINE : AIM)) break; }
          // a drawing or a screenshot is sharper as a PNG, and often lighter
          if (mime !== "image/jpeg") { const png = await saved(flat, "image/png"); if (png.size <= Math.max(best!.size * 1.2, fine ? FINE : 60_000)) best = png; }
        }
        if (!best || best.size > PICTURE_MAX) break;
        made.push({ blob: best, name: `${stem}${tops.length > 1 ? `-${i + 1}` : ""}.${best.type === "image/png" ? "png" : "jpg"}`, w, h: tall });
      }
      if (made.length === tops.length) return made;
    }
  } catch { throw new Error("This browser couldn’t get that picture ready. Try a smaller one, or another browser."); }
  throw new Error("That picture stays over 5 MB however small it’s made. Save it as a JPG and add that.");
}
/** What goes up, in one piece. Throws an Error whose words can be shown as they are. (`fine`: a whole design, with words in it) */
export const preparePicture = async (file: File, wide = PICTURE_WIDE, fine = false): Promise<Ready> => (await prepared(file, wide, fine, true))[0];
/** The same, and a tall one in pieces of at most 1,700 px that belong one under the other. */
export const preparePieces = (file: File, wide = PICTURE_WIDE, fine = false): Promise<Ready[]> => prepared(file, wide, fine, false);

/* ------------------------------------------------------------ sending it up */

/** `more`: the rest of a tall one, from the top down. */
export interface Picture { url: string; w: number; h: number; more?: Piece[] }
export interface Upload {
  name: string; /** the one on this computer, to look at meanwhile */ look: string; step: "ready" | "sending"; /** how wide it will be, once that's known */ w?: number; /** in words: it's making slow work of it */ slow?: string;
  error?: string; /** it can't be used at all: trying it again wouldn't help */ refused?: boolean;
}

/** (a TypeError is the browser's way to say there's no line, in words nobody should have to read) */
export const ADRIFT = "It didn’t arrive. Check you’re online and try again.";
/** Pictures on their way, by whatever they're for (a block's id). They carry on when another block is chosen. (`whole`: there's room for one address only, so a tall one isn't cut) */
export function useUploads(onDone: (key: string, p: Picture) => void, whole = false) {
  const { backend } = useCrm();
  const [all, setAll] = useState<Record<string, Upload>>({});
  // (`there`: where the pieces are that did arrive, so trying again sends only the rest)
  const files = useRef(new Map<string, { file: File; wide?: number; fine?: boolean; run: number; look: string; ready?: Ready[]; there: string[] }>()), runs = useRef(0), done = useRef(onDone);
  done.current = onDone;
  // (nobody's left to hand it to: what's under way finds its file gone, and says nothing)
  useEffect(() => { const mine = files.current; return () => { for (const f of mine.values()) URL.revokeObjectURL?.(f.look); mine.clear(); }; }, []);

  const drop = useCallback((key: string) => {
    const f = files.current.get(key);
    if (!f) return;
    files.current.delete(key); URL.revokeObjectURL?.(f.look);
    setAll(({ [key]: _gone, ...rest }) => rest);
  }, []);
  const go = useCallback(async (key: string) => {
    const f = files.current.get(key);
    if (!f) return;
    const run = (f.run = ++runs.current), mine = () => files.current.get(key)?.run === run;
    const say = (u: Partial<Upload>) => { if (mine()) setAll((a) => ({ ...a, [key]: { ...a[key], name: f.file.name, look: f.look, step: "ready", error: undefined, refused: undefined, slow: undefined, ...u } })); };
    say({});
    let r: Ready[], slow = 0;
    try { r = f.ready ??= whole ? [await preparePicture(f.file, f.wide, f.fine)] : await preparePieces(f.file, f.wide, f.fine); } catch (e) { say({ error: errorText(e, "Kanbo couldn’t open that picture. Try another PNG or JPG."), refused: true }); return; }
    if (!mine()) return;
    const w = r[0].w;
    try {
      say({ step: "sending", w });
      slow = window.setTimeout(() => say({ step: "sending", w, slow: `Still going. It’s ${formatSize(r.reduce((n, p) => n + p.blob.size, 0))}.` }), 8000);
      for (let i = 0; i < r.length && mine(); i += 4) {
        const sent = await Promise.allSettled(r.slice(i, i + 4).map(async (p, n) => { f.there[i + n] ??= await backend.mktUploadPicture(p.blob, p.name); }));
        for (const s of sent) if (s.status === "rejected") throw s.reason;
      }
      if (!mine()) return;
      const [first, ...more] = r.map((p, i): Piece => ({ url: f.there[i], w: p.w, h: p.h }));
      done.current(key, more.length ? { ...first, more } : first);
      drop(key);
    } catch (e) { say({ w, error: e instanceof TypeError ? ADRIFT : errorText(e, ADRIFT) }); }
    finally { window.clearTimeout(slow); }
  }, [backend, drop, whole]);
  const start = useCallback((key: string, file: File, wide?: number, fine?: boolean) => {
    drop(key);
    files.current.set(key, { file, wide, fine, run: 0, look: typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : "", there: [] });
    void go(key);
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
  /** another place to choose from, next to "Choose a picture" */ beside?: ReactNode;
  /** the designer looks after its own uploads, so they outlive this field. (Without them it sends one itself, never in pieces: it has room for one address) */ uploads?: { up: Upload | undefined; start(f: File): void; again(): void; drop(): void };
}
/** A picture, chosen or dropped here, with the words for it. */
export function PictureField({ label, url, onPicture, alt, onAlt, told, wide, paper = "#ffffff", hint, disabled, beside, uploads }: PictureFieldProps) {
  const own = useUploads((_k, p) => onPicture(p), true), id = useId(), [over, setOver] = useState(false);
  const u = uploads ?? { up: own.all.one, start: (f: File) => own.start("one", f, wide), again: () => void own.again("one"), drop: () => own.drop("one") };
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
            {beside}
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
