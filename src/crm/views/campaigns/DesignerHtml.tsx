/* ============================================================
   KANBO CRM — Campaigns: an email that was made somewhere else, as code. The
   code on one side, what people will get on the other. What can't go in an
   email (scripts, forms) is taken out as it's sent, and said here in words;
   the code itself is never rewritten under the cursor.
   ============================================================ */
import { useMemo, useRef, useState } from "react";
import { cleanEmailHtml } from "../../../../supabase/functions/_shared/campaigns/email";
import type { Brand, ContactField, Content } from "../../../../supabase/functions/_shared/campaigns/types";
import { Button, Icon, Segmented } from "../../../components/primitives";
import { useDebounced } from "../../kit/base";
import { tokenParts, tokenWords } from "../../kit/tokens";
import { tokensOf } from "./blocks";
import { EmailPreview } from "./Preview";

/** The database keeps this many letters of code at most. (Gmail shows the first 102 KB; the checks say so.) */
export const HTML_MOST = 1_000_000;
const num = (n: number) => n.toLocaleString("en-GB");
const tooMuch = (html: string) => `That’s ${num(html.length)} letters of code, and ${num(HTML_MOST)} is the most. Pictures belong on the web, not inside the code.`;
/** A page of code, rather than words about one. */
export const looksLikeHtml = (s: string): boolean => /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html|head|body|table|center)\b/i.test(s);
export const isPage = (f: File): boolean => /\.html?$/i.test(f.name) || f.type === "text/html";
/** What's in a file of code, or why it can't be used. (An old one may not be UTF-8: read as if it were, it would lose its £ and its accents.) */
export async function readPage(f: File): Promise<{ html: string; trouble?: undefined } | { trouble: string }> {
  if (!isPage(f)) return { trouble: `“${f.name}” isn’t an HTML file. Its name should end in .html.` };
  let raw: ArrayBuffer, html: string;
  try { raw = await f.arrayBuffer(); } catch { return { trouble: "Kanbo couldn’t read that file. Try it again, or paste what’s in it." }; }
  const as = (name: string, strict = false) => new TextDecoder(name, { fatal: strict }).decode(raw);
  try { html = as("utf-8", true); } catch { try { html = as(/charset=["']?([\w-]+)/i.exec(as("windows-1252").slice(0, 4000))?.[1] ?? "windows-1252"); } catch { html = as("windows-1252"); } }
  return html.length > HTML_MOST ? { trouble: tooMuch(html) } : html.trim() ? { html } : { trouble: `There’s nothing in “${f.name}”.` };
}
/** Code that was pasted: null when it can be used. */
export const tooLong = (html: string): string | null => (html.length > HTML_MOST ? tooMuch(html) : null);

export function HtmlMode({ content, brand, fields, onHtml, onBack, readOnly, device, onDevice, narrow }: {
  content: Content; brand: Brand | null; fields: ContactField[]; onHtml(html: string, what: string, tag?: string): void; /** to blocks */ onBack(): void; readOnly?: boolean; device: "desktop" | "phone"; onDevice(d: "desktop" | "phone"): void; narrow: boolean;
}) {
  const html = content.html ?? "", settled = useDebounced(content, 300);
  const [bad, setBad] = useState<string | null>(null), [over, setOver] = useState(false), [side, setSide] = useState<"code" | "look">("code");
  const file = useRef<HTMLInputElement>(null);
  const { removed, swapped } = useMemo(() => { try { return settled.html?.trim() ? cleanEmailHtml(settled.html) : NOTHING; } catch { return NOTHING; } }, [settled.html]);
  const take = async (f: File | undefined) => { if (!f) return; const r = await readPage(f); setBad(r.trouble ?? null); if (r.trouble === undefined) onHtml(r.html, "putting in a file"); };
  const write = (v: string) => { const bad = tooLong(v); setBad(bad && `${bad} Nothing was changed.`); if (!bad) onHtml(v, "changing the HTML", "html"); };
  const note = <div role="status">{removed.length > 0 && (
    <div className="kcm-d-out"><p><Icon name="alert" size={14} sw={1.75} /><b>Taken out before it’s sent</b></p><ul>{removed.map((r) => <li key={r}>{r}</li>)}</ul><Names swapped={swapped} fields={fields} /></div>
  )}</div>;
  const has = (e: React.DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
  return (
    <div className="kcm-d-html" data-narrow={narrow || undefined}>
      {narrow && <div className="kcm-d-html-side"><Segmented ariaLabel="Show" value={side} onChange={setSide} options={[{ value: "code", label: "Code" }, { value: "look", label: "What people get" }]} /></div>}
      {narrow && note}
      <section className="kcm-d-code" aria-label="The code" hidden={narrow && side === "look"} data-over={over || undefined}
        onDragOver={(e) => { if (!has(e) || readOnly) return; e.preventDefault(); setOver(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { if (!has(e) || readOnly) return; e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); }}>
        <header>
          <h3>Your HTML</h3>
          {!readOnly && <><Button size="sm" variant="ghost" onClick={() => file.current?.click()}>Open a file</Button><Button size="sm" variant="ghost" onClick={onBack}>Use blocks instead</Button></>}
          <input ref={file} type="file" accept=".html,.htm,text/html" hidden tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void take(f); }} />
        </header>
        <textarea className="kfield" aria-label="The email’s HTML" spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" placeholder={"Paste the email’s HTML here, or drop the file.\n\nUse {{first_name|there}} for a name. Kanbo adds the unsubscribe links at the bottom."} readOnly={readOnly} value={html} onChange={(e) => write(e.target.value)} />
        {bad && <p className="kcm-d-problem" data-level="stop" role="alert"><Icon name="alert" size={14} sw={1.75} /><span>{bad}</span></p>}
      </section>
      <section className="kcm-d-look" aria-label="What people get" hidden={narrow && side === "code"}>
        {!narrow && <header><h3>What people get</h3><Segmented ariaLabel="Look at it on" value={device} onChange={onDevice} options={[{ value: "desktop", label: "Computer" }, { value: "phone", label: "Phone" }]} /></header>}
        {!narrow && note}
        {html.trim() ? <EmailPreview content={settled} brand={brand} fields={fields} device={narrow ? "phone" : device} /> : <p className="kcm-d-nothing">What people will see shows here.</p>}
      </section>
    </div>
  );
}

const NOTHING: { removed: string[]; swapped: { was: string; now: string }[] } = { removed: [], swapped: [] };
/** Another tool's tag for a name, and which of ours is there instead: whoever pasted it knows if that's right. */
function Names({ swapped, fields }: { swapped: { was: string; now: string }[]; fields: ContactField[] }) {
  const tokens = useMemo(() => tokensOf(fields), [fields]), each = useMemo(() => [...new Map(swapped.map((s) => [`${s.was}>${s.now}`, s])).values()], [swapped]);
  if (!each.length) return null;
  const says = (now: string) => { const p = tokenParts(now).find((x) => x.token); return p?.token ? `${tokens.some((t) => t.token === p.token) ? tokenWords(p.token, tokens) : p.token}${p.fallback ? `, or “${p.fallback}”` : ""}` : now; };
  return <ul className="kcm-d-names">{each.slice(0, 8).map((s) => <li key={`${s.was}>${s.now}`}><code>{s.was}</code> is now {says(s.now)}</li>)}{each.length > 8 && <li>And {each.length - 8} more</li>}</ul>;
}
