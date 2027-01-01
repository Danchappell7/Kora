/* ============================================================
   KANBO — the one width that decides between the phone's layout (a bar
   at the bottom, one scroll) and the computer's (a sidebar). A style
   sheet can't read a constant: there it is written out, 799 for the
   phone's rules and 800 for the computer's (breakpoints.test.ts).
   ============================================================ */

/** from this width up: the computer's layout */
export const PHONE_BELOW = 800;
/** the phone's layout, as a media query */
export const PHONE = `(max-width: ${PHONE_BELOW - 1}px)`;
/** a page that puts one thing beside another (a list and the email it opens, steps and their settings): with the sidebar there
 *  too, a tablet held upright (the widest is 1024) has no room for both, so there it's one at a time, as on a phone */
export const ONE_PANE = "(max-width: 1024px)";
