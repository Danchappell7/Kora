/* KANBO CRM — Campaigns: what can be done with a campaign from anywhere: a copy, a template, a draft for whoever it never reached, away with it. */
import { useMemo, useState } from "react";
import type { Campaign, CampaignRow, Picked } from "../../../../supabase/functions/_shared/campaigns/types";
import { useToast } from "../../../components/Toast";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import { errorText } from "../email/lib";
import { ASK_MS, contentOf, hadIt, newName, within } from "./campaignModel";

type Named = Pick<CampaignRow, "id" | "name" | "kind">;
export function useCampaignActions() {
  const crm = useCrm(), { backend } = crm, { tz } = crm.evalCtx(), toast = useToast(), confirm = useConfirm();
  const [busy, setBusy] = useState<number | null>(null);
  const acts = useMemo(() => {
    const run = async <T,>(id: number, fn: () => Promise<T>, fail: string): Promise<T | undefined> => { setBusy(id); try { return await within(ASK_MS, fn()); } catch (e) { toast.error(errorText(e, fail)); return undefined; } finally { setBusy(null); } };
    const open = (id: number, replace = false) => go({ page: "campaigns", id: String(id) }, { replace });
    return {
      open,
      /** the same words, look and people, as a new draft */
      copy: async (c: Named): Promise<number | undefined> => {
        const id = await run(c.id, () => backend.mktCopyCampaign(c.id, "once"), "That copy wasn’t made. Try again.");
        if (id) { open(id); toast.success(`This is a copy of “${c.name}”. Nothing has been sent.`); }
        return id;
      },
      /** a draft from a template, with a name of its own; `brandId` for one that has none */
      start: async (t: Named, brandId: number | null = null): Promise<number | undefined> => {
        const made = await run(t.id, async () => { const from = await backend.mktCampaign(t.id); return backend.mktSaveCampaign(null, { kind: "once", name: newName(from.name, tz), brandId: from.brandId ?? brandId, ...contentOf(from) }, null); }, "That draft wasn’t made. Try again.");
        if (made) open(made.id, true);
        return made?.id;
      },
      /** a draft for everybody who hasn't had this one */
      rest: async (c: Campaign): Promise<number | undefined> => {
        const got = hadIt(c), had: Picked = { rules: { join: "and", items: [{ field: "$campaign", op: "got", value: String(c.id) }] }, name: `People who’ve had “${c.name}”`.slice(0, 200) };
        const made = await run(c.id, () => backend.mktSaveCampaign(null, { ...contentOf(c), name: `${c.name.slice(0, 188)} (the rest)`, brandId: c.brandId, most: c.most === null ? null : Math.max(1, c.most - got), audience: { include: c.audience.include, exclude: [...c.audience.exclude, had] } }, null), "The draft wasn’t made. Try again.");
        if (made) { open(made.id); toast.success("Here’s a draft for everybody who hasn’t had it. Nothing goes out until you send it."); }
        return made?.id;
      },
      template: async (c: Named): Promise<number | undefined> => {
        const id = await run(c.id, () => backend.mktCopyCampaign(c.id, "template"), "That template wasn’t kept. Try again.");
        if (id) toast.action("Kept as a template. You’ll find it under New campaign.", "Open it", () => open(id));
        return id;
      },
      remove: async (c: Named): Promise<boolean> => {
        const template = c.kind === "template";
        if (!(await confirm({ title: `Delete “${c.name}”?`, body: template ? "Campaigns you started from it stay as they are. This can’t be undone." : "The email and who it was for go with it. It hasn’t been sent to anybody. This can’t be undone.", action: "Delete", danger: true }))) return false;
        const ok = await run(c.id, async () => { await backend.mktDeleteCampaign(c.id); return true; }, template ? "That template wasn’t deleted. Try again." : "That draft wasn’t deleted. Try again.");
        if (ok) toast.success(template ? "Template deleted." : "Draft deleted.");
        return !!ok;
      },
    };
  }, [backend, toast, confirm, tz]);
  return { ...acts, busy };
}
