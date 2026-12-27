/* KANBO CRM — the message box every email, template and step is written in: words, and their formatting. */
import { TokenField } from "../../kit";
import { isFormatted, type Words } from "./rich";

export function WordsField({ label, words, onWords, tokens, placeholder, rows, disabled }: { label: string; words: Words; onWords(w: Words): void; tokens: { token: string; label: string; group?: string }[]; placeholder?: string; rows?: number; disabled?: boolean }) {
  // words with nothing special about them are kept as plain text only, so they still match what was there before
  return <TokenField rich label={label} value={words.body} html={words.html} onChange={(body, html) => onWords({ body, html: isFormatted(html) ? html! : null })} tokens={tokens} multiline rows={rows} placeholder={placeholder} disabled={disabled} />;
}
/** Puts the cursor in the message, before anything already there. */
export const focusWords = (root: HTMLElement | null | undefined): boolean => {
  const el = root?.querySelector<HTMLElement>('.kce-write [contenteditable="true"], .kce-write textarea');
  el?.focus({ preventScroll: true });
  return !!el;
};
