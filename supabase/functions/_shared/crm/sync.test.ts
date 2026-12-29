// Who gets a record, what's worth keeping, and what isn't.
import { describe, expect, it } from "vitest";
import type { Member } from "./types.ts";
import type { MailMeta } from "./gmail.ts";
import { classify, companyNameFrom, CROWD, directory, eventKey, googleEvent, isAutomatedAddress, isPublicDomain, isRealReply, isRoleAddress, lessShared, listed, microsoftEvent, nameFor, readEmail, readMeeting, registrable, workDomain } from "./sync.ts";

const members = [{ id: "u1", name: "Ann", email: "ann@studio.co.uk", role: "owner" }, { id: "u2", name: "Bob", email: "bob@studio.co.uk", role: "member" }, { id: "u3", name: "Con", email: "con@client.com", role: "member" }, { id: "u4", name: "Gil", email: "gil@guesthouse.com", role: "guest" }] as Member[];
const dir = directory(members, [{ userId: "u1", address: "ann.home@gmail.com" }], { blockList: ["rival.com"], protectedList: ["lawyer@firm.com"] });
const ann = { userId: "u1", address: "ann@studio.co.uk" };
const p = (email: string, name = "") => ({ name, email });
const mail = (m: Partial<MailMeta>): MailMeta => ({ id: "1", threadId: "t", at: "2026-12-20T10:00:00.000Z", messageId: "Abc@acme.com", from: p("jane@acme.com", "Jane Doe"), to: [p("ann@studio.co.uk")], cc: [], replyTo: null, subject: "Hello", listId: "", bulk: false, autoReply: false, bounceOf: null, draft: false, junk: false, chat: false, sent: false, sentId: "", ...m });
const read = (m: Partial<MailMeta>, creation: "none" | "two_way" | "all" = "two_way") => readEmail(mail(m), ann, dir, creation as never);

