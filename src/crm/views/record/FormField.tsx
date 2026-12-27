/* ============================================================
   KANBO CRM: one field of the new-record form. (Typing on a field that
   opens a picker, and Tab going on to the next, are the kit's.)
   ============================================================ */
import type { Attribute, Value } from "../../../../supabase/functions/_shared/crm/types";
import { ValueField } from "../../kit";

export function FormField({ attr, value, error, autoFocus, onChange }: { attr: Attribute; value: Value | null; error?: string; autoFocus?: boolean; onChange(v: Value | null): void }) {
  return <div className="kcr-formfield"><ValueField attr={attr} value={value} layout="stack" error={error} autoFocus={autoFocus} onChange={onChange} /></div>;
}
