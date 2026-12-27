/* Making, copying, sharing and deleting dashboards. */
import { useMemo } from "react";
import type { Access, Dashboard, Level } from "../../../../supabase/functions/_shared/crm/types";
import { useToast } from "../../../components/Toast";
import type { Crm } from "../../contracts";
import type { CrmBackend } from "../../data/backend";
import { useCrm } from "../../data/store";
import { useConfirm } from "../../kit";
import { go } from "../../router";
import type { Draft } from "./config";

/** The most generous of the workspace's level and this person's own; owners and admins have everything. */
export function dashboardLevel(crm: Pick<Crm, "me" | "isAdmin">, d: Pick<Dashboard, "access" | "createdBy">): Level {
  if (crm.isAdmin || d.createdBy === crm.me.id) return 3;
  return Math.max(d.access?.workspace ?? 0, d.access?.members?.[crm.me.id] ?? 0) as Level;
}
export function accessLabel(crm: Crm, a: Access): string {
  const people = Object.entries(a.members ?? {}).filter(([id, l]) => l > 0 && id !== crm.me.id).length;
  if (a.workspace >= 1) return a.workspace >= 2 ? "Everyone can edit" : "Everyone can view";
  return people ? `You and ${people} ${people === 1 ? "other" : "others"}` : "Only you";
}

async function addReports(b: CrmBackend, dashboardId: string, drafts: Draft[]) {
  // one after another: each keeps its place even if the connection drops half way
  for (const [i, d] of drafts.entries()) await b.saveReport({ dashboardId, name: d.name, type: d.type, config: d.config, layout: { ...d.layout, position: i } });
}

export function useDashboards() {
  const crm = useCrm();
  const toast = useToast();
  const confirm = useConfirm();
  return useMemo(() => {
    const position = () => Math.max(0, ...crm.dashboards.map((d) => d.position)) + 1;
    const taken = (name: string) => crm.dashboards.some((d) => d.name.toLowerCase() === name.toLowerCase());
    const unique = (name: string) => { let n = name, i = 2; while (taken(n)) n = `${name} ${i++}`; return n; };
    const create = async (name: string, drafts: Draft[] = [], access: Access = { workspace: 2, members: { [crm.me.id]: 3 } }): Promise<Dashboard | null> => {
      try {
        const made = await crm.act.model(async (b) => {
          const d = await b.saveDashboard({ name: unique(name.trim() || "New dashboard"), position: position(), access });
          // half a dashboard is still worth opening: say what's missing rather than leave it behind unseen
          try { await addReports(b, d.id, drafts); } catch (e) { toast.error(`Not every report was added. ${e instanceof Error ? e.message : "Add the rest from the dashboard."}`); }
          go({ page: "reports", id: d.id });         // before the model reloads, so the list doesn't flash past
          return d;
        });
        return made;
      } catch { return null; }
    };
    return {
      create,
      duplicate: async (d: Dashboard) => {
        try {
          const reports = (await crm.backend.reports(d.id)).sort((a, b) => a.layout.position - b.layout.position);
          const made = await create(`${d.name} copy`, reports, d.access);
          if (made) toast.success(`Copied “${d.name}”.`);
        } catch (e) { toast.error(e instanceof Error ? e.message : "The dashboard wasn't copied."); }
      },
      rename: (d: Dashboard, name: string) => { const n = name.trim(); if (n && n !== d.name) void crm.act.model((b) => b.saveDashboard({ id: d.id, name: n })).catch(() => {}); },
      setAccess: (d: Dashboard, access: Access) => crm.act.model((b) => b.saveDashboard({ id: d.id, access })),
      remove: async (d: Dashboard) => {
        if (!(await confirm({ title: `Delete “${d.name}”?`, body: "The dashboard and its reports are deleted for everyone. Your records aren't touched.", action: "Delete dashboard", danger: true }))) return;
        try { await crm.act.model((b) => b.deleteDashboard(d.id)); go({ page: "reports" }, { replace: true }); toast.success(`Deleted “${d.name}”.`); } catch { /* already said */ }
      },
    };
  }, [crm, toast, confirm]);
}
