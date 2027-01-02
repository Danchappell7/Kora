/* ============================================================
   KANBO — demo calendars: two connected accounts (a work Google
   account and a personal Outlook), several calendars in each, each in
   its own colour. Demo mode only: the store hands these out when
   there's no Supabase. demoWeek.ts says what's in them, and
   demoBook.ts keeps that and what's done to it.
   No imports from data.ts: it colours its demo day from here.
   ============================================================ */
import type { CalProvider, ExtCalendar } from "./types";

export interface DemoCalendarAccount {
  id: string;
  provider: CalProvider;
  accountEmail: string;
  calendars: ExtCalendar[];
  /** ids shown in Kanbo; null = just the primary */
  selected: string[] | null;
  /** Kanbo may change what's in it */
  canWrite: boolean;
}

const cal = (id: string, name: string, color: string, extra: Partial<ExtCalendar> = {}): ExtCalendar =>
  ({ id, name, color, primary: false, accessRole: "owner", canWrite: true, ...extra });

/** Every demo calendar, by a short key. */
export const DEMO_CAL = {
  work: cal("daniel@foundrise.example", "Work", "#3f7fe0", { primary: true }),
  launch: cal("launch-team@group.calendar.google.com", "Launch team", "#2e9d6a", { accessRole: "writer" }),
  interviews: cal("interviews@group.calendar.google.com", "Interviews", "#e0663a", { accessRole: "writer" }),
  holidays: cal("en.uk#holiday@group.v.calendar.google.com", "Holidays in the United Kingdom", "#8a8f98", { accessRole: "reader", canWrite: false }),
  home: cal("AAMkAD-demo-calendar=", "Calendar", "#c98a1b", { primary: true }),
  family: cal("AAMkAD-demo-family=", "Family", "#a35bc4"),
  birthdays: cal("AAMkAD-demo-birthdays=", "Birthdays", "#d14d72"),
} as const;
export type DemoCalKey = keyof typeof DEMO_CAL;

export const DEMO_CAL_ACCOUNT_IDS = { work: "demo-cal-google-work", home: "demo-cal-outlook-home" } as const;

/** A fresh copy of the demo accounts (the store keeps one per page session). */
export function demoCalendarAccounts(): DemoCalendarAccount[] {
  return [
    {
      id: DEMO_CAL_ACCOUNT_IDS.work, provider: "google", accountEmail: "daniel@foundrise.example", canWrite: true,
      calendars: [DEMO_CAL.work, DEMO_CAL.holidays, DEMO_CAL.interviews, DEMO_CAL.launch].map((c) => ({ ...c })),
      selected: [DEMO_CAL.work.id, DEMO_CAL.launch.id, DEMO_CAL.interviews.id],
    },
    {
      id: DEMO_CAL_ACCOUNT_IDS.home, provider: "microsoft", accountEmail: "daniel.okai@outlook.com", canWrite: true,
      calendars: [DEMO_CAL.home, DEMO_CAL.birthdays, DEMO_CAL.family].map((c) => ({ ...c })),
      selected: [DEMO_CAL.home.id, DEMO_CAL.family.id],
    },
  ];
}

/** Which calendar each of the demo day's meetings (data.ts EVENTS) sits in. */
export const DEMO_DAY_CALENDARS: Record<string, DemoCalKey> = { e1: "work", e5: "launch", e3: "work", e4: "work" };

/** The colour and calendar name for one of the demo day's meetings. */
export function demoDayCalendar(eventId: string): { color: string; calendarName: string } | undefined {
  const k = DEMO_DAY_CALENDARS[eventId];
  return k ? { color: DEMO_CAL[k].color, calendarName: DEMO_CAL[k].name } : undefined;
}
