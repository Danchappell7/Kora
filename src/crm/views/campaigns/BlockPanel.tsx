/* ============================================================
   KANBO CRM — Campaigns: everything about one block except its words, which
   are written in the email itself. What people change most is at the top;
   what's around the block (colour behind it, space above and below) is last.
   ============================================================ */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { addressOf, contrast, inkOn } from "../../../../supabase/functions/_shared/campaigns/render";
import type { Align, Block, BrandLook, ButtonBlock, CanvaPlace, ColumnsBlock, HeadingBlock, ImageBlock, Problem, SocialBlock, TextBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon, IconButton, Segmented, Toggle } from "../../../components/primitives";
import { afterPress } from "./afterPress";
import { Glyph, nameOf, rove, SOCIAL } from "./blocks";
import { ColourField, legible, mixed, toHex } from "./ColourField";
import { InCanva } from "./InCanva";
import { PictureField, type Picture, type Upload } from "./PictureField";
import "./designer.css";

/* ------------------------------------------------------------ links */

export function LinkField({ label, value, onChange, onDone, placeholder = "yourname.com/page", hint, disabled, inputRef }: { label: string; value: string; onChange(v: string): void; /** they've finished with it: the address as it's sent, or "" */ onDone?(to: string): void; placeholder?: string; hint?: ReactNode; disabled?: boolean; inputRef?: React.RefObject<HTMLInputElement> }) {
  const id = useId(), [left, setLeft] = useState(true);
  /** as it's sent: "acme.com/times" gets its https, an email address its mailto (null: it wouldn't be sent) */
  const to = addressOf(value);
  // (only once they've finished: half an address isn't a mistake)
  const bad = left && !!value.trim() && !to;
  return (
    <div className="kcm-d-stack">
      <label htmlFor={id} className="kcm-d-label">{label}</label>
      <div className="kcm-d-link">
        <input ref={inputRef} id={id} className="kfield" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={2000} value={value} placeholder={placeholder} disabled={disabled} aria-invalid={bad || undefined} aria-describedby={bad || hint ? `${id}-n` : undefined}
          onFocus={() => setLeft(false)} onChange={(e) => { setLeft(false); onChange(e.target.value); }} onBlur={(e) => { const box = e.currentTarget; afterPress((later) => { if (!later || document.activeElement !== box) setLeft(true); }); if (to && to !== value) onChange(to); if (to || !value.trim()) onDone?.(to ?? ""); }} onKeyDown={(e) => { if (e.key !== "Enter" || e.nativeEvent.isComposing) return; if (value.trim() && !to) setLeft(true); else e.currentTarget.blur(); }} />
        {to && <a className="kcm-d-open" href={to} target="_blank" rel="noopener noreferrer" title="Try it in a new tab" aria-label={`Try the link: ${to}`}><Icon name="arrowUpRight" size={14} sw={1.75} /></a>}
      </div>
      {bad ? <p id={`${id}-n`} className="kcm-d-bad" role="alert">{value.includes("{{") ? "A link is the same for everybody, so it can’t have a field in it." : "That isn’t an address. It should look like yourname.com/page."}</p> : hint && <p id={`${id}-n`} className="kcm-d-hint">{hint}</p>}
    </div>
  );
}

/* ------------------------------------------------------------ small controls */

