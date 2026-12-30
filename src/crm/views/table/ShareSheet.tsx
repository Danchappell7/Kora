/* Share an object or a list: who can see and change it, and a link to what's on screen. */
import { useToast } from "../../../components/Toast";
import { siteOrigin } from "../../../lib/native";
import { Button, Sheet } from "../../../components/primitives/kit";
import type { Access, CrmView } from "../../../../supabase/functions/_shared/crm/types";
import { crmPath, type CrmRoute } from "../../router";
import { AccessEditor } from "../settings/AccessEditor";
import type { Collection } from "./useCollection";

export function ShareSheet({ c, view, to, unsaved, provisional, onClose }: { c: Collection; view: CrmView; /** its address */ to: CrmRoute; unsaved: boolean; /** no view has been saved yet */ provisional: boolean; onClose(): void }) {
  const toast = useToast(), { crm, list, object } = c, what = list ? list.name : object.plural;
  // a view of your own means nothing to anyone else: they get the list or object as they last had it
  const link = view.personal || provisional ? (list ? { page: "list" as const, id: list.id } : { page: "object" as const, slug: object.slug }) : to;
  const save = async (access: Access): Promise<boolean> => {
    try { await crm.act.model((b): Promise<unknown> => (list ? b.saveList({ id: list.id, access }) : b.saveObject({ id: object.id, access }))); return true; } catch { return false; /* the store has said why */ }
  };
  const copy = () => { void (navigator.clipboard ? navigator.clipboard.writeText(siteOrigin() + crmPath(link)) : Promise.reject(new Error("no clipboard"))).then(() => toast.success("Link copied."), () => toast.error("The link couldn't be copied.")); };
  return (
    <Sheet open onClose={onClose} label={`Share ${what}`} title={`Share ${what}`} width={480}
      footer={<><Button icon="link" onClick={copy}>Copy link</Button><Button variant="primary" onClick={onClose}>Done</Button></>}>
      <div className="kct-share">
        <AccessEditor access={(list ?? object).access} what={what} onSave={save} readOnly={c.level < 3 && !crm.isAdmin} plain tasks={!list} extra={list ? `To see ${object.plural.toLowerCase()} in it, they need access to those too.` : "Lists have their own access."} />
        <p className="kct-hint">{view.personal ? `Only you can see the view “${view.name}”, so the link opens ${what} without it.` : unsaved ? "The link opens this view as it was last saved. Save your changes first to pass them on." : "The link works for anyone here with access."}</p>
      </div>
    </Sheet>
  );
}
