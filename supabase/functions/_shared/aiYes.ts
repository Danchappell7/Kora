// ============================================================
// KANBO — the yes to Kanbo's AI, looked for where the AI is asked.
// The phone app asks each person before anything is sent to an AI (Apple's
// and Google's rule), and keeps the answer with their account (agree_to,
// database update 0064). A request that says it comes from the app
// (`from: "phone"`, src/lib/agreements.ts) gets no further without it.
// The website's requests say nothing of the kind, and nothing changes for them.
// ============================================================

/** Said to somebody whose yes isn't there: how to give it. */
export const NO_YES = "Kanbo’s AI needs your yes in this app first. Switch it on in Kanbo: Settings › Appearance.";

/** Does this come from the phone app, for somebody who hasn't said yes? `db` is their own connection: the database shows
 *  each person their own answers. When it can't be read (or 0064 isn't in), there's no yes to go by. */
// deno-lint-ignore no-explicit-any
export async function withoutYes(from: unknown, db: { from(table: string): any }, userId: string): Promise<boolean> {
  if (from !== "phone") return false;
  try {
    const { data, error } = await db.from("user_agreements").select("version").eq("user_id", userId).eq("what", "ai").limit(1);
    return !!error || !Array.isArray(data) || !data.length;
  } catch { return true; }
}