const Row = ({ label, children }: { label: string; children: ReactNode }) => <div className="kcm-d-row"><span className="kcm-d-label">{label}</span>{children}</div>;
const SIDES: { v: Align; name: string }[] = [{ v: "left", name: "Left" }, { v: "center", name: "Middle" }, { v: "right", name: "Right" }];
export function AlignField({ value, onChange }: { value: Align; onChange(v: Align): void }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <Row label="Alignment">
      <div ref={box} className="kcm-d-few" role="group" aria-label="Alignment" onKeyDown={(e) => rove(e, box.current, 3)}>
        {SIDES.map((s) => <button key={s.v} type="button" tabIndex={s.v === value ? 0 : -1} aria-pressed={s.v === value} aria-label={s.name} title={s.name} onClick={() => onChange(s.v)}><Glyph name={`align-${s.v}`} /></button>)}
      </div>
    </Row>
  );
}
function Slide({ label, value, own, min, max, step = 1, unit = "px", onChange }: { label: string; value: number | undefined; /** what it is until somebody says */ own: number; min: number; max: number; step?: number; unit?: string; onChange(v: number | undefined): void }) {
  const id = useId(), now = value ?? own;
  return (
    <div className="kcm-d-row">
      <label htmlFor={id} className="kcm-d-label">{label}</label>
      <span className="kcm-d-slide">
        <input id={id} type="range" min={min} max={max} step={step} value={now} style={{ "--at": `${((now - min) / (max - min)) * 100}%` } as React.CSSProperties} aria-valuetext={`${now} ${unit === "%" ? "per cent" : "pixels"}`} onChange={(e) => onChange(Number(e.target.value))} />
        {value === undefined || value === own ? <output htmlFor={id}>{now}{unit === "%" ? "%" : ""}</output> : <button type="button" className="kcm-d-was" title={`Back to ${own}`} aria-label={`${label}: ${now}. Back to ${own}`} onClick={() => onChange(undefined)}>{now}{unit === "%" ? "%" : ""}</button>}
      </span>
    </div>
  );
}
const SPLITS: { v: ColumnsBlock["split"]; name: string; at: number }[] = [{ v: "half", name: "The same", at: 12 }, { v: "left", name: "Left one wider", at: 15 }, { v: "right", name: "Right one wider", at: 9 }];
function SplitField({ value, onChange }: { value: ColumnsBlock["split"]; onChange(v: ColumnsBlock["split"]): void }) {
  const box = useRef<HTMLDivElement>(null);
  return (
    <Row label="Widths">
      <div ref={box} className="kcm-d-few" role="group" aria-label="Widths" onKeyDown={(e) => rove(e, box.current, 3)}>
        {SPLITS.map((s) => <button key={s.v} type="button" tabIndex={s.v === value ? 0 : -1} aria-pressed={s.v === value} aria-label={s.name} title={s.name} onClick={() => onChange(s.v)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d={`M${s.at} 5v14`} /></svg></button>)}
      </div>
    </Row>
  );
}

function SocialField({ block, onChange }: { block: SocialBlock; onChange(links: SocialBlock["links"], tag?: string): void }) {
  const box = useRef<HTMLDivElement>(null), fresh = useRef<string | null>(null);
  const left = SOCIAL.filter((s) => !block.links.some((l) => l.kind === s.kind));
  useEffect(() => { if (!fresh.current) return; box.current?.querySelector<HTMLInputElement>(`[data-social="${fresh.current}"] input`)?.focus(); fresh.current = null; }, [block.links]);
  const now = useRef(block.links);
  now.current = block.links;
  const say = (i: number, p: Partial<SocialBlock["links"][number]>) => { now.current = now.current.map((l, n) => (n === i ? { ...l, ...p } : l)); onChange(now.current, `social-${i}`); };
  /** "tiktok.com/@us" put in the wrong line is still TikTok (once it's all there: a line that changes its name under the cursor is worse, or one to add that moves from under a press). */
  const done = (i: number, to: string) => { let host = ""; try { host = new URL(to).hostname.replace(/^www\./, ""); } catch { /* nothing, or an email address */ } const kind = host && left.find((s) => s.host.test(host))?.kind; if (kind) afterPress(() => { if (now.current[i]?.url === to && !now.current.some((l) => l.kind === kind)) say(i, { kind }); }); };
  return (
    <div ref={box} className="kcm-d-social">
      {block.links.map((l, i) => {
        const s = SOCIAL.find((x) => x.kind === l.kind)!;
        return (
          <div key={i} data-social={l.kind} className="kcm-d-social-row">
            <LinkField label={s.name} value={l.url} placeholder={s.like} onChange={(url) => say(i, { url })} onDone={(to) => done(i, to)} />
            <IconButton size="sm" icon="x" label={`Take off ${s.name}`} onClick={() => onChange(block.links.filter((_, n) => n !== i))} />
          </div>
        );
      })}
      {left.length > 0 && (
        <div className="kcm-d-chips" role="group" aria-label="Add a link">
          {left.map((s) => <button key={s.kind} type="button" onClick={() => { fresh.current = s.kind; onChange([...block.links, { kind: s.kind, url: "" }]); }}><Icon name="plus" size={12} sw={2} />{s.name}</button>)}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ the panel */

/** What a block holds of a picture, all of it: another one takes the whole place of the one before, pieces, design and all. */
export const ofPicture = (p: (Picture & { canva?: CanvaPlace }) | null): Pick<ImageBlock, "url" | "w" | "h" | "more" | "canva"> => ({ url: p?.url ?? "", w: p?.w, h: p?.h, more: p?.more, canva: p?.canva });

/** The space above and below each block, as the email draws it when nobody has said (email.ts). */
export type Room = { top: number; bottom: number };

export interface BlockPanelProps {
  block: Block; look: BrandLook; /** the colour behind the block when it has none of its own */ behind: string; room: Room;
  onChange(to: Block, /** in words, for Undo */ what: string, tag?: string): void;
  problems: Problem[];
  uploads: { up: Upload | undefined; start(f: File): void; again(): void; drop(): void };
  /** choose one out of Canva: a picture for this block, or the latest of the one that's in it */ onCanva?(latest?: CanvaPlace): void;
  /** the words themselves, where they can't be written in the email (a phone) */ words?: ReactNode;
  /** duplicate, delete and the rest */ actions?: ReactNode;
}
const SIZES = { heading: [{ value: "s", label: "Small" }, { value: "m", label: "Medium" }, { value: "l", label: "Large" }], text: [{ value: "s", label: "Small" }, { value: "m", label: "Normal" }, { value: "l", label: "Large" }] } as const;

export function BlockPanel({ block, look, behind, room, onChange, problems, uploads, onCanva, words, actions }: BlockPanelProps) {
  // (the same sums the email is drawn with, so what's said here is what's there)
  const t = look.theme, id = block.id, on = toHex(block.fill ?? "") ?? behind, usual = inkOn(on, t.ink);
  const set = <T extends Block>(b: T, p: Partial<T>, what: string, tag?: string) => onChange({ ...b, ...p }, what, tag ? `${id}-${tag}` : undefined);
  const colours = { theme: t, brandName: look.name };
  /** Words nobody could read, and the press that puts it right. */
  const faint = (ink: string | undefined, back: string, least: number, fix: () => void) => !ink || contrast(ink, back) >= least ? null
    : <p className="kcm-d-faint"><Icon name="alert" size={14} sw={1.75} /><span>These words are hard to read on this colour. <button type="button" className="kck-link" onClick={fix}>Make them readable</button></span></p>;

  const wording = (b: HeadingBlock | TextBlock) => {
    // (big letters are easier to read)
    const least = b.type === "heading" && b.size !== "s" ? 3 : 4.5;
    return (<>
      <Row label="Size"><Segmented ariaLabel="Size" value={b.size ?? "m"} options={[...SIZES[b.type]]} onChange={(size) => set(b, { size } as Partial<typeof b>, "changing the size")} /></Row>
      <AlignField value={b.align ?? "left"} onChange={(align) => set(b, { align } as Partial<typeof b>, "moving the words across")} />
      <ColourField label="Colour" {...colours} value={b.color} auto={{ hex: usual, words: "Automatic" }} onChange={(color) => set(b, { color } as Partial<typeof b>, "changing a colour", "color")}
        note={faint(b.color, on, least, () => set(b, { color: legible(b.color!, on, least) } as Partial<typeof b>, "changing a colour"))} />
    </>);
  };
  const pressing = (b: ButtonBlock) => {
    // (a main colour that can't be told from what's behind the button is turned round: render.ts)
    const lost = !b.color && contrast(t.accent, on) < 1.4, own = lost ? usual : t.accent, face = b.color ?? own, shows = inkOn(face, lost ? on : "#ffffff");
    return (<>
      <LinkField label="Where it goes" value={b.url} onChange={(url) => set(b, { url }, "changing a link", "url")} />
      {!b.wide && <AlignField value={b.align ?? "left"} onChange={(align) => set(b, { align }, "moving the button across")} />}
      <Toggle checked={!!b.wide} onChange={(wide) => set(b, { wide: wide || undefined }, "changing a button’s width")} label="Full width" />
      <ColourField label="Colour" {...colours} value={b.color} auto={{ hex: own, words: "Automatic" }} onChange={(color) => set(b, { color }, "changing a colour", "color")} />
      <ColourField label="Words" {...colours} value={b.ink} auto={{ hex: shows, words: "Automatic" }} onChange={(ink) => set(b, { ink }, "changing a colour", "ink")} note={faint(b.ink, face, 4.5, () => set(b, { ink: undefined }, "changing a colour"))} />
    </>);
  };
  const picture = (b: ImageBlock) => (<>
    <PictureField label="The picture" url={b.url || null} paper={on} alt={b.alt} told={problems.some((p) => /words to stand in/.test(p.message))} uploads={uploads} onAlt={(alt) => set(b, { alt }, "describing a picture", "alt")}
      beside={onCanva && <Button size="sm" disabled={!!uploads.up} onClick={() => onCanva()}>Choose from Canva</Button>}
      onPicture={(p: Picture | null) => set(b, ofPicture(p), p ? "adding a picture" : "taking off a picture")} />
    {b.canva && <div className="kcm-cv-of"><p>“{b.canva.title}”{b.canva.page > 1 ? `, page ${b.canva.page},` : ""} in Canva</p>{onCanva && <InCanva design={b.canva} onLatest={() => onCanva(b.canva)} />}</div>}
    <LinkField label="Where it goes when pressed" placeholder="Nowhere" value={b.link ?? ""} onChange={(link) => set(b, { link: link || undefined }, "changing a link", "link")} />
    <Slide label="Width" unit="%" min={10} max={100} step={5} own={100} value={b.width} onChange={(width) => set(b, { width: width === 100 ? undefined : width }, "resizing a picture", "width")} />
    {(b.width ?? 100) < 100 && <AlignField value={b.align ?? "center"} onChange={(align) => set(b, { align }, "moving a picture across")} />}
  </>);

  const main = () => {
    switch (block.type) {
      case "heading": case "text": return wording(block);
      case "button": return pressing(block);
      case "image": return picture(block);
      case "logo": return (<>
        {!look.logoUrl && <p className="kcm-d-hint">{look.name} has no logo yet, so its name stands in for it. Add one under Settings.</p>}
        {look.logoUrl && <Slide label="Width" min={40} max={320} step={4} own={LOGO_WIDE} value={block.width} onChange={(width) => set(block, { width }, "resizing the logo", "width")} />}
        <AlignField value={block.align ?? "center"} onChange={(align) => set(block, { align }, "moving the logo across")} />
        <LinkField label="Where it goes when pressed" placeholder="Nowhere" value={block.link ?? ""} onChange={(link) => set(block, { link: link || undefined }, "changing a link", "link")} />
      </>);
      case "divider": return <ColourField label="Colour" {...colours} value={block.color} auto={{ hex: mixed(usual, on, 0.15), words: "Automatic" }} onChange={(color) => set(block, { color }, "changing a colour", "color")} />;
      case "space": return <Slide label="Height" min={4} max={120} step={4} own={32} value={block.height} onChange={(height) => set(block, { height: height ?? 32 }, "changing a space", "height")} />;
      case "social": return (<>
        <SocialField block={block} onChange={(links, tag) => set(block, { links }, tag ? "changing a link" : links.length > block.links.length ? "adding a link" : "taking off a link", tag)} />
        <AlignField value={block.align ?? "center"} onChange={(align) => set(block, { align }, "moving the links across")} />
      </>);
      case "columns": return (<>
        <SplitField value={block.split} onChange={(split) => set(block, { split }, "changing the columns")} />
        <button type="button" className="kcm-d-swap" onClick={() => set(block, { left: block.right, right: block.left, split: block.split === "left" ? "right" : block.split === "right" ? "left" : "half" }, "swapping the columns")}><Glyph name="across" size={14} />Swap them over</button>
      </>);
    }
  };
  return (
    <div className="kcm-d-props" data-type={block.type}>
      <header className="kcm-d-head"><Glyph name={block.type} /><h3>{nameOf(block.type)}</h3>{actions}</header>
      {problems.map((p, i) => <p key={i} className="kcm-d-problem" data-level={p.level}><Icon name="alert" size={14} sw={1.75} /><span>{p.message}</span></p>)}
      {words}
      <div className="kcm-d-part">{main()}</div>
      <div className="kcm-d-part">
        <ColourField label="Background" kind="behind" {...colours} value={block.fill} auto={{ hex: null, words: "None" }} onChange={(fill) => set(block, { fill }, "changing a colour", "fill")} />
        {block.type !== "space" && <>
          <Slide label="Space above" min={0} max={80} step={4} own={room.top} value={block.top} onChange={(top) => set(block, { top }, "changing the space", "top")} />
          <Slide label="Space below" min={0} max={80} step={4} own={room.bottom} value={block.bottom} onChange={(bottom) => set(block, { bottom }, "changing the space", "bottom")} />
        </>}
      </div>
    </div>
  );
}
/** How wide a logo is until somebody says, in px (email.ts). */
export const LOGO_WIDE = 140;
