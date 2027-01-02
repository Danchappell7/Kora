// ============================================================
// KANBO — may Kanbo change people's calendars yet?
// false: the calendar function only reads. It asks Google and Outlook for no
// more than before, refuses every change, and says nothing of changing to the
// page or the privacy policy, which both go by its answers (lib/cal/api.ts,
// lib/calendarWrites.ts). true: everything in _shared/calActions.ts, and each
// account is asked once for more by its owner ("Let Kanbo change this calendar").
// ============================================================
export const CAL_WRITES: boolean = false;