describe("domains", () => {
  it("knows a company's domain from a mail provider's", () => {
    expect(["gmail.com", "GoogleMail.com", "outlook.com", "hotmail.co.uk", "icloud.com", "yahoo.co.jp", "proton.me", "gmx.de", "btinternet.com", "qq.com"].filter((d) => !isPublicDomain(d.toLowerCase()))).toEqual([]);
    expect([registrable("mail.eu.acme.co.uk"), registrable("a.b.acme.com"), registrable("acme.io")]).toEqual(["acme.co.uk", "acme.com", "acme.io"]);
    // two companies under one ending are never taken for the same
    for (const kind of ["ac", "co", "com", "edu", "gov", "net", "org"]) for (const country of ["uk", "sg", "au", "in", "za", "nz", "jp", "br"]) expect([registrable(`mail.north.${kind}.${country}`), registrable(`south.${kind}.${country}`)]).toEqual([`north.${kind}.${country}`, `south.${kind}.${country}`]);
    expect([workDomain("j@mail.acme.co.uk"), workDomain("j@gmail.com")]).toEqual(["acme.co.uk", null]);
    expect([companyNameFrom("blue-harbour.co.uk"), companyNameFrom("www.bbc.co.uk"), companyNameFrom("get-acme.com")]).toEqual(["Blue Harbour", "BBC", "Acme"]);
  });
});
describe("addresses", () => {
  it("tells machines from people", () => {
    for (const a of ["noreply@x.com", "no-reply@x.com", "do_not_reply@x.com", "donotreply@x.com", "mailer-daemon@x.com", "notifications@github.com", "bounces+123-abc=x.com@mail.x.com", "newsletter@x.com", "reply+abcdef0123456789@x.com", "calendar-notification@google.com"]) expect(isAutomatedAddress(a), a).toBe(true);
    for (const a of ["jane@x.com", "noel@x.com", "norah.reply@x.com", "autumn@x.com", "robotham@x.com", "bo.thill@x.com", "newsome@x.com", "alerton@x.com", "reply@x.com", "norton@x.com"]) expect(isAutomatedAddress(a), a).toBe(false);
    expect([isRoleAddress("info@x.com"), isRoleAddress("Ian@x.com".toLowerCase())]).toEqual([true, false]);
  });
  it("matches a list by address, by domain and by anything under it", () => {
    expect(["a@rival.com", "a@eu.rival.com", "a@notrival.com", "a@rival.com.evil.com"].map((e) => listed(["@rival.com"], e))).toEqual([true, true, false, false]);
    expect(listed(["*.rival.com", " https://www.other.com/x "], "z@other.com")).toBe(true);
    expect(listed([" "], "z@other.com")).toBe(false);
  });
  it("knows the team by every address, and doesn't take a contractor's client for the team", () => {
    expect(["ann.home@gmail.com", "carol@studio.co.uk", "jane@client.com", "jane@guesthouse.com", "x@rival.com", "noreply@acme.com", "jane@acme.com"].map((e) => classify(e, dir))).toEqual(["teammate", "internal", "outside", "outside", "blocked", "automated", "outside"]);
  });
});
describe("an email", () => {
  it("is kept once for everyone who has it, whatever its id's capitals", () => {
    expect(read({})).toMatchObject({ key: "m:abc@acme.com", direction: "in", userId: "u1", title: "Hello", people: [{ email: "jane@acme.com" }] });
    expect(read({ messageId: "" })?.key).toBe("m:ann@studio.co.uk:1");
  });
  it("makes records by the setting: only for people written to, for anyone, or never", () => {
    const wanted = (m: Partial<MailMeta>, c: "none" | "two_way" | "all") => read(m, c)?.wanted.map((a) => a.email);
    const sent = { from: p("ann@studio.co.uk"), to: [p("jane@acme.com"), p("info@acme.com")] };
    expect([wanted({}, "two_way"), wanted({}, "all"), wanted({}, "none")]).toEqual([[], ["jane@acme.com"], []]);
    expect([wanted(sent, "two_way"), wanted(sent, "none")]).toEqual([["jane@acme.com", "info@acme.com"], []]);
    expect(wanted({ from: p("info@acme.com") }, "all")).toEqual([]);
  });
  it("leaves out drafts, junk, newsletters, machines, the blocked and the team's own chat", () => {
    for (const m of [{ draft: true }, { junk: true }, { chat: true }, { bulk: true }, { autoReply: true }, { bounceOf: ["x@y.z"] }, { from: p("noreply@acme.com") }, { from: p("x@rival.com") }, { from: p("bob@studio.co.uk") }, { from: null }] as Partial<MailMeta>[]) expect(read(m, "all"), JSON.stringify(m)).toBeNull();
    expect(read({ from: p("ann@studio.co.uk"), to: [p("jane@acme.com"), p("x@rival.com")] })?.participants.map((x) => x.email)).toEqual(["ann@studio.co.uk", "jane@acme.com"]);
  });
  it("hides a protected person's subject, and makes nobody from an announcement", () => {
    expect(read({ from: p("lawyer@firm.com") })?.title).toBeNull();
    const crowd = read({ from: p("ann@studio.co.uk"), to: Array.from({ length: CROWD + 1 }, (_, i) => p(`p${i}@acme.com`)) }, "all");
    expect(crowd?.wanted).toEqual([]);
  });
  it("finds the person behind the team's own group address", () => {
    expect(read({ from: p("sales@studio.co.uk", "'Jane Doe' via Sales"), replyTo: p("jane@acme.com", "Jane Doe"), bulk: true, listId: "sales.studio.co.uk" })).toMatchObject({ direction: "in", people: [{ email: "jane@acme.com", name: "Jane Doe" }] });
  });
  it("takes what the mailbox sent from another of its owner's addresses as theirs, not as somebody new", () => {
    const alias = { sent: true, from: p("ann@other-brand.com", "Ann"), to: [p("jane@acme.com")], cc: [p("ann@other-brand.com")] };
    expect(read(alias, "all")).toMatchObject({ direction: "out", userId: "u1", people: [{ email: "jane@acme.com" }], wanted: [{ email: "jane@acme.com" }] });
    expect(isRealReply(mail(alias), dir)).toBe(false);
  });
  it("counts an answer from a person, not from their out-of-office", () => {
    expect([isRealReply(mail({}), dir), isRealReply(mail({ autoReply: true }), dir), isRealReply(mail({ from: p("ann@studio.co.uk") }), dir), isRealReply(mail({ bounceOf: ["a@b.c"] }), dir)]).toEqual([true, false, false, false]);
  });
});
describe("a meeting", () => {
  const event = (more: Record<string, unknown> = {}) => googleEvent({ id: "e", iCalUID: "E@google.com", status: "confirmed", summary: "Kick-off", start: { dateTime: "2026-12-28T10:00:00Z" }, end: { dateTime: "2026-12-28T11:00:00Z" }, organizer: { email: "ann@studio.co.uk", self: true }, attendees: [{ email: "ann@studio.co.uk", self: true, responseStatus: "accepted" }, { email: "jane@acme.com", displayName: "Jane Doe" }, { email: "room@resource.calendar.google.com" }], ...more });
  const fact = (more?: Record<string, unknown>) => { const e = event(more); return e && readMeeting(e, ann, dir, "two_way" as never); };
  it("is kept with its people, once, and each repeat apart", () => {
    expect(fact()).toMatchObject({ key: "e:e@google.com", kind: "meeting", title: "Kick-off", people: [{ email: "jane@acme.com" }] });
    const again = event({ recurringEventId: "r", originalStartTime: { dateTime: "2026-12-28T10:00:00Z" } })!;
    expect(eventKey(again)).toBe("e:e@google.com:2026-12-28T10:00:00.000Z");
  });
  it("isn't kept when it's off, was declined, or has nobody from outside", () => {
    expect(fact({ status: "cancelled" })).toBeNull();
    expect(fact({ attendees: [{ email: "ann@studio.co.uk", self: true, responseStatus: "declined" }, { email: "jane@acme.com" }] })).toBeNull();
    expect(fact({ attendees: [{ email: "ann@studio.co.uk", self: true }, { email: "bob@studio.co.uk" }] })).toBeNull();
    expect(event({ eventType: "outOfOffice" })).toBeNull();
  });
});
describe("what a calendar says", () => {
  it("knows a cancelled date of a repeating meeting by its series, and a private event in either calendar", () => {
    const slot = { recurringEventId: "series", originalStartTime: { dateTime: "2026-12-28T10:00:00Z" } };
    const gone = googleEvent({ id: "series_1", status: "cancelled", ...slot })!;
    expect(eventKey(gone)).toBe(eventKey(googleEvent({ id: "series_1", iCalUID: "series@google.com", status: "confirmed", start: slot.originalStartTime, end: slot.originalStartTime, ...slot })!));
    const at = { dateTime: "2026-12-28T10:00:00" }, attendees = [{ emailAddress: { address: "jane@acme.com" }, status: { response: "accepted" } }];
    const outlook = (sensitivity: string) => readMeeting(microsoftEvent({ id: "o", iCalUId: "o", subject: "Clinic", start: at, end: at, attendees, sensitivity })!, ann, dir, "all");
    expect([outlook("normal")?.title, outlook("private"), outlook("confidential")]).toEqual(["Clinic", null, null]);
  });
});
describe("what's known about a meeting, and who stays out", () => {
  const when = { start: { dateTime: "2026-12-28T10:00:00Z" }, end: { dateTime: "2026-12-28T11:00:00Z" } };
  const guests = [{ email: "ann@studio.co.uk", self: true, responseStatus: "accepted" }, { email: "jane@acme.com", responseStatus: "tentative" }, { email: "tom@acme.com", responseStatus: "needsAction" }];
  const google = (more: Record<string, unknown>) => readMeeting(googleEvent({ id: "e", iCalUID: "e", status: "confirmed", summary: "Plan", attendees: guests, ...when, ...more })!, ann, dir, "all")!;
  it("reads the join link, the place and the answers from either calendar", () => {
    const g = google({ hangoutLink: "https://meet.google.com/abc-defg-hij", location: "Room 4" });
    expect(g).toMatchObject({ joinUrl: "https://meet.google.com/abc-defg-hij", place: "Room 4", protected: false });
    expect(g.participants.map((x) => [x.email, x.response])).toEqual([["ann@studio.co.uk", "accepted"], ["jane@acme.com", "tentative"], ["tom@acme.com", "none"]]);
    expect(google({ location: "https://us02web.zoom.us/j/123?pwd=x" })).toMatchObject({ joinUrl: "https://us02web.zoom.us/j/123?pwd=x", place: null });
    const at = { dateTime: "2026-12-28T10:00:00.0000000", timeZone: "UTC" }, person = (address: string, response: string) => ({ emailAddress: { address, name: "" }, status: { response } });
    const o = readMeeting(microsoftEvent({ id: "o", iCalUId: "o", subject: "Plan", start: at, end: at, attendees: [person("jane@acme.com", "tentativelyAccepted")], onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/x" }, location: { displayName: "Desk" } })!, ann, dir, "all")!;
    expect(o).toMatchObject({ joinUrl: "https://teams.microsoft.com/l/meetup-join/x", place: "Desk" });
    expect(o.participants.find((x) => x.email === "jane@acme.com")!.response).toBe("tentative");
  });
  it("leaves out the half of an emoji that a guest's long name was cut at: the database takes no meeting with one in it", () => {
    const long = { email: "jane@acme.com", displayName: "J" + "\u{1F600}".repeat(80) };
    expect(google({ attendees: [guests[0], long] }).participants.find((x) => x.email === long.email)!.name).toBe("J" + "\u{1F600}".repeat(59));
  });
  it("offers a link only to the services people know, over https", () => {
    for (const bad of ["http://meet.google.com/abc", "https://meet.google.com.evil.com/abc", "https://evil.com/zoom.us/j/1", "https://zoom.us@evil.com/j/1", "https://notzoom.us/j/1", "javascript:alert(1)"]) expect(google({ location: bad }).joinUrl, bad).toBeNull();
  });
  it("says only who and when about anything with a protected address", () => {
    const f = google({ attendees: [...guests, { email: "lawyer@firm.com" }], hangoutLink: "https://meet.google.com/abc-defg-hij", location: "Court" });
    expect(f).toMatchObject({ protected: true, title: null, joinUrl: null, place: null });
    expect(read({ from: p("lawyer@firm.com") })).toMatchObject({ protected: true, title: null });
    expect(read({})).toMatchObject({ protected: false });
  });
  it("adds a mailbox's own keep-out list and other addresses, and leaves out whoever was forgotten", () => {
    const own: typeof dir = { ...directory(members, [{ userId: "u1", address: "ann.home@gmail.com", sendAs: [{ address: "hello@brand.com", name: "" }] }], { blockList: ["rival.com"], protectedList: [] }, { block: ["home.com"], aliases: [{ address: "ann@old-brand.com", userId: "u1" }] }), forgotten: new Set(["gone@acme.com"]) };
    expect(["mum@home.com", "x@rival.com", "gone@acme.com", "hello@brand.com", "ann@old-brand.com", "jane@brand.com", "jane@acme.com"].map((e) => classify(e, own))).toEqual(["blocked", "blocked", "blocked", "teammate", "teammate", "outside", "outside"]);
    expect(classify("mum@home.com", dir)).toBe("outside");
    const f = readEmail(mail({ cc: [p("gone@acme.com")] }), ann, own, "all")!;
    expect(f.participants.map((x) => x.email)).toEqual(["jane@acme.com", "ann@studio.co.uk"]);
    expect(readEmail(mail({ from: p("gone@acme.com") }), ann, own, "all")).toBeNull();
  });
  it("leaves whoever was forgotten out of the title of what others were on, when it's read again", () => {
    const gone: typeof dir = { ...dir, forgotten: new Set(["alfie.marsh@acme.com"]) };
    const title = (summary: string, name?: string, other = "Tom Hill") => readMeeting(googleEvent({ id: "e", iCalUID: "e", status: "confirmed", summary, attendees: [guests[0], { email: "alfie.marsh@acme.com", ...(name ? { displayName: name } : {}) }, { email: "tom@acme.com", displayName: other }], ...when })!, ann, gone, "all")!.title;
    expect(title("Coffee with Alfie Marsh and Tom", "Alfie Marsh")).toBe("Coffee with (name removed) and Tom");
    expect(title("ALFIE  MARSH: alfie.marsh@acme.com", "A. Marsh")).toBe("(name removed): (name removed)");
    expect([title("Alfie <> Tom"), title("Alfie <> Tom", undefined, "Alfie Hill"), title("Marshall plan"), title("")]).toEqual(["(name removed) <> Tom", "Alfie <> Tom", "Marshall plan", "(No title)"]);
    expect(readEmail(mail({ subject: "Re: Alfie Marsh", cc: [p("alfie.marsh@acme.com", "Alfie Marsh")] }), ann, gone, "all")!.title).toBe("Re: (name removed)");
    expect(readEmail(mail({ subject: "Re: Alfie Marsh" }), ann, gone, "all")!.title).toBe("Re: Alfie Marsh");
  });
});
describe("names and sharing", () => {
  it("makes a name from what there is", () => {
    expect([nameFor(p("jane.doe@acme.com", "")).full, nameFor(p("j@a.com", "Jane Doe (Acme)")).full, nameFor(p("j@a.com", "'Jane Doe' via Sales")).full, nameFor(p("jane@acme.com", "jane@acme.com")).full]).toEqual(["Jane Doe", "Jane Doe", "Jane Doe", "Jane"]);
  });
  it("keeps to the more private of two settings", () => { expect([lessShared("full", "metadata"), lessShared("subject", "full")]).toEqual(["metadata", "subject"]); });
});
