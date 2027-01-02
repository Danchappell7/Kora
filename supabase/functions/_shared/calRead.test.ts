// @vitest-environment node
/* What Google and Outlook say about an event, as the Calendar page has it. */
import { describe, expect, it } from "vitest";
import { GOOGLE_COLOURS, googleColour, googleDetails, joinOf, microsoftDetails, splitNotes, type Raw } from "./calRead.ts";

const mine = { writes: true, role: "owner", email: "ada@people.example" };
const g = (over: Raw = {}): Raw => ({ id: "abc", etag: '"1"', status: "confirmed", htmlLink: "https://www.google.com/calendar/event?eid=1", organizer: { email: "ada@people.example", self: true }, start: { dateTime: "2027-01-04T09:00:00Z", timeZone: "Europe/London" }, end: { dateTime: "2027-01-04T09:30:00Z" }, reminders: { useDefault: true }, ...over });
const invited = (over: Raw = {}) => g({ organizer: { email: "kit@gantry.example", displayName: "Kit" }, attendees: [{ email: "ada@people.example", self: true, responseStatus: "needsAction" }, { email: "kit@gantry.example", organizer: true, responseStatus: "accepted" }, { email: "sol@gantry.example", responseStatus: "declined", optional: true, comment: "On a train" }, { email: "room@resource.calendar.google.com", resource: true }], ...over });

describe("Google", () => {
  it("your own event: changed freely, nobody asked you", () => {
    expect(googleDetails(g({ location: "Room 2", description: "<b>Notes</b>", colorId: "11", transparency: "transparent", visibility: "private", reminders: { useDefault: false, overrides: [{ method: "email", minutes: 60 }, { method: "popup", minutes: 10 }] } }), mine)).toEqual({
      attendees: [{ email: "ada@people.example", name: "", organizer: true, self: true }], ref: "abc", etag: '"1"', location: "Room 2", description: "<b>Notes</b>", link: "https://www.google.com/calendar/event?eid=1",
      free: true, privacy: "private", tz: "Europe/London", ownColor: true, color: "#d50000", canEdit: true, canInvite: true, reminders: [10, 60] });
  });
  it("an invitation: your answer and theirs, and it's whoever made it that changes it", () => {
    const d = googleDetails(invited(), mine);
    expect(d).toMatchObject({ mine: "asked", canEdit: false, canInvite: true, reminders: null });
    expect(d.attendees).toEqual([{ email: "kit@gantry.example", name: "Kit", organizer: true, rsvp: "yes" }, { email: "ada@people.example", name: "", rsvp: "asked", self: true }, { email: "sol@gantry.example", name: "", declined: true, rsvp: "no", optional: true, note: "On a train" }]);
    expect(googleDetails(invited({ guestsCanModify: true }), mine).canEdit).toBe(true);
    expect(googleDetails(invited({ guestsCanInviteOthers: false }), mine).canInvite).toBe(false);
  });
  it("is only read where the calendar, the account or the event itself says so", () => {
    for (const [e, c] of [[g(), { writes: false, role: "owner" }], [g(), { writes: true, role: "reader" }], [g({ locked: true }), mine], [g({ eventType: "birthday" }), mine], [g({ eventType: "workingLocation" }), mine], [invited({ guestsCanModify: true }), { writes: false }]] as const) expect(googleDetails(e, c)).toMatchObject({ canEdit: false, canInvite: false });
  });
  it("focus time, a maybe, one of a series; and long notes wait until it's opened", () => {
    expect(googleDetails(g({ eventType: "focusTime", status: "tentative", recurringEventId: "abc0" }), mine)).toMatchObject({ kind: "focus", tentative: true, series: "abc0" });
    const long = g({ description: "x".repeat(4001) });
    expect(googleDetails(long, mine).description).toBeUndefined();
    expect(googleDetails(long, { ...mine, all: true }).description).toHaveLength(4001);
    expect(googleDetails(g({ htmlLink: "javascript:alert(1)" }), mine).link).toBeUndefined();
  });
  it("a colour becomes the nearest Google has", () => { GOOGLE_COLOURS.forEach((c, i) => expect(googleColour(c)).toBe(String(i + 1))); expect(googleColour("#d01010")).toBe("11"); });
});

describe("the link to join", () => {
  it("is found wherever it is, with the service's name", () => {
    expect(joinOf("https://meet.google.com/abc-defg-hij")).toEqual({ url: "https://meet.google.com/abc-defg-hij", name: "Google Meet" });
    expect(joinOf(undefined, "Room 2", '<a href="https://us02web.zoom.us/j/123?pwd=x&amp;from=y">Join</a>')).toEqual({ url: "https://us02web.zoom.us/j/123?pwd=x&from=y", name: "Zoom" });
    expect(joinOf("https://teams.microsoft.com/l/meetup-join/1")?.name).toBe("Microsoft Teams");
    expect(joinOf("https://gantry.webex.com/meet/kit")?.name).toBe("Webex");
  });
  it("is never another site's, nor one that isn't safe", () => {
    for (const u of ["http://zoom.us/j/1", "https://zoom.us.evil.example/j/1", "https://evil.example/?https=zoom.us", "https://meet.google.com@evil.example/x", "https://meet.google.com", "zoom.us/j/1", "javascript:alert(1)"]) expect(joinOf(u), u).toBeUndefined();
  });
});

