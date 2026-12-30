/* Tests only: pressing and typing as a person would, near enough (focus, then click; "{Escape}" as a key). */
import { act, fireEvent } from "@testing-library/react";
import { mailHtmlText, textToMailHtml } from "../../../../supabase/functions/_shared/crm/mailHtml";

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** The words in a message box, a value as its {{token}}. */
export function wordsIn(el: Element): string {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll<HTMLElement>("[data-token]").forEach((c) => c.replaceWith(c.dataset.token!));
  return mailHtmlText(copy.innerHTML).replace(/\u200b/g, "");
}
export const user = {
  /** Everything in a message box, as if it had been typed; or as formatted HTML. */
  write(el: Element, text: string, html = textToMailHtml(text)) { act(() => { (el as HTMLElement).focus(); el.innerHTML = html; }); fireEvent.input(el); },
  async click(el: Element) {
    // (a press that's kept from it doesn't take the focus)
    if (el instanceof HTMLElement) { if (fireEvent.mouseDown(el) && !(el as HTMLButtonElement).disabled) act(() => el.focus()); fireEvent.mouseUp(el); }
    fireEvent.click(el);
    await settle();
  },
  async type(el: Element, text: string) {
    act(() => (el as HTMLElement).focus());
    const key = /^\{(\w+)\}$/.exec(text)?.[1];
    if (key) { fireEvent.keyDown(el, { key }); fireEvent.keyUp(el, { key }); }
    else fireEvent.change(el, { target: { value: `${(el as HTMLInputElement).value}${text}` } });
    await settle();
  },
};
