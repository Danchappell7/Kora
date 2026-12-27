// ============================================================
// KANBO CRM — communications: what email, meetings and calls say about
// how well the team knows someone. Pure; the sync calls it with a
// record's interactions and saves the result on the record.
//
// Connection strength, for each teammate:
//   points   a meeting 3, a call 3, an email or other activity 1. A meeting of more than six people counts
//            for less the bigger it is (a 60-person webinar is not a relationship); a call nobody
//            answered counts half.
//   recency  points halve every 45 days, and stop after two years.
//   balance  emails count in full only when they go both ways: ×(0.25 + 0.75 × the smaller share, doubled).
//            Ten sent and none back are worth a quarter of five each way.
// The best teammate's score, plus a quarter of everyone else's, gives the level:
//   over 0 very weak · 1 weak · 2.5 good · 6 strong · 12 very strong
// Someone who has never answered an email, met or talked is never more than very weak, however much is sent.
// ============================================================
import type { Comms, CommsPoint, Id, Interaction, Strength } from "./types.ts";

const DAY = 86_400_000;
export const HALF_LIFE_DAYS = 45;
export const STRENGTH_STEPS = [0, 1, 2.5, 6, 12] as const;      // over the first is 1, from the second is 2, …
const NO_ANSWER = /no answer|voice ?mail|left (?:a )?message|didn['’]?t (?:answer|pick up)|no reply|unanswered|busy|wrong number/i;

interface Tally { talk: number; sent: number; received: number; twoWay: boolean }

function points(i: Interaction): number {
  if (i.kind === "meeting") return 3 * Math.min(1, 6 / Math.max(1, i.participants.length));
  if (i.kind === "call") return i.outcome && NO_ANSWER.test(i.outcome) ? 0.5 : 3;
  return 1;
}
/** One teammate's score from their tally. */
function scoreOf(t: Tally): number {
  const mail = t.sent + t.received, share = mail ? (2 * Math.min(t.sent, t.received)) / mail : 0;
  return t.talk + mail * (0.25 + 0.75 * share);
}
export function strengthLevel(score: number, twoWay = true): Strength {
  if (!(score > 0)) return 0;
  let n = 1;
  for (let i = 1; i < STRENGTH_STEPS.length; i++) if (score >= STRENGTH_STEPS[i]) n = i + 1;
  return (twoWay ? n : 1) as Strength;
}

/** A record's first, last and next contact, and its connection strength, from its interactions (any order, any people). */
export function commsFrom(interactions: Interaction[], now: Date): Comms {
  const t = now.getTime(), out: Comms = {};
  const time = (p: CommsPoint | undefined) => (p ? Date.parse(p.at) : NaN);
  const keep = (k: "first" | "last" | "next" | "firstEmail" | "lastEmail" | "firstMeeting" | "lastMeeting" | "nextMeeting", p: CommsPoint, later: boolean) => {
    const had = time(out[k]), at = Date.parse(p.at);
    if (had !== had || (later ? at > had : at < had)) out[k] = p;
  };
  const people = new Map<Id, Tally>();
  let anyone = 0;                                                   // activity with no teammate on it still counts for something
  for (const i of interactions) {
    const at = Date.parse(i.at);
    if (at !== at) continue;
    const p: CommsPoint = { at: i.at, userId: i.userId, kind: i.kind };
    if (at > t) {
      if (i.kind === "email") continue;                             // a clock out of step, not a plan
      keep("next", p, false);
      if (i.kind === "meeting") keep("nextMeeting", p, false);
      continue;
    }
    keep("first", p, false); keep("last", p, true);
    if (i.kind === "email") { keep("firstEmail", p, false); keep("lastEmail", p, true); }
    if (i.kind === "meeting") { keep("firstMeeting", p, false); keep("lastMeeting", p, true); }
    const age = (t - at) / DAY;
    if (age > 730) continue;
    const w = points(i) * 0.5 ** (age / HALF_LIFE_DAYS);
    if (!i.userId) { anyone += w; continue; }
    let u = people.get(i.userId);
    if (!u) { u = { talk: 0, sent: 0, received: 0, twoWay: false }; people.set(i.userId, u); }
    if (i.kind === "email") { if (i.direction === "in") u.received += w; else u.sent += w; }
    else { u.talk += w; if (w > 0 && !(i.outcome && NO_ANSWER.test(i.outcome))) u.twoWay = true; }
    if (u.sent > 0 && u.received > 0) u.twoWay = true;
  }
  let best = 0, total = anyone, twoWay = false;
  for (const [id, u] of people) {
    const s = scoreOf(u);
    total += s; twoWay ||= u.twoWay;
    if (s > best || (s === best && out.strongest !== undefined && id < out.strongest)) { best = s; out.strongest = id; }
  }
  // someone last in touch years ago is still a (very weak) connection
  const known = out.first !== undefined;
  out.strength = Math.max(known ? 1 : 0, strengthLevel(best + 0.25 * (total - best), twoWay)) as Strength;
  return out;
}
