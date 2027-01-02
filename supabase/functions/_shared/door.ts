// ============================================================
// KANBO — what stays closed for somebody who came by themselves (0068).
//
// Ask before doing something that costs money or reaches somebody outside. The
// database decides and has the words; null means go ahead. Without 0068 nobody
// is held to anything. When the database can't be asked it's a no for now, not
// a yes: this is who may, not how often (that's limits.ts, which lets through).
// ============================================================

export type Closed = "ai" | "mailbox" | "apps" | "send";
// deno-lint-ignore no-explicit-any
type Rpc = { rpc(fn: string, args?: Record<string, unknown>): any };

export const NOT_NOW = "Kanbo couldn’t check your account just now. Try again in a moment.";
/** 0068 hasn't run here */
const missing = (e: { code?: string; message?: string }) => e.code === "PGRST202" || e.code === "42883";

async function ask<T>(db: Rpc, fn: string, args: Record<string, unknown>): Promise<{ known: boolean; data: T | null }> {
  for (let go = 0; go < 2; go++) {
    try {
      const { data, error } = await db.rpc(fn, args);
      if (!error) return { known: true, data: data as T };
      if (missing(error)) return { known: true, data: null };
      console.warn(`[door] ${fn}:`, error.code ?? "no answer");
    } catch { console.warn(`[door] ${fn}: no answer`); }
  }
  return { known: false, data: null };
}

/** Null: go ahead. Otherwise the sentence for this person. */
export async function closedFor(db: Rpc, userId: string, what: Closed): Promise<string | null> {
  const a = await ask<string>(db, "door_stop", { p_user: userId, p_what: what });
  return a.known ? a.data || null : NOT_NOW;
}

/** May this person's invitation be emailed now? A yes is written down and counts. */
export async function inviteMailStop(db: Rpc, userId: string, memberId: string): Promise<string | null> {
  const a = await ask<string>(db, "door_invite_mail", { p_user: userId, p_member: memberId });
  return a.known ? a.data || null : NOT_NOW;
}

/** Does this invitation count as an approval of whoever it's for? As it always has, unless it's from somebody who came by
 *  themselves. (Not door_invite_stands: that also asks whether the team's owner is in good standing, which never mattered here.) */
export async function inviteApproves(db: Rpc, memberId: string): Promise<boolean> {
  const a = await ask<boolean>(db, "door_invite_known", { p_member: memberId });
  return a.known && a.data !== false;
}
