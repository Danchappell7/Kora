/* KANBO CRM, in the phone app: what a business card says and nobody could place, under the form for a new person. Theirs to copy into where it
   belongs; a number or an email address goes there with one press, and is read as one that's typed. Without its country's code, and not as
   they're written here, a number says nothing by itself: then the person says which country. */
import { useState } from "react";
import type { Attribute, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { normalizeValue } from "../../../../supabase/functions/_shared/crm/values";
import { IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { atHome } from "../../../lib/cardCountry";
import { contactsIn, type Contact } from "../../../lib/cardText";
import { useCrm } from "../../data/store";
import { CountryPicker, homeCountry } from "../../kit/editText";

const listOf = (v: Value | null | undefined): string[] => (Array.isArray(v) ? (v as string[]) : typeof v === "string" && v ? [v] : []);

export function OnCard({ lines, phones, emails, values, onSet }: { lines: string[]; phones?: Attribute; emails?: Attribute; values: Values; onSet(a: Attribute, v: Value): void }): JSX.Element {
  const toast = useToast(), crm = useCrm();
  const [which, setWhich] = useState<{ text: string; wrong?: boolean } | null>(null);
  const copy = (line: string) => navigator.clipboard.writeText(line).then(() => toast.success("Copied"), () => toast.error("That couldn't be copied."));
  /** what it would be in its field; null when that can't be said */
  const read = (a: Attribute, text: string, country?: string): string | null => { const r = normalizeValue({ ...a, multi: false }, text, { ...crm.evalCtx(), ...(country ? { country } : {}) }); return r.ok && typeof r.value === "string" ? r.value : null; };
  const put = (a: Attribute, v: string) => {
    const now = listOf(values[a.id]);
    if (!now.includes(v)) onSet(a, a.multi ? [...now, v] : v);
    setWhich(null); toast.success(`Added to ${a.title}`);
  };
  const add = ({ kind, text }: Contact) => {
    const a = kind === "phone" ? phones! : emails!, v = kind === "phone" ? atHome(text, homeCountry()) : read(a, text);
    if (v) put(a, v); else if (kind === "phone") setWhich({ text }); else toast.error("That isn't an email address.");
  };
  const inCountry = (text: string, country: string) => { const v = read(phones!, text, country); if (v) put(phones!, v); else setWhich({ text, wrong: true }); };
  /** nothing to add: there's no field for it, it's full, or it has this one */
  const offered = ({ kind, text }: Contact): boolean => {
    const a = kind === "phone" ? phones : emails, now = a ? listOf(values[a.id]) : [], own = text.replace(/\D/g, "").replace(/^0+/, "");
    return !!a && (a.multi || !now.length) && !now.some((v) => (kind === "phone" ? v.endsWith(own) : v === text));
  };
  return (
    <section className="kcr-oncard" aria-labelledby="kcr-oncard"><h3 className="kcr-h" id="kcr-oncard">Also on the card</h3>
      <ul>{lines.map((l) => {
        const can = contactsIn(l).filter(offered), asks = can.find((c) => c.text === which?.text);
        return (
          <li key={l}><span>{l}</span>
            {can.map((c) => <IconButton key={c.text} icon="plus" size="sm" label={`Add ${c.text} to ${(c.kind === "phone" ? phones : emails)!.title}`} onClick={() => add(c)} />)}
            <IconButton icon="copy" size="sm" label={`Copy ${l}`} onClick={() => void copy(l)} />
            {asks && <div className="kcr-oncard-ask" role="status"><span>{which!.wrong ? "That isn't a number there. Which country is it in?" : "Which country is this number in?"}</span><CountryPicker value={undefined} label="Country of the number" onPick={(code) => { if (code) inCountry(asks.text, code); }} /></div>}
          </li>
        );
      })}</ul>
    </section>
  );
}
