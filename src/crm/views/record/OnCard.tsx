/* KANBO CRM, in the phone app: what a business card says and nobody could place, under the form for a new person. Theirs to copy into where it
   belongs; a number or an email address goes there with one press. Without its country's code a number says nothing by itself, however much it looks like
   one from here: then the person says which country, and that one is offered for the others. */
import { useState } from "react";
import type { Attribute, Value, Values } from "../../../../supabase/functions/_shared/crm/types";
import { countryName, normalizeValue, parsePhone } from "../../../../supabase/functions/_shared/crm/values";
import { Button, IconButton } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import { inCountry } from "../../../lib/cardCountry";
import { contactsIn, type Contact } from "../../../lib/cardText";
import { useCrm } from "../../data/store";
import { CountryPicker } from "../../kit/editText";

const listOf = (v: Value | null | undefined): string[] => (Array.isArray(v) ? (v as string[]) : typeof v === "string" && v ? [v] : []);

export function OnCard({ lines, likely = [], phones, emails, values, onSet }: { lines: string[]; /** where a number may be, the likeliest first */ likely?: string[]; phones?: Attribute; emails?: Attribute; values: Values; onSet(a: Attribute, v: Value): void }): JSX.Element {
  const toast = useToast(), crm = useCrm();
  const [which, setWhich] = useState<{ text: string; wrong?: boolean } | null>(null);
  /** the country they've said for one of them, and what became of each */
  const [said, setSaid] = useState<string | null>(null), [added, setAdded] = useState<Record<string, string>>({});
  const copy = (line: string) => navigator.clipboard.writeText(line).then(() => toast.success("Copied"), () => toast.error("That couldn't be copied."));
  const put = (a: Attribute, text: string, v: string) => {
    const now = listOf(values[a.id]);
    if (!now.includes(v)) onSet(a, a.multi ? [...now, v] : v);
    setAdded((x) => ({ ...x, [text]: v })); setWhich(null); toast.success(`Added to ${a.title}`);
  };
  const add = ({ kind, text }: Contact) => {
    if (kind === "phone") { const v = /^\(?\s?(?:\+|00)/.test(text) ? parsePhone(text.replace(/^\(\s?\+/, "+")) : null; if (v) put(phones!, text, v); else setWhich({ text }); return; }
    const r = normalizeValue({ ...emails!, multi: false }, text, crm.evalCtx());
    if (r.ok && typeof r.value === "string") put(emails!, text, r.value); else toast.error("That isn't an email address.");
  };
  const isIn = (text: string, country: string) => { const v = inCountry(text, country, true); if (v) { setSaid(country); put(phones!, text, v); } else setWhich({ text, wrong: true }); };
  /** nothing to add: there's no field for it, it's full, or it has this one */
  const offered = ({ kind, text }: Contact): boolean => {
    const a = kind === "phone" ? phones : emails, now = a ? listOf(values[a.id]) : [], own = text.replace(/\D/g, "").replace(/^0+/, "");
    return !!a && (a.multi || !now.length) && !now.some((v) => (kind === "phone" ? v === added[text] || v.endsWith(own) : v === text));
  };
  return (
    <section className="kcr-oncard" aria-labelledby="kcr-oncard"><h3 className="kcr-h" id="kcr-oncard">Also on the card</h3>
      <ul>{lines.map((l) => {
        const can = contactsIn(l).filter(offered), asks = can.find((c) => c.text === which?.text);
        return (
          <li key={l}><span>{l}</span>
            {can.map((c) => <IconButton key={c.text} icon="plus" size="sm" label={`Add ${c.text} to ${(c.kind === "phone" ? phones : emails)!.title}`} onClick={() => add(c)} />)}
            <IconButton icon="copy" size="sm" label={`Copy ${l}`} onClick={() => void copy(l)} />
            {asks && <div className="kcr-oncard-ask" role="status"><span>{which!.wrong ? "That isn't a number there. Which country is it in?" : "Which country is this number in?"}</span>{said && !which!.wrong && <Button size="sm" onClick={() => isIn(asks.text, said)}>{countryName(said)}</Button>}<CountryPicker value={undefined} label="Country of the number" first={likely} onPick={(code) => { if (code) isIn(asks.text, code); }} /></div>}
          </li>
        );
      })}</ul>
    </section>
  );
}
