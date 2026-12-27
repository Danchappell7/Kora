/* Someone handed over as the CRM opens: "Add to CRM" on an email in Kanbo's Mail (lib/crmHandover.ts). If their address is
   here already, their page; else a new person, filled in and ready to save. */
import { useEffect, useRef } from "react";
import { nameFor } from "../../../supabase/functions/_shared/crm/sync";
import { takeHanded } from "../../lib/crmHandover";
import { useCrm } from "../data/store";
import { go } from "../router";
import { useOverlays } from "./overlays";

export function Handed() {
  const crm = useCrm(), overlays = useOverlays();
  const latest = useRef(overlays); latest.current = overlays;
  useEffect(() => {
    const who = takeHanded(), people = crm.object("people");
    const attr = (slug: string) => people && crm.attrsOf({ objectId: people.id }).find((a) => a.slug === slug && !a.archived);
    const mail = attr("email_addresses"), name = attr("name");
    if (!who || !people || !mail) return;
    const open = (id: string, replace: boolean) => go({ page: "record", slug: "people", id }, { replace });
    crm.backend.search(who.email, { objectIds: [people.id], limit: 10 })
      .then((found) => found.find((r) => [r.values[mail.id]].flat().some((e) => typeof e === "string" && e.toLowerCase() === who.email)), () => undefined)
      .then((r) => {
        if (r) open(r.id, true);
        else latest.current.createRecord({ objectId: people.id, values: { ...(name ? { [name.id]: nameFor(who) } : {}), [mail.id]: mail.multi ? [who.email] : who.email }, onCreated: (made) => open(made.id, false) });
      });
    // once, as the CRM opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
