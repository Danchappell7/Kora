/* ============================================================
   KANBO CRM — Campaigns: a page of code, as it's pasted or as a file: is it
   one, what's in it, and is there too much of it. (Shown in HtmlMode.tsx)
   ============================================================ */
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
