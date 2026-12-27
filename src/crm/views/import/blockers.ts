import type { Attribute } from "../../../../supabase/functions/_shared/crm/types";
import { nameAttr } from "./engine";

/** Attributes a new record needs that a name alone doesn't give: a deal's stage and owner. */
export function blockers(attrs: Attribute[]): Attribute[] {
  const name = nameAttr(attrs)?.id;
  return attrs.filter((a) => a.required && a.defaultValue === null && !a.archived && a.id !== name);
}
