/* ============================================================
   KANBO — from an email to the CRM. Kanbo's Mail leaves the sender's
   name and address here, and the CRM picks them up as it opens
   (crm/shell/Handed.tsx). Kept in this tab, used once, and never in
   the address: it's somebody's name and email. Its own module, so
   Mail loads none of the CRM.
   ============================================================ */
export interface Handed { name: string; email: string }

const KEY = "kanbo-crm-handed", GOOD_FOR = 5 * 60_000;

export function handOver(who: Handed): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ name: who.name, email: who.email.trim().toLowerCase(), at: Date.now() })); } catch { /* storage blocked: the CRM opens at People */ }
}
/** Whoever was handed over a moment ago. Once. */
export function takeHanded(): Handed | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    const x = JSON.parse(raw ?? "null") as (Handed & { at: number }) | null;
    return x && typeof x.email === "string" && x.email.includes("@") && Date.now() - x.at < GOOD_FOR ? { name: String(x.name ?? ""), email: x.email } : null;
  } catch { return null; }
}

/** Whose CRM someone from an email goes in: the workspace they're in, or else the first of theirs, where they may add people.
 *  Null: nowhere (no CRM yet, or People isn't theirs to change). It's the database that says so. */
export async function crmToAddTo(here: string | null, theirs: readonly string[]): Promise<string | null> {
  const { supabase } = await import("./supabase");
  if (!supabase) return (here && theirs.includes(here) ? here : theirs[0]) ?? null; // the demo
  if (!(await (await import("./crmReady")).crmThere())) return null; // (Kanbo's own admin sees the way in before there's a CRM to ask)
  const [people, may] = await Promise.all([
    supabase.from("crm_objects").select("id,workspace_id").eq("slug", "people").eq("enabled", true),
    supabase.rpc("crm_writable_objects"),
  ]);
  if (people.error || may.error) return null;
  const can = new Set((may.data ?? []) as string[]);
  const places = ((people.data ?? []) as { id: string; workspace_id: string }[]).filter((o) => can.has(o.id)).map((o) => o.workspace_id);
  return here && places.includes(here) ? here : theirs.find((w) => places.includes(w)) ?? null;
}
