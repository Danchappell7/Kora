// ============================================================
// KANBO — what an invite email says about the role it's for. One place, so
// the email and its test agree. Honest about what the guest will see: in a
// workspace with Project access switched on (0058) only the projects they're
// added to (to view, or to comment too, as each one says); otherwise every
// project in the workspace (and they can comment),
// so the email says so rather than suggesting a guest only sees "their" project.
// Everything here is plain text: the caller HTML-escapes it.
// ============================================================

/** "an admin" · "a member" · "a guest", for "…on Kanbo as ___." */
export function roleLine(role: string): string {
  return role === "admin" ? "an admin" : role === "guest" ? "a guest" : "a member";
}

/** The extra sentence a guest's invite carries (none for other roles). `projectAccess`: the workspace's switch is on. */
export function guestNote(role: string, workspaceName: string, projectAccess = false): string | null {
  if (role !== "guest") return null;
  // (a guest is added to each project to view it or to comment on it: the email can't promise either)
  if (projectAccess) return "As a guest you'll see only the projects you're added to. On each one you can read its tasks, or comment on them too, depending on how you were added.";
  return `As a guest you can see every project in ${workspaceName} and comment on its tasks, but you can't change anything.`;
}

/** What follows when somebody who came by themselves invites (0068). Whether they're asked goes by which was there first,
 *  their account or the invitation; whether they wait, by the switch on the day they press the button. HTML: escaped by the caller. */
export const mayAskNote = (workspaceName: string) =>
  `Kanbo may then ask you to say yes to joining ${workspaceName}, or to wait until we’ve approved your account.`;

/** For somebody who has an account already and is invited by somebody who came by themselves (0068): they join by the button
 *  and a yes, never by signing in alone. HTML, like the line it stands in for: both are escaped by the caller. */
export const askedNote = (email: string, workspaceName: string, approved: boolean) =>
  approved ? `You already have a Kanbo account. Use the button below, sign in as <strong>${email}</strong>, and say yes to joining ${workspaceName}. You won’t be in it until you do.`
    : `You already have a Kanbo account. Use the button below and sign in as <strong>${email}</strong>. ${mayAskNote(workspaceName)}`;

/** For somebody who has an account at the invited address: the link works in another account too (0066). */
export const otherAccountNote = "Would you rather join with another Kanbo account? Open this link while you're signed in there.";
