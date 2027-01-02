/* What a title says of when: the table first, and the reader follows it. Today is Friday 1 January 2027. */
import { describe, expect, it } from "vitest";
import { addDays, clock } from "./days";
import { sayRepeat } from "./repeat";
import { titleWhen } from "./titleWhen";

const T = "2027-01-01", read = (s: string, o: { from?: string; task?: boolean } = {}) => titleWhen(s, T, o);
/** "title | days | hours | how it repeats", or "-" where nothing of it is read */
const say = (s: string, o = {}): string => {
  const q = read(s, o); if (!q) return "-";
  const days = q.day ? (q.days && q.days > 1 ? `${q.day} to ${addDays(q.day, q.days - 1)}` : q.day) : "", hours = q.minute === null ? "whole day" : q.minute !== undefined ? clock(q.minute) + (q.length ? ` to ${clock(q.minute + q.length)}` : "") : q.length ? `${q.length} min` : "";
  return [q.title, days, hours, q.repeat ? sayRepeat(q.repeat, q.day ?? o["from" as never] ?? T) : ""].filter((x, i) => x || i === 0).join(" | ");
};
const all = (t: [string, string][], o = {}) => { for (const [s, want] of t) expect([s, say(s, o)]).toEqual([s, want]); };

describe("what a title says of when", () => {
  it("a beginning with an end", () => all([
    ["Workshop 2-4pm", "Workshop | 14:00 to 16:00"],
    ["Workshop 2 - 4 pm", "Workshop | 14:00 to 16:00"],
    ["Workshop 2–4pm", "Workshop | 14:00 to 16:00"],
    ["Workshop 14-15:30", "Workshop | 14:00 to 15:30"],
    ["Standup 9:30-9:45", "Standup | 09:30 to 09:45"],
    ["Flight 7pm to 11pm friday", "Flight | 2027-01-08 | 19:00 to 23:00"],
    ["Out 10am to noon", "Out | 10:00 to 12:00"],
    ["Painting from 3 to 5pm", "Painting | 15:00 to 17:00"],
    ["Painting between 2 and 4pm", "Painting | 14:00 to 16:00"],
    ["Party 11pm-1am", "Party | 23:00 to 01:00"],
    ["Party tomorrow 10pm to midnight", "Party | 2027-01-02 | 22:00 to 00:00"],
    ["Ring Ada at 2-4", "Ring Ada | 14:00 to 16:00"],
    ["2-4pm workshop with Ada", "workshop with Ada | 14:00 to 16:00"],
    ["Workshop (2-4pm), room 3", "Workshop, room 3 | 14:00 to 16:00"],
  ]));
  it("with an end, a length is over and done with: the end wins", () => all([
    ["Workshop 2-4pm for 20 min", "Workshop | 14:00 to 16:00"],
    ["Workshop for 20 min 2-4pm tomorrow", "Workshop | 2027-01-02 | 14:00 to 16:00"],
    ["Workshop 2pm for 20 min", "Workshop | 14:00 to 14:20"],
    ["Call Ada tomorrow at 9.30 for an hour", "Call Ada | 2027-01-02 | 09:30 to 10:30"],
    ["Lunch with Ada 1pm 45m", "Lunch with Ada | 13:00 to 13:45"],
  ]));
  it("several whole days", () => all([
    ["Lisbon 12-15 march", "Lisbon | 2027-03-12 to 2027-03-15 | whole day"],
    ["Lisbon 12 to 15 march", "Lisbon | 2027-03-12 to 2027-03-15 | whole day"],
    ["Lisbon 12th - 15th of March", "Lisbon | 2027-03-12 to 2027-03-15 | whole day"],
    ["Lisbon from 12 march to 15 march", "Lisbon | 2027-03-12 to 2027-03-15 | whole day"],
    ["Lisbon March 12-15", "Lisbon | 2027-03-12 to 2027-03-15 | whole day"],
    ["Lisbon 28 feb - 3 mar", "Lisbon | 2027-02-28 to 2027-03-03 | whole day"],
    ["Ada away 28 dec to 3 jan", "Ada away | 2027-12-28 to 2028-01-03 | whole day"],
    ["Lisbon 12-15 march 2028", "Lisbon | 2028-03-12 to 2028-03-15 | whole day"],
    ["Lisbon 12/3-15/3", "Lisbon | 2027-03-12 to 2027-03-15 | whole day"],
    ["Camping fri to sun", "Camping | 2027-01-08 to 2027-01-10 | whole day"],
    ["Camping fri-sun", "Camping | 2027-01-08 to 2027-01-10 | whole day"],
    ["Ada away next mon to wed", "Ada away | 2027-01-04 to 2027-01-06 | whole day"],
    ["Ada away tomorrow until tuesday", "Ada away | 2027-01-02 to 2027-01-05 | whole day"],
    ["Ada away from monday for 3 days", "Ada away | 2027-01-04 to 2027-01-06 | whole day"],
  ]));
  it("how it repeats, and the first day that does", () => all([
    ["Standup every monday 9am", "Standup | 2027-01-04 | 09:00 | Every week on Monday"],
    ["Standup every weekday 9:30-9:45", "Standup | 2027-01-01 | 09:30 to 09:45 | Every weekday"],
    ["Standup every weekday", "Standup | 2027-01-01 | Every weekday"],
    ["Ada and Robin every 2 weeks on tuesday", "Ada and Robin | 2027-01-05 | Every 2 weeks on Tuesday"],
    ["Ada and Robin every other tuesday 3pm", "Ada and Robin | 2027-01-05 | 15:00 | Every 2 weeks on Tuesday"],
    ["Yoga every tue and thu 6pm", "Yoga | 2027-01-05 | 18:00 | Every week on Tuesday and Thursday"],
    ["Yoga on mondays 6pm", "Yoga | 2027-01-04 | 18:00 | Every week on Monday"],
    ["Water the plants every 3 days", "Water the plants | 2027-01-01 | Every 3 days"],
    ["Stretch every day at 7am", "Stretch | 2027-01-01 | 07:00 | Every day"],
    ["Stretch daily 7am", "Stretch | 2027-01-01 | 07:00 | Every day"],
    ["Pay the rent monthly", "Pay the rent | 2027-01-01 | Every month on the 1st"],
    ["Pay the rent every month on the 15th", "Pay the rent | 2027-01-15 | Every month on the 15th"],
    ["Pay the rent on the 1st of every month", "Pay the rent | 2027-01-01 | Every month on the 1st"],
    ["Board every month on the first monday 2pm", "Board | 2027-01-04 | 14:00 | Every month on the 1st Monday"],
    ["Drinks last friday of every month 5pm", "Drinks | 2027-01-29 | 17:00 | Every month on the last Friday"],
    ["Insurance every year", "Insurance | 2027-01-01 | Every year on 1 January"],
    ["Insurance every year on 12 march", "Insurance | 2027-03-12 | Every year on 12 March"],
    ["Yoga every monday from 1 march 6pm", "Yoga | 2027-03-01 | 18:00 | Every week on Monday"],
    ["Yoga every monday until 12 march", "Yoga | 2027-01-04 | Every week on Monday, until 12 March 2027"],
    ["Yoga every monday for 6 weeks", "Yoga | 2027-01-04 | Every week on Monday, until 14 February 2027"],
    ["Yoga every monday 6pm, 5 times", "Yoga | 2027-01-04 | 18:00 | Every week on Monday, 5 times"],
  ]));
  it("begins no earlier than where it was put", () => { expect(say("Standup every monday 9am", { from: "2027-01-14" })).toBe("Standup | 2027-01-18 | 09:00 | Every week on Monday"); expect(say("Standup every monday", { from: "2027-01-18" })).toContain("2027-01-18"); });
  it("a birthday is a whole day, every year", () => all([
    ["Theo's birthday 12 January", "Theo's birthday | 2027-01-12 | whole day | Every year on 12 January"],
    ["12 March: Ada’s birthday", "Ada’s birthday | 2027-03-12 | whole day | Every year on 12 March"],
    ["Birthday of Ada Park on 3 may", "Birthday of Ada Park | 2027-05-03 | whole day | Every year on 3 May"],
    ["Theo's birthday 12 January every year", "Theo's birthday | 2027-01-12 | whole day | Every year on 12 January"],
    ["Theo's birthday friday 7pm", "Theo's birthday | 2027-01-08 | 19:00"],
    ["Theo's 40th birthday 12 January", "Theo's 40th birthday | 2027-01-12 | whole day"],
    ["Order birthday cake 12 January", "Order birthday cake | 2027-01-12"],
    ["Theo's birthday", "-"],
  ]));
  it("numbers and words that are no time stay words", () => { for (const s of [
    "Review 3-4 pages", "Flight BA 12-15", "1-1 with Maya", "On call 24/7", "24/7", "9-to-5 planning", "Q1 2027", "2-4 people", "Rooms 3 to 5", "Version 1.30-2.30", "1-2-1 notes", "Pack 3 boxes", "Fix every door", "Monthly review", "Weekly report for Ada",
    "Cancel the monthly", "50/50 split", "Read chapters 2-4", "Top 10 list", "Mill Lane 12-15", "Sun cream", "Every cloud", "The daily",
  ]) expect([s, say(s)]).toEqual([s, "-"]); });
  it("and beside a time that is one, they stay too", () => all([
    ["Rooms 3-4, 2-4pm", "Rooms 3-4 | 14:00 to 16:00"],
    ["3-4 people at 2pm", "3-4 people | 14:00"],
    ["1-1 with Maya 10-10:30", "1-1 with Maya | 10:00 to 10:30"],
    ["Flight BA 12-15 friday 9:10", "Flight BA 12-15 | 2027-01-08 | 09:10"],
    ["Dinner 7pm - 4 people", "Dinner - 4 people | 19:00"],
    ["Viewing 2pm, 12 Mill Lane", "Viewing, 12 Mill Lane | 14:00"],
    ["Train 9am to Leeds", "Train to Leeds | 09:00"],
    ["24/7 cover call 3pm", "24/7 cover call | 15:00"],
    ["Monthly review 9am", "Monthly review | 09:00"],
    ["Phase 2 - friday", "Phase 2 | 2027-01-08"],
  ]));
  it("never half a time: with a part that isn't understood, none of it is taken", () => { for (const s of [
    "Workshop 2pm-25", "Workshop 2pm to 9:75", "Party 9pm till late", "Open 9am until further notice", "Trip fri 5pm to sun 3pm", "Trip 12-15 march 2pm", "Lisbon 30-31 february", "Feed the cat 9am and 3pm", "Swim friday and sunday", "Board every third tuesday 9am",
    "Yoga every monday except march 6pm", "Rent every quarter 1 march", "Call 3pm EST", "Yoga every monday until whenever 6pm", "Swim 2-4pm-ish", "Bins every 2nd friday 8am", "Ada away until friday", "Walk every morning 8am", "Market every weekend 9am", "Camping fri to sun every month", "Standup mon, wed and fri 9am",
  ]) expect([s, say(s)]).toEqual([s, "-"]); });
  it("the day of a month, whichever side of “every month” it stands on", () => all([
    ["Rent 1st every month", "Rent | 2027-01-01 | Every month on the 1st"], ["Rent every month 1st", "Rent | 2027-01-01 | Every month on the 1st"], ["Rent on the 15th every month", "Rent | 2027-01-15 | Every month on the 15th"], ["Rent the 15th monthly", "Rent | 2027-01-15 | Every month on the 15th"],
    ["Rent monthly on the 15th 9am", "Rent | 2027-01-15 | 09:00 | Every month on the 15th"], ["Rent first of every month", "Rent | 2027-01-01 | Every month on the 1st"], ["Board first monday every month 10am", "Board | 2027-01-04 | 10:00 | Every month on the 1st Monday"], ["Board every month first monday 2pm", "Board | 2027-01-04 | 14:00 | Every month on the 1st Monday"],
    ["Board 3rd tuesday monthly 2pm", "Board | 2027-01-19 | 14:00 | Every month on the 3rd Tuesday"], ["Board on the last friday every month", "Board | 2027-01-29 | Every month on the last Friday"], ["1st monthly review 9am", "1st monthly review | 09:00"],
  ]));
  it("several weekdays, whatever stands between them", () => all([
    ["Gym every monday wednesday friday 7am", "Gym | 2027-01-01 | 07:00 | Every week on Monday, Wednesday and Friday"], ["Gym every mon + wed 7am", "Gym | 2027-01-04 | 07:00 | Every week on Monday and Wednesday"], ["Bins each tue/thu", "Bins | 2027-01-05 | Every week on Tuesday and Thursday"],
    ["Team sync mondays 10am", "Team sync | 2027-01-04 | 10:00 | Every week on Monday"], ["Yoga mondays and wednesdays 6-7pm", "Yoga | 2027-01-04 | 18:00 to 19:00 | Every week on Monday and Wednesday"], ["Yoga weekly on tue and thu", "Yoga | 2027-01-05 | Every week on Tuesday and Thursday"],
  ]));
  it("hours that only are some beside a day", () => all([
    ["Lunch with Kit tomorrow 12-1", "Lunch with Kit | 2027-01-02 | 12:00 to 13:00"], ["Lunch 12-1 tomorrow with Kit", "Lunch with Kit | 2027-01-02 | 12:00 to 13:00"], ["Shift friday 9-5", "Shift | 2027-01-08 | 09:00 to 17:00"], ["Dentist fri 2-3", "Dentist | 2027-01-08 | 14:00 to 15:00"], ["Call fri 11 to 1.30", "Call | 2027-01-08 | 11:00 to 13:30"],
    ["Lunch tomorrow with Kit 12-1", "Lunch with Kit | 2027-01-02 | 12:00 to 13:00"], ["Gym every friday 6-7", "Gym | 2027-01-01 | 18:00 to 19:00 | Every week on Friday"], ["Rooms 2-4 friday", "Rooms 2-4 | 2027-01-08"], ["Hire 2-3 people friday", "Hire 2-3 people | 2027-01-08"], ["1-1 with Ada friday", "1-1 with Ada | 2027-01-08"], ["Flight BA 12-15 friday", "Flight BA 12-15 | 2027-01-08"], ["Pay £2-3 friday", "Pay £2-3 | 2027-01-08"],
  ]));
  it("a weekday it begins with is its day, and stays its name", () => {
    all([["Friday lunch with Kit 1-2pm", "Friday lunch with Kit | 2027-01-01 | 13:00 to 14:00"], ["Monday standup 9am", "Monday standup | 2027-01-04 | 09:00"], ["Monday yoga every week 6pm", "Monday yoga | 2027-01-04 | 18:00 | Every week on Monday"], ["Saturday roast 1-4", "Saturday roast | 2027-01-02 | 13:00 to 16:00"],
      ["Monday standup notes friday 3pm", "Monday standup notes | 2027-01-08 | 15:00"], ["Friday night drinks at 8", "Friday night drinks | 2027-01-01 | 20:00"], ["Sat nav update 2pm", "Sat nav update | 14:00"], ["Monday standup", "-"], ["Friday night drinks", "-"], ["Monday and wednesday yoga 6pm", "-"]]);
    expect(say("Monday standup 9am", { from: "2027-01-18" })).toBe("Monday standup | 2027-01-18 | 09:00"); expect(read("Monday standup 9am")?.said).toEqual(["9am", "Monday"]);
  });
  it("a weekday with its date is one day, and a part of the day goes with its hour", () => all([
    ["Lunch fri 12 march 1pm", "Lunch | 2027-03-12 | 13:00"], ["Conference fri 12 march to mon 15 march", "Conference | 2027-03-12 to 2027-03-15 | whole day"], ["Lunch sat 12 march 1pm", "-"], ["Dinner friday evening at 7", "Dinner | 2027-01-08 | 19:00"], ["Run tomorrow morning 7am", "Run | 2027-01-02 | 07:00"], ["Run tomorrow morning", "-"], ["Dinner tonight at 8", "Dinner | 2027-01-01 | 20:00"], ["Call this afternoon at 4", "Call | 2027-01-01 | 16:00"],
  ]));
  it("a repeat goes from one day to another: both are in it, or nothing is", () => {
    all([["Course mondays 9-10am from 11 jan to 15 feb", "Course | 2027-01-11 | 09:00 to 10:00 | Every week on Monday, until 15 February 2027"], ["Course every monday from 11 jan", "Course | 2027-01-11 | Every week on Monday"], ["Course every monday from 11 jan 15 feb", "-"], ["Course every monday until 1 march from 11 jan to 15 feb", "-"]]);
  });
  it("whatever else looks like a day, a time or a repeat: nothing is taken", () => { for (const s of [
    "On call mon-fri 9-5", "Review first monday of the month 10am", "Trip 28-3 march", "Trip 15-12 march", "Gym every 0 days", "Gym every monday 0 times", "Rent 32nd every month", "Rent 1st and 15th every month", "Rent every month on the 1st and 15th", "Board 5th monday every month", "Payday last working day every month", "Drinks friday 5pm monthly",
    "Lunch 12 march 12-1", "Lunch on 12 march, 12-1", "Conference fri 12 march to sat 15 march", "Workshop friday 14-16", "Spurs friday 2-1", "Gym mon tue wed 7am", "Feed the cat 9am, 3pm", "Call fri 9am/10am", "Move 3pm call to friday 4pm", "Send Monday report friday 3pm", "Ask Ada tomorrow about Friday", "Notes from last friday 3pm", "Dinner friday 7", "Call friday 9.30", "Gym 3 times a week 7am", "Gym every eleven days 9am", "Board quarterly 10am", "Call after 3pm", "Open 8pm onwards", "Party fri 8pm-late", "Call 3pm London time", "Ada off 12, 13 march", "Plan next week friday 3pm", "Black Friday prep 3pm", "Call friday at half 3",
  ]) expect([s, say(s)]).toEqual([s, "-"]); });
  it("names, versions, prices and scores stay as they are", () => all([
    ["1:1 with Ada", "-"], ["24/7 cover", "-"], ["Q1 2-3 pager", "-"], ["Q1 2-3 pager friday", "Q1 2-3 pager | 2027-01-08"], ["iOS 18.2 release tomorrow", "iOS 18.2 release | 2027-01-02"], ["Ring 020 7946 0123 tomorrow", "Ring 020 7946 0123 | 2027-01-02"], ["Monday.com training 2pm", "Monday.com training | 14:00"], ["Black Friday prep tomorrow 3pm", "Black Friday prep | 2027-01-02 | 15:00"],
    ["Buy sun cream tomorrow", "Buy sun cream | 2027-01-02"], ["Theo's 40th friday 7pm", "Theo's 40th | 2027-01-08 | 19:00"], ["Budget 2027-28 friday", "Budget 2027-28 | 2027-01-08"], ["Interview 2nd round 2pm", "Interview 2nd round | 14:00"], ["Quarterly review 10am", "Quarterly review | 10:00"], ["March invoices 3pm", "March invoices | 15:00"],
  ]));
  it("nothing but a time is a title", () => { for (const s of ["", "1pm", "2-4pm", "every monday 9am", "12-15 march", "tomorrow"]) expect([s, say(s)]).toEqual([s, "-"]); });
  it("says which words it took", () => {
    expect(read("Standup every monday 9-9:15am")?.said).toEqual(["every monday", "9-9:15am"]); expect(read("Lisbon from 12 to 15 march")?.said).toEqual(["from 12 to 15 march"]); expect(read("Yoga 6pm every monday until 12 march")?.said).toEqual(["every monday", "until 12 march", "6pm"]);
  });
  it("a task: a length, and only the ways a task repeats", () => {
    all([["Shop signs 2-4pm", "Shop signs | 14:00 to 16:00"], ["Water the plants every monday 9am", "Water the plants | 2027-01-04 | 09:00 | Every week on Monday"], ["Pay the rent monthly", "Pay the rent | 2027-01-01 | Every month on the 1st"],
      ["Theo's birthday 12 January", "Theo's birthday | 2027-01-12"], ["Finish by friday", "Finish | 2027-01-08"]], { task: true });
    for (const s of ["Water the plants every 3 days 9am", "Insurance every year", "Lisbon 12-15 march", "Yoga every tue and thu", "Yoga every monday until 12 march"]) expect([s, say(s, { task: true })]).toEqual([s, "-"]);
  });
});
