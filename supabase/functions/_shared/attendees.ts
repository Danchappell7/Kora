// ============================================================
// Who's in a meeting, from Google Calendar or Outlook, made safe to send to
// the app: address, name, whether it's the organiser. Rooms and other
// resources are left out; at most 50 people, organiser first.
// The app puts faces on the meeting for the people it knows (teammates with
// a photo) and counts the rest ("+3").
// ============================================================

export type Attendee = { email: string; name: string; organizer?: true; declined?: true };

const MAX = 50;
const EMAIL = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");
const addr = (v: unknown) => { const e = clean(v, 254).toLowerCase(); return EMAIL.test(e) ? e : ""; };

function finish(list: Attendee[], max: number): Attendee[] {
  const seen = new Map<string, Attendee>();
  for (const a of list) {
    const had = seen.get(a.email);
    if (!had) seen.set(a.email, a);
    else seen.set(a.email, { ...had, ...(a.name && !had.name ? { name: a.name } : {}), ...(a.organizer ? { organizer: true } : {}) });
  }
  return [...seen.values()].sort((x, y) => Number(!!y.organizer) - Number(!!x.organizer)).slice(0, max);
}

/** Google Calendar event → attendees (organiser added when the list leaves them out). `max`: how many at most. */
export function googleAttendees(e: Record<string, unknown>, max = MAX): Attendee[] {
  const out: Attendee[] = [];
  for (const raw of Array.isArray(e.attendees) ? e.attendees as Record<string, unknown>[] : []) {
    if (!raw || raw.resource === true) continue;
    const email = addr(raw.email);
    if (!email) continue;
    out.push({
      email, name: clean(raw.displayName, 120),
      ...(raw.organizer === true ? { organizer: true as const } : {}),
      ...(raw.responseStatus === "declined" ? { declined: true as const } : {}),
    });
  }
  const org = e.organizer as Record<string, unknown> | undefined;
  const orgEmail = addr(org?.email);
  // (a calendar's own address, e.g. a group calendar, isn't a person)
  if (orgEmail && !/@group\.calendar\.google\.com$/.test(orgEmail)) out.push({ email: orgEmail, name: clean(org?.displayName, 120), organizer: true });
  return finish(out, max);
}

/** Outlook (Microsoft Graph) event → attendees. */
export function microsoftAttendees(e: Record<string, unknown>, max = MAX): Attendee[] {
  const out: Attendee[] = [];
  for (const raw of Array.isArray(e.attendees) ? e.attendees as Record<string, unknown>[] : []) {
    if (!raw || raw.type === "resource") continue;
    const ea = raw.emailAddress as Record<string, unknown> | undefined;
    const email = addr(ea?.address);
    if (!email) continue;
    const status = (raw.status as Record<string, unknown> | undefined)?.response;
    out.push({ email, name: clean(ea?.name, 120), ...(status === "declined" ? { declined: true as const } : {}) });
  }
  const org = (e.organizer as Record<string, unknown> | undefined)?.emailAddress as Record<string, unknown> | undefined;
  const orgEmail = addr(org?.address);
  if (orgEmail) out.push({ email: orgEmail, name: clean(org?.name, 120), organizer: true });
  return finish(out, max);
}
