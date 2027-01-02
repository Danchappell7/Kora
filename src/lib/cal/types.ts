/* ============================================================
   KANBO — Calendar: what its parts say to each other. The page
   (components/cal/CalendarPage) holds the state; the grids draw
   blocks and report what was done to them; the panels show and
   change one; useCalendar fetches, and sends changes.
   Days are "YYYY-MM-DD" and minutes count from midnight, both in
   the page's zone. Times of events are instants (ms).
   ============================================================ */
import type { CalendarWarning, EventAnswer, ExternalEvent, Task } from "../../data/types";
import type { EventForm } from "./fields";

/** One calendar that can be shown. key: calendarKey(connection, calendar) of lib/calendars. */
export interface Cal {
  key: string; connectionId: string; calendarId: string;
  name: string; color: string; provider: string; accountEmail: string; primary: boolean;
  /** events may be added and changed here */
  canWrite: boolean;
}
/** A connected account and the calendars shown from it. */
export interface CalAccount {
  id: string; provider: string; email: string; calendars: Cal[];
  canWrite: boolean;
  /** it only reads, and can be asked to do more (Let Kanbo change this calendar) */
  mayAsk: boolean;
  warning?: CalendarWarning["reason"];
}

export type CalView = "days" | "month" | "list";

/** A stretch of time on the grid. minute null: the whole day (`days` of them). */
export interface Spot { day: string; minute: number | null; length: number; days?: number; /** the instant it begins, only where day and minute don't say it: the second of an hour that comes twice */ at?: number }

interface BlockBase {
  id: string; title: string; color: string;
  /** instants; for a whole-day one, midnight to midnight in the page's zone (end after the last day) */
  start: number; end: number; allDay: boolean;
  /** it may be dragged and made longer or shorter */
  movable: boolean;
}
export interface EventBlock extends BlockBase { kind: "event"; event: ExternalEvent; cal: string }
export interface TaskBlock extends BlockBase {
  kind: "task"; task: Task; done: boolean;
  /** only to look at: from a workspace you're a guest in, or a project you can only view */
  fixed?: true;
  /** whose it is, when it isn't yours */
  who?: string;
}
/** somebody else's time, seen beside yours: no more than they share */
export interface BusyBlock extends BlockBase { kind: "busy"; who: string; /** several people beside each other: which of how many this one is */ lane?: [at: number, of: number] }
/** what's being made, drawn where it will be */
export interface DraftBlock extends BlockBase { kind: "draft"; makes: "event" | "task" }
/** a time being offered to somebody in a booking link that is being made (drawn on the grid like a new event) */
export interface OfferBlock extends BlockBase { kind: "offer" }
export type Block = EventBlock | TaskBlock | BusyBlock | DraftBlock | OfferBlock;

/** Something that doesn't exist yet: what Quick add is filling in. */
export interface Draft {
  /** the zone by whose clock `spot` is: the days may go by another one by the time it's taken up again */
  clock?: string;
  makes: "event" | "task"; spot: Spot; title: string; cal: string | null;
  /** the id of what it makes, once it has been sent: sent again, in whatever words, it's the same one */
  key?: string;
  /** …and it may be there, as long as no answer has come: the calendars it was sent to, and in what words. "": in more than one way, so nobody can say which got there */
  sent?: { cals: string[]; said: string };
  /** the rest of its form, kept here so that nothing filled in is lost when it's dragged or put aside (lib/cal/fields: formOfDraft) */
  more?: DraftMore;
}
export interface DraftMore {
  form?: Partial<Omit<EventForm, "title" | "allDay" | "day" | "endDay" | "endMinute">>;
  /** the day `form.repeat` was chosen for: "every week on Friday" goes along when it's dragged to a Monday */
  repeatFrom?: string;
  /** the guests aren't emailed an invitation */
  quiet?: boolean;
  projectId?: string; assigneeId?: string; notes?: string;
  /** words in the title that were read as its time (lib/cal/draft): where it was before them, and where they put it */
  read?: { from: Spot; to: Spot; said: string; /** the repeat they gave it, and the one it had before */ rule?: string; had?: string | null; hadFrom?: string; /** …and the zone its form had, where the words put it on the days' own */ hadZone?: { zone?: string; tz?: string } };
  /** the words somebody doesn't want read */
  refused?: string;
}

