/* ============================================================
   KANBO CRM — email with formatting. The plain text is always kept
   beside it. What an email may hold, and how it reads without its
   formatting, is _shared/crm/mailHtml.ts: the same rules the writing box
   and the server use. Nothing here is ever put on the page as HTML: it's
   read apart from the page, and drawn again as our own elements.
   ============================================================ */
import { Fragment, useMemo, type ReactNode } from "react";
import { cleanHref, cleanMailHtml, escapeHtml, mailHtmlText, textToMailHtml } from "../../../../supabase/functions/_shared/crm/mailHtml";
import { renderTokensHtml } from "../../../../supabase/functions/_shared/crm/tokens";
import { FilledText } from "./parts";
import { fillParts, withFallback, type TokenScope } from "./tokens";

export { escapeHtml };
/** Someone else's HTML, down to what an email from here may hold. */
export const cleanHtml = (html: string | null | undefined): string => cleanMailHtml(html);
/** Plain text as paragraphs: a blank line starts a new one. */
export const paragraphs = textToMailHtml;
/** The same words without the formatting. */
export const htmlToText = (html: string | null | undefined): string => (html ? mailHtmlText(html) : "");
const bodyOf = (html: string): HTMLElement => new DOMParser().parseFromString(html, "text/html").body;
/** Anything in it that the plain text can't say? */
export const isFormatted = (html: string | null | undefined): boolean => !!html && /<(b|strong|i|em|u|a|ul|ol|blockquote)[\s>]/i.test(html);

/** Tokens filled in, every value escaped: nothing in a record can become part of the page or a link. */
export const fillHtml = (html: string, scope: TokenScope): string => renderTokensHtml(html, scope).html;

/* ---------------- words: the plain text and its formatted twin, changed together ---------------- */
export interface Words { body: string; html?: string | null }
export const wordsHtml = (w: Words): string => w.html ?? paragraphs(w.body);
export const withWords = (w: Words, path: string, words: string): Words => ({ body: withFallback(w.body, path, words), html: w.html ? withFallback(w.html, path, escapeHtml(words)) : w.html ?? null });
export const addWords = (w: Words, more: Words): Words => (!w.body.trim() ? { body: more.body, html: more.html ?? null }
  : { body: `${w.body.trimEnd()}\n\n${more.body}`, html: w.html || more.html ? `${wordsHtml(w)}${wordsHtml(more)}` : null });

/* ---------------- drawn ---------------- */
/** A link made of a value ("{{company.website}}") goes where it will when it's sent. */
const fillLink = (href: string, scope?: TokenScope): string => (scope && href.includes("{{") ? fillParts(href, scope).map((p) => p.text).join("") : href);
/** Formatted text as our own elements, tokens filled in when there's someone to fill them for. */
export function RichView({ html, scope }: { html: string; scope?: TokenScope }): JSX.Element {
  const root = useMemo(() => bodyOf(cleanHtml(html)), [html]);
  const draw = (parent: Node): ReactNode => [...parent.childNodes].map((n, i) => {
    if (n.nodeType === 3) return scope && /\{\{/.test(n.textContent ?? "") ? <FilledText key={i} text={n.textContent ?? ""} scope={scope} /> : <Fragment key={i}>{n.textContent}</Fragment>;
    const el = n as HTMLElement, kids = draw(el);
    switch (el.tagName) {
      case "BR": return <br key={i} />;
      case "P": return <p key={i}>{el.childNodes.length ? kids : <br />}</p>;
      case "B": case "STRONG": return <strong key={i}>{kids}</strong>;
      case "I": case "EM": return <em key={i}>{kids}</em>;
      case "U": return <u key={i}>{kids}</u>;
      case "UL": return <ul key={i}>{kids}</ul>;
      case "OL": return <ol key={i}>{kids}</ol>;
      case "LI": return <li key={i}>{kids}</li>;
      case "BLOCKQUOTE": return <blockquote key={i}>{kids}</blockquote>;
      case "A": { const href = cleanHref(fillLink(el.getAttribute("href") ?? "", scope)); return href ? <a key={i} href={href} target="_blank" rel="noopener noreferrer">{kids}</a> : <Fragment key={i}>{kids}</Fragment>; }
      default: return <Fragment key={i}>{kids}</Fragment>;
    }
  });
  return <div className="kce-rich">{draw(root)}</div>;
}
