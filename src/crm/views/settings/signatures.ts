/* A mailbox's signatures and which one new emails start with. */
import { mailHtmlText, textToMailHtml } from "../../../../supabase/functions/_shared/crm/mailHtml";
import type { CrmMailbox, MailSignature } from "../../../../supabase/functions/_shared/crm/types";

/** One from before they had names becomes the first. */
export function signaturesOf(m: Pick<CrmMailbox, "signature" | "signatures" | "defaultSignature">): { list: MailSignature[]; usual: string | null } {
  if (m.signatures?.length) return { list: m.signatures, usual: m.signatures.some((x) => x.id === m.defaultSignature) ? m.defaultSignature! : null };
  return m.signature.trim() ? { list: [{ id: "first", name: "My signature", html: textToMailHtml(m.signature) }], usual: "first" } : { list: [], usual: null };
}
/** Its words, for a glance at it and for emails sent as plain text. */
export const wordsOf = (x: Pick<MailSignature, "html"> | undefined): string => (x ? mailHtmlText(x.html) : "");
