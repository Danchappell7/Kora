// ============================================================
// KANBO CRM server — who's who in one workspace, for one mailbox: the team
// with every address they write from, who's kept out, and who the workspace
// was asked to forget (0062 crm_forget). The rules themselves are in sync.ts.
//
// A forgotten person's address isn't kept anywhere, only a code the database
// can check one against. Ask (`meet`) before anything decides about
// addresses that haven't been seen.
// ============================================================
import { chunks, many, run, type Model, type Sb } from "./serverDb.ts";

import { directory, type Directory } from "./sync.ts";
import type { CrmMailbox, Id } from "./types.ts";

export interface Who { dir: Directory; /** look these addresses up in the forgotten list, once each */ meet(emails: readonly (string | null | undefined)[]): Promise<void> }


/** `mailbox`: whose keep-out list counts as well as the workspace's. */
export async function whoIsWho(admin: Sb, model: Pick<Model, "workspaceId" | "members" | "settings">, mailbox?: Pick<CrmMailbox, "id"> | null): Promise<Who> {
  const [boxes, anyone] = await Promise.all([
    many<CrmMailbox>("crm_mailboxes", admin.from("crm_mailboxes").select("id,user_id,address,send_as,block_list").eq("workspace_id", model.workspaceId).order("id")),
    run<unknown[]>(admin.from("crm_forgotten").select("workspace_id").eq("workspace_id", model.workspaceId).limit(1)),
  ]);
  const aliases: { address: string; userId: Id }[] = [];
  for (const part of chunks(boxes, 100)) {
    for (const s of await run<{ mailbox_id: Id; state: { aliases?: string[] } | null }[]>(admin.from("crm_mailbox_state").select("mailbox_id,state").in("mailbox_id", part.map((b) => b.id))) ?? []) {
      const userId = part.find((b) => b.id === s.mailbox_id)!.userId;
      for (const address of s.state?.aliases ?? []) aliases.push({ address, userId });
    }
  }
  const forgotten = new Set<string>(), asked = new Set<string>();
  return {
    dir: { ...directory(model.members, boxes, model.settings, { block: boxes.find((b) => b.id === mailbox?.id)?.blockList ?? [], aliases }), forgotten },
    async meet(emails) {
      if (!anyone?.length) return;
      const fresh = [...new Set(emails.flatMap((e) => (e ? [e.trim().toLowerCase()] : [])))].filter((e) => e && !asked.has(e));
      for (const part of chunks(fresh, 100)) {
        for (const r of await run<{ email: string }[]>(admin.rpc("crm_svc_forgotten", { p_ws: model.workspaceId, p_emails: part })) ?? []) forgotten.add(r.email);
        for (const e of part) asked.add(e);
      }
    },
  };
}
