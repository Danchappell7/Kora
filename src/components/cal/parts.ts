/* ============================================================
   KANBO — Calendar: what the page hands its parts, and what they
   hand back. The grids (TimeGrid, MonthGrid, ListDays) draw and
   report; the panels (CalendarBar, SidePanel, DetailPanel,
   QuickSheet, BlockMenu, useAskHow) show, change and ask.
   ============================================================ */
import type { ExternalEvent, Project, Task } from "../../data/types";
import type { By } from "../../lib/cal/hit";
import type { CalPrefs } from "../../lib/cal/prefs";
import type { Block, CalendarData, Draft, DraftMore, EventInput, SendHow, Spot, Which } from "../../lib/cal/types";
import type { MeetingScope } from "../meetings/meetingBus";
import type { Fit } from "./panel/fit";
import type { Held } from "./panel/held";
import type { Mates } from "./panel/useMates";
import type { ZoneWays } from "./panel/useZones";

export interface CalPerson { id: string; name: string; email: string; avatarUrl?: string | null }

/** Where blocks went: so many days and minutes on; or to the row for whole days (minute null), or out of it to a minute. copy: Alt was held. */
export interface MoveBy extends By { copy?: boolean }

export interface GridProps {
  /** the days shown, in order */
  days: string[];
  /** the day the page goes by, and another one chosen in its place: a phone's month has what's on it under the dots */
  at?: string; onAt?(day: string): void;
  today: string;
  /** the time now (ms): it moves on by itself */
  now: number;
  /** the zone the days are shown in */
  zone: string;
  zones?: ZoneWays;
  prefs: CalPrefs; onPrefs(p: Partial<CalPrefs>): void;
  blocks: Block[];
  selected: ReadonlySet<string>;
  /** a phone, or a pane as narrow as one */
  narrow: boolean;
  /** nothing new may be made here (what may be moved says so itself: Block.movable) */
  readOnly: boolean;
  /** pressed. add: with Shift, one more (or one less). null: an empty place, with something chosen */
  onSelect(id: string | null, how?: { add?: boolean; at?: DOMRect }): void;
  /** an empty place pressed, or dragged over: something new begins there */
  /** drawn: it's as long as that. A press says nothing of its length */
  onDraw(spot: Spot, at?: DOMRect, drawn?: boolean): void;
  onMove(ids: string[], by: MoveBy): void;
  onResize(id: string, spot: Spot): void;
  /** somebody tries to drag one that can't be moved */
  onStuck?(id: string): void;
  /** a key is about to change this one. true: another one is open, so this one is opened first and nothing is done to it yet */
  onFirst?(id: string): boolean;
  /** tasks dropped from somewhere else (the side panel, or any list): lib/dnd */
  /** minute null: no time. Left out: each keeps its own */
  onDropTasks(taskIds: string[], day: string, minute?: number | null): void;
  onToggleTask(id: string): void;
  onMenu(id: string, at: { x: number; y: number }): void;
  /** the number over a day */
  onOpenDay(day: string): void;
  /** swiped, or scrolled sideways: so many days on */
  onTravel(days: number): void;
  /** what drawing makes, so that it's called that while it's drawn (left out: what prefs.makes says) */
  makes?: "event" | "task" | "offer";
  /** the colour something new will have (its calendar's): else Kanbo's own */
  newColor?: string;
  /** the × of a time offered in a booking link */
  onRemoveOffer?(id: string): void;
  /** the list has come to its end: more days after the last one */
  onMore?(): void;
}

