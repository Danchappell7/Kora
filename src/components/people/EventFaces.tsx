/* ============================================================
   KANBO — faces on a meeting. The calendar tells us who's in it (by
   address); the people Kanbo knows (you and your teammates, across your
   workspaces) show as their photos, overlapping, organiser first, up to
   three; everyone else is counted ("+3"). A meeting with none of your
   team shows no faces. Declined guests are left out.
   The people come from the app through PeopleFacesProvider, so the day,
   week and month views needn't be told.
   ============================================================ */
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { EventPerson } from "../../data/types";

export type FacePerson = { email: string; name: string; avatarUrl?: string | null };
type Known = { people: Map<string, FacePerson>; me: string };
const PeopleCtx = createContext<Known>({ people: new Map(), me: "" });

/** `me`: your own address (a meeting with nobody but you shows no faces). */
export function PeopleFacesProvider({ people, me = "", children }: { people: FacePerson[]; me?: string; children: ReactNode }) {
  const key = people.map((p) => `${p.email}|${p.avatarUrl ?? ""}|${p.name}`).join(",") + "|" + me;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo(() => ({ people: new Map(people.filter((p) => p.email).map((p) => [p.email.trim().toLowerCase(), p])), me: me.trim().toLowerCase() }), [key]);
  return <PeopleCtx.Provider value={value}>{children}</PeopleCtx.Provider>;
}

/** The faces to show for a meeting, and how many others are in it. Faces only when
 *  at least one teammate other than you is in it (your own gym slot shows none). */
export function facesFor(attendees: EventPerson[] | undefined, known: Map<string, FacePerson>, max = 3, me = ""): { faces: FacePerson[]; more: number; names: string[] } {
  const going = (attendees ?? []).filter((a) => !a.declined);
  const team = going.map((a) => known.get(a.email.toLowerCase())).filter((p): p is FacePerson => !!p);
  if (!team.some((p) => p.email !== me)) return { faces: [], more: 0, names: [] };
  const faces = team.slice(0, max);
  return { faces, more: going.length - faces.length, names: going.map((a) => known.get(a.email.toLowerCase())?.name || a.name || a.email) };
}

const initialOf = (p: FacePerson) => ((p.name || p.email).replace(/^[^A-Za-z0-9]+/, "")[0] ?? "?").toUpperCase();
function hue(s: string) { let h = 0; for (const ch of s.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; }

function Face({ p, size }: { p: FacePerson; size: number }) {
  const [broken, setBroken] = useState(false);
  if (p.avatarUrl && !broken) {
    return <img className="kface" src={p.avatarUrl} alt="" width={size} height={size} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
  }
  return <span className="kface kface-initial" style={{ width: size, height: size, fontSize: Math.round(size * 0.46), "--kface-h": String(hue(p.email)) } as React.CSSProperties}>{initialOf(p)}</span>;
}

export function EventFaces({ attendees, size = 20, max = 3, className }: { attendees?: EventPerson[]; size?: number; max?: number; className?: string }) {
  const known = useContext(PeopleCtx);
  const { faces, more, names } = facesFor(attendees, known.people, max, known.me);
  if (!faces.length) return null;
  const label = names.length <= 4 ? `With ${names.join(", ")}` : `With ${names.slice(0, 3).join(", ")} and ${names.length - 3} others`;
  return (
    <span className={className ? `kfaces ${className}` : "kfaces"} role="img" aria-label={label} title={names.join(", ")}>
      <style>{FACES_CSS}</style>
      {faces.map((p) => <Face key={p.email} p={p} size={size} />)}
      {more > 0 && <span className="kfaces-more">+{more}</span>}
    </span>
  );
}

const FACES_CSS = `
.kfaces { display: inline-flex; align-items: center; flex-shrink: 0; }
.kface { display: inline-grid; place-items: center; border-radius: 999px; object-fit: cover; flex-shrink: 0;
  box-shadow: 0 0 0 1.5px var(--kfaces-ring, var(--surface-raised, #fff)); background: var(--fill-2, #eee); }
.kface + .kface { margin-left: -6px; }
.kface-initial { font-weight: 600; line-height: 1; background: hsl(var(--kface-h, 220) 40% 90%); color: hsl(var(--kface-h, 220) 35% 34%); }
[data-theme="dark"] .kface-initial { background: hsl(var(--kface-h, 220) 22% 26%); color: hsl(var(--kface-h, 220) 45% 82%); }
.kfaces-more { margin-left: 5px; font: 500 10.5px/1 var(--font-mono, inherit); font-variant-numeric: tabular-nums; color: var(--ink-3); }
`;