const TEAMS = `<div>________________________________________________________________________________</div><div><a href="https://teams.microsoft.com/l/meetup-join/9">Join</a></div></body></html>`;
const m = (over: Raw = {}): Raw => ({ "@odata.etag": 'W/"1"', id: "AAA", isOrganizer: true, start: { dateTime: "2027-01-04T09:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2027-01-04T09:30:00.0000000", timeZone: "UTC" }, showAs: "busy", sensitivity: "normal", isReminderOn: true, reminderMinutesBeforeStart: 15, originalStartTimeZone: "GMT Standard Time", organizer: { emailAddress: { address: "ada@people.example", name: "Ada" } }, body: { contentType: "html", content: "<html><head><style>p{}</style></head><body></body></html>" }, location: { displayName: "" }, webLink: "https://outlook.office365.com/owa/?itemid=1", attendees: [], ...over });
describe("Outlook", () => {
  it("your own event", () => {
    expect(microsoftDetails(m({ location: { displayName: "Room 2" }, showAs: "oof", sensitivity: "private", body: { contentType: "html", content: "<html><head></head><body><p>Bring the plan</p></body></html>" } }), mine)).toEqual({
      attendees: [{ email: "ada@people.example", name: "Ada", organizer: true, self: true }], ref: "AAA", etag: 'W/"1"', location: "Room 2", description: "<p>Bring the plan</p>", link: "https://outlook.office365.com/owa/?itemid=1",
      privacy: "private", kind: "away", tz: "Europe/London", canEdit: true, canInvite: true, reminders: [15] });
    expect(microsoftDetails(m({ isReminderOn: false, showAs: "free" }), mine)).toMatchObject({ reminders: [], free: true });
    expect(microsoftDetails(m({ body: { contentType: "html", content: "<html><body><div><br></div>&nbsp;</body></html>" } }), mine).description).toBeUndefined();
  });
  it("an invitation: what you said, and nothing guessed about the others", () => {
    const d = microsoftDetails(m({ isOrganizer: false, showAs: "tentative", responseStatus: { response: "notResponded" }, seriesMasterId: "MMM", organizer: { emailAddress: { address: "kit@gantry.example", name: "Kit" } }, attendees: [{ type: "required", status: { response: "none" }, emailAddress: { address: "Ada@People.example", name: "Ada" } }, { type: "optional", status: { response: "none" }, emailAddress: { address: "sol@gantry.example", name: "Sol" } }] }), mine);
    expect(d).toMatchObject({ mine: "asked", canEdit: false, canInvite: false, series: "MMM" });
    expect(d.tentative).toBeUndefined();
    expect(d.attendees).toEqual([{ email: "kit@gantry.example", name: "Kit", organizer: true }, { email: "ada@people.example", name: "Ada", self: true }, { email: "sol@gantry.example", name: "Sol", optional: true }]);
    expect(microsoftDetails(m({ isOrganizer: false, responseStatus: { response: "tentativelyAccepted" } }), mine).mine).toBe("maybe");
  });
  it("the notes of a Teams meeting come without what Outlook puts under them, and its link is the way in", () => {
    const content = `<html><body><p>Agenda</p>${TEAMS}`;
    expect(splitNotes(content)).toEqual({ notes: "<html><body><p>Agenda</p>", rest: TEAMS });
    expect(microsoftDetails(m({ isOnlineMeeting: true, body: { contentType: "html", content } }), mine)).toMatchObject({ description: "<p>Agenda</p>", join: { url: "https://teams.microsoft.com/l/meetup-join/9", name: "Microsoft Teams" } });
    expect(splitNotes("no line")).toEqual({ notes: "no line", rest: "" });
  });
});

it("a day that was moved by itself says so: its time isn't the series' own", () => {
  const at = (originalStartTime: Raw, over: Raw = {}) => googleDetails(g({ recurringEventId: "S", originalStartTime, ...over }), mine).moved;
  expect([at({ dateTime: "2027-01-04T10:00:00+01:00" }), at({ dateTime: "2027-01-04T08:00:00Z" }), at({ date: "2027-01-04" }), at({ date: "2027-01-04" }, { start: { date: "2027-01-04" } }), at({ date: "2027-01-03" }, { start: { date: "2027-01-04" } })]).toEqual([undefined, true, true, undefined, true]);
  const o = (originalStart: string, over: Raw = {}) => microsoftDetails(m({ seriesMasterId: "S", type: "exception", originalStart, ...over }), mine).moved, whole = { isAllDay: true, start: { dateTime: "2027-01-04T00:00:00.0000000" }, end: { dateTime: "2027-01-05T00:00:00.0000000" } };
  expect([o("2027-01-04T09:00:00Z"), o("2027-01-04T08:00:00Z"), o("2027-01-04T05:00:00Z", whole), o("2027-01-02T05:00:00Z", whole), o("2027-01-04T08:00:00Z", { type: "occurrence" })]).toEqual([undefined, true, undefined, true, undefined]);
});