/** Everything a panel may need to know or do. */
export interface PanelProps {
  data: CalendarData;
  prefs: CalPrefs; onPrefs(p: Partial<CalPrefs>): void;
  /** the zone the days are shown in; and the others, with the one they are in when nobody looks through another */
  zone: string; zones?: ZoneWays; today: string; now: number; narrow: boolean;
  /** the workspace's tasks may not be made or changed by this person (a guest). Their own calendars are still theirs */
  readOnly: boolean;
  /** the day the page is at, and the days it shows */
  anchor: string; days: string[];
  /** month: a whole month was meant, and this is its first day */
  onGo(day: string, month?: boolean): void;
  hidden: ReadonlySet<string>; onHide(calKey: string): void;
  tasks: Task[]; projects: Project[]; people: CalPerson[]; me: string;
  onOpenTask(id: string): void; onPatchTask(id: string, p: Partial<Task>): void; onToggleTask(id: string): void;
  /** Settings › Calendar: accounts and which of their calendars are shown */
  onOpenSettings(): void;
  /** times being offered in a booking link that's being made: while this isn't null, drawing on the grid adds one (Scheduling) */
  offers: Spot[] | null; onOffers(o: Spot[] | null): void;
  /** how much room there is, and which panels are open */
  fit?: Fit;
  /** teammates' calendars beside yours: looked at for now, or pinned */
  mates?: Mates;
  /** something new, in the form it opens in. Left out: nothing may be made here */
  onMake?(spot?: Spot, with_?: { title?: string; cal?: string | null; makes?: "event" | "task"; more?: DraftMore }): void;
  /** this block is the one to show (from a list in a panel). middle: in the middle of the page */
  onChoose?(id: string, middle?: boolean): void;
  /** tasks put on a day (minute null: the day, no time), with the page's Undo */
  /** no day: takes the one they have off */
  onPlace?(taskIds: string[], day: string | null, minute?: number | null): void;
  /** Kanbo's "Notes → tasks", with a meeting's name in it */
  onExtract?(title: string): void;
  /** the meeting Kanbo can run here (the workspace's team meeting); left out for guests and in Personal */
  meeting?: MeetingScope | null;
}
export interface DetailProps extends PanelProps {
  /** what's chosen (one: its details; several: what can be done to all of them; none: what's next) */
  chosen: Block[];
  /** something new is being made: its form has this place */
  waiting?: boolean;
  /** false: nobody knows yet which calendars there are */
  known?: boolean;
  /** the one that was made a moment ago, and the field of its form somebody was still in */
  into?: { id: string; held: Held } | null;
  /** this event is shown, also when they've said no to it and those are left out */
  onShow?(id: string): void;
  onClose(): void;
  /** these go through the page, which asks what has to be asked */
  onChange(e: ExternalEvent, patch: Partial<EventInput>): Promise<boolean | void>;   // (false: it wasn't done. What was typed stays)
  onRemove(blocks: Block[]): Promise<void>;
  onCopy(b: Block): void;
  onMove?(ids: string[], by: MoveBy): void;
  onAnswer?(e: ExternalEvent, a: "yes" | "maybe" | "no", note?: string): Promise<boolean>;
  onMoveTo?(e: ExternalEvent, calKey: string): Promise<boolean>;
}
export interface QuickProps extends PanelProps {
  draft: Draft; at: DOMRect | null;
  /** one from before that was put aside, and the way to go on with it here */
  kept?: Draft | null; onKept?(): void;
  onDraft(d: Draft): void;
  /** made: the page closes the sheet and shows it */
  onMakeEvent(calKey: string, e: EventInput, how?: SendHow): Promise<void>;
  onMakeTask(t: Partial<Task> & { title: string }): void;
  onClose(): void;
}
export interface BarProps extends PanelProps {
  title: string;
  /** the same in the three to six letters that the narrowest phones have room for: "Sep", "29 Sep" */
  least?: string;
  /** these days on paper (not in the app, which has no way to print); and as words, to paste somewhere */
  onPrint?(): void; onCopyDays?(): void;
  onStep(by: 1 | -1): void; onToday(): void; onNew(): void;
  /** "Go to a date" is open, under the month's name */
  dating: boolean; onDating(on: boolean): void;
  scope: "mine" | "team"; onScope(s: "mine" | "team"): void;
}
export interface MenuProps extends Omit<DetailProps, "chosen"> {
  block: Block; at: { x: number; y: number };
  /** several are chosen, this one among them: what's picked goes for all of them */
  chosen?: Block[];
}

/** What has to be asked before an event is changed: which of a series, and whether its guests hear about it. null: they thought better of it. */
export type AskHow = (e: ExternalEvent, what: "change" | "move" | "calendar" | "remove" | "answer", /** what's about to be sent: some of it isn't the guests' business, and how it repeats isn't one event's */ patch?: Partial<EventInput>, /** it wasn't done yet, and why it has to be asked first: the server's words (useEdits) */ because?: string, /** to another calendar: whose that is, Google's or Outlook's */ to?: string) => Promise<(SendHow & { which?: Which; /** a word to whoever asked, with a no */ note?: string }) | null>;

/** the message that something new wasn't added, or that nobody can tell: it goes as soon as it's known otherwise */
export const NOT_ADDED = "kcal-not-added";
