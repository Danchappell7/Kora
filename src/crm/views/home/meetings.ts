/* KANBO CRM — the week's meetings, for Home. A meeting is kept once for the whole workspace, under whichever teammate's
   calendar was read first; everyone else who's going is among its participants. */
import type { Id, Interaction } from "../../../../supabase/functions/_shared/crm/types";
import type { CrmBackend } from "../../data/backend";

const HALF_DAY = 43_200_000;
const PAGES = [50, 200, 500, 500];

/** Everything from now until `until`. They're given out latest first, so it's read back from the far end until it
 *  reaches now: a busy team's next meeting is never the one left off. */
export async function meetingsAhead(b: Pick<CrmBackend, "interactions">, now: Date, until: string): Promise<Interaction[]> {
  const found = new Map<Id, Interaction>();
  const from = now.getTime() - HALF_DAY;        // one that started this morning may still be going
  let before = until;
  for (const limit of PAGES) {
    const page = await b.interactions({ kinds: ["meeting"], before, limit });
    for (const m of page) found.set(m.id, m);
    const oldest = Math.min(...page.map((m) => Date.parse(m.at)));
    if (page.length < limit || oldest < from) break;
    before = new Date(oldest + 1).toISOString();  // others may start at that very minute
  }
  return [...found.values()];
}

/** Still to come, or on now: soonest first. */
export const upcoming = (list: Interaction[], now: Date): Interaction[] => list
  .filter((m) => Date.parse(m.endsAt ?? m.at) > now.getTime())
  .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

/** Is this person going? `addresses` are theirs, in lower case. */
export const attends = (m: Interaction, userId: Id, addresses: ReadonlySet<string>): boolean =>
  m.userId === userId || m.participants.some((p) => addresses.has(p.email.toLowerCase()));