/** What an event is made of, for making or changing one. Times: an instant (ISO) with its zone, or days for a whole-day one
 *  (endDay is its last day, as people say it: the server turns it into the providers' "day after"). */
export interface EventInput {
  title: string;
  when: { start: string; end: string; tz: string } | { day: string; endDay: string };
  location?: string; description?: string;
  people?: { email: string; name?: string; optional?: boolean }[];
  /** the provider's own video call (Meet, Teams) */
  meet?: boolean;
  /** RRULE without the prefix ("FREQ=WEEKLY;BYDAY=MO"), or null for once */
  repeat?: string | null;
  free?: boolean; privacy?: "default" | "public" | "private";
  /** minutes before; null = the calendar's own */
  reminders?: number[] | null;
  kind?: "event" | "focus" | "away";
  /** "#rrggbb" nearest to one the provider has; null = the calendar's */
  color?: string | null;
}
/** One of a series: this one, this and the ones after, or all of them. */
export type Which = "this" | "following" | "all";
export interface SendHow {
  which?: Which;
  /** The guests get an email from Google or Outlook; left out, they don't. For an answer: whoever asked is told of it, unless it's false. */
  tell?: boolean;
  /** Said yes to: days of the series that were changed by themselves go back to its own time and words. */
  anyway?: true;
  /** An Undo: what the change had written over (Changed.before) goes back exactly as it was. */
  back?: Before;
}
/** What a change wrote over and what it left, in Google's or Outlook's own words: kept for the Undo, and never looked into here. */
export type Before = Record<string, unknown>;
/** before: left out where the change can't be taken back */
export type Changed = ExternalEvent & { before?: Before };

/** An event just deleted: gone from the page at once, and from the calendar when whoever offers the Undo says `now` (or when the page is
 *  closed or out of sight), so that Undo is a true one and nobody gets a cancellation for a slip. `sent` is rejected, and the event back, when it was refused. */
export interface Removal { /** false: it has gone already, and can't be taken back */ undo(): void | boolean; /** the Undo is no longer offered */ now(): void; sent: Promise<void> }

/** useCalendar: the events between two days, and everything that can be done to them. Changes show at once; one that's refused is
 *  put back, and the promise is rejected with words to show. */
export interface CalendarData {
  accounts: CalAccount[];
  events: ExternalEvent[];
  /** nothing to show yet for these days */
  loading: boolean;
  /** at work in the background */
  syncing: boolean;
  warnings: CalendarWarning[];
  /** this server can write (after an owner has renewed it) */
  writes: boolean;
  refresh(): Promise<void>;
  /** the events of these months too ("2027-03"), until it's called again with others or none */
  also?(months: string[]): void;
  /** whether what's on in this month has been read */
  looked?(month: string): boolean;
  /** key: the form's own id for it (Draft.key) */
  create(calKey: string, e: EventInput, how?: SendHow, key?: string): Promise<ExternalEvent>;
  /** something new whose answer never came, by its form's id: is it there after all? null: no such thing was sent, so it certainly isn't.
   *  cals: where it was sent, for when the page has been loaded again since (Draft.sent) */
  made(key: string, cals?: string[]): Promise<ExternalEvent | null> | null;
  change(e: ExternalEvent, patch: Partial<EventInput>, how?: SendHow): Promise<Changed>;
  moveTo(e: ExternalEvent, calKey: string, how?: SendHow): Promise<ExternalEvent>;
  remove(e: ExternalEvent, how?: SendHow & { note?: string }): Removal;
  answer(e: ExternalEvent, a: Exclude<EventAnswer, "asked">, how?: SendHow & { note?: string }): Promise<void>;
  /** one event with everything about it (how its series repeats) */
  details(e: ExternalEvent): Promise<ExternalEvent>;
  /** other people's busy times, as far as their calendars show them to this account */
  busy(emails: string[], from: string, to: string): Promise<{ email: string; shown: boolean; busy: { start: number; end: number; title?: string }[] }[]>;
  /** off to Google or Outlook, to let Kanbo change this account's calendars */
  allowWriting(accountId: string): Promise<void>;
}
