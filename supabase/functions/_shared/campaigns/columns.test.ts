import { describe, expect, it } from "vitest";
import { addressOf, asBefore, change, DAY, forBrand, headerAt, idsIn, lookAt, nameFields, partsOf, plainName, readDay, readYes, sameColumns, saying, saysHere, sortRows, toAsk, verdictOf, WORTH_A_LOOK, yesesTo, type Answers, type Column, type Look, type Sorted } from "./columns.ts";
import type { ContactField, SourceMeans } from "./types.ts";

/* A file as its lines, commas and all. People are "ann", "bob"…: their address goes in by itself. */
const cellsOf = (line: string) => line.split("|").map((c) => c.trim());
const look = (lines: string[], o: { fields?: ContactField[]; fileName?: string } = {}): Look & { cells: string[][] } => {
  const [head, ...rest] = lines.map(cellsOf), l = lookAt(head, { fields: o.fields ?? [], fileName: o.fileName ?? "people.csv" });
  rest.forEach((r) => l.row(r));
  return { ...l.done(), cells: rest };
};
const NOW = new Date("2026-12-29T12:00:00Z");
const sort = (l: { columns: Column[]; cells: string[][] }, means: SourceMeans = "people", columns = l.columns): Sorted => { const s = sortRows({ means, columns, now: NOW }); l.cells.forEach((r, i) => s.row(r, i + 2)); return s.done(); };
const who = (rows: { email: string }[]) => rows.map((r) => r.email.split("@")[0]);
const col = (l: Look, header: string): Column => l.columns.find((c) => c.header === header)!;
const at = (name: string) => `${name}@acme.example`;
/** What a file with this one column says about somebody with this in it. */
const said = (header: string, value: string, others: string[] = []) => {
  const l = look([`email|${header}`, `${at("ann")}|${value}`, ...others.map((v, i) => `p${i}@acme.example|${v}`)]), s = sort(l);
  return { asked: toAsk(l.columns).some((a) => a.at === 1), is: who(s.never).includes("ann") ? "never" : who(s.saidNo).includes("ann") ? "no" : who(s.agreed).includes("ann") ? "yes" : "neither", c: l.columns[1] };
};

describe("a no is never missed", () => {
  it.each([
    ["unsubscribedChannelIds", "[12345]"], ["unsubscribedChannelIds", "123,456"], ["unsubscribedChannelIds", "1.23456E+11"], ["unsubscribedMessageTypeIds", "[7]"], ["Unsubscribed", "yes"], ["Unsubscribed?", "TRUE"], ["unsubscribed", "1"], ["Unsubscribed", "x"], ["Unsubscribed", "✓"], ["Unsubscribed", "✗"],
    ["UNSUB_TIME", "2023-04-01 10:00:00"], ["Unsubscribed at", "01/04/2023"], ["UNSUB_REASON", "Too many emails"], ["Un-subscribed", "Yes"], ["un_subscribed", "Y"], ["Opt out", "Yes"], ["OptOut", "TRUE"], ["Email Opt Out", "1"], ["Opted-out", "true"], ["HasOptedOutOfEmail", "true"], ["Opted out of email: Marketing Information", "true"],
    ["Unsubscribed from all email", "true"], ["Do not email", "yes"], ["Do Not Contact", "Y"], ["Don’t email", "yes"], ["DNC", "1"], ["No marketing", "yes"], ["Consent withdrawn", "12 May 2024"], ["Withdrew consent", "yes"], ["No emails please", "yes"], ["Désabonné", "oui"], ["Do not allow bulk emails", "Do Not Allow"], ["DND", "x"], ["Unsuscribed", "1"], ["I do not want to hear from you", "X"], ["Abgemeldet", "Ja"], ["Would you prefer not to receive our emails?", "Yes"], ["Please tick if you don’t wish to be contacted", "ticked"],
    ["Status", "Unsubscribed"], ["status", "unsubscribed "], ["Email status", "Opted out"], ["Subscriber status", "UNSUBSCRIBED"], ["Email Marketing Consent", "UNSUBSCRIBED"], ["Subscribed", "Unsubscribed"], ["Newsletter", "Opted-out"], ["Marketing", "No thanks"], ["Consent", "Refused"], ["Consent", "Withdrawn"], ["Marketing consent", "Declined"],
    ["Notes", "asked to unsubscribe in May"], ["Notes", "Please do not email him"], ["Tags", "\"VIP\",\"do-not-email\""], ["Comments", "DON'T CONTACT"], ["Anything", "no more emails!"], ["Segment", "Opted_out 2023"], ["Statut", "Désabonné"], ["Status", "abgemeldet"],
  ])("“%s” with “%s” in it", (header, value) => {
    const r = said(header, value, ["", "Something else", ""]);
    expect(r.is, `${header}: ${value}`).toBe("no");
  });
  // …and as somebody types it into a note
  const NOTED = ["Please remove from mailing list", "removed him from our email list 3/4", "pls take off mailing list", "taken off the newsletter", "asked us to stop emailing", "stop sending her emails", "Stopped all marketing", "Doesn’t want emails", "does not want to be contacted", "didn't want any more newsletters", "no longer wants our emails",
    "NOT TO BE CONTACTED", "must not be emailed", "shouldn’t be emailed", "don't send any marketing", "do not send her offers", "not interested in newsletters", "complained about emails", "consent withdrawn 12/5", "has withdrawn her consent", "declined marketing", "marketing: declined", "Refused newsletter", "GDPR delete request", "right to be forgotten", "erasure request 2024", "delete from list",
    "Please remove from email", "take her off email", "doesn't want email", "STOP EMAIL", "refused to be emailed", "complaint re too many emails", "does not wish to be contacted", "would rather not get emails", "opt her out", "prefers no contact", "no thanks to emails", "asked not to be emailed", "GDPR request - delete", "wants no more contact", "removed at own request",
    "asked not to receive marketing emails", "has asked not to be sent newsletters", "asked not to be on the mailing list", "opted not to receive marketing", "Please don’t add to mailing list", "do not put her on the email list", "said no to newsletters", "no to marketing", "no mailshots", "has left the mailing list", "objects to direct marketing", "Exclude from marketing", "excluded from newsletter", "cancelled newsletter", "cancel her emails",
    "hasn’t agreed to emails", "didn't consent to marketing", "No consent for marketing", "did not opt in", "not opted in", "not on mailing list"];
  const ALONE = ["Remove me", "please take him off", "No contact", "delete her please", "STOP", "stop sending me stuff", "asked to be removed", "Emails: no", "marketing off", "email consent: N"];
  it.each([...NOTED, ...ALONE])("a note that says “%s”", (note) => { expect(said("Notes", note, ["Loves the Tuesday class", "Paid in May", "Left a scarf behind"]).is).toBe("no"); });
  it("a note about something else says nothing, however close it comes", () => {
    for (const note of ["Removed from the waiting list", "taken off the 6pm class", "asked to be removed from Tuesday", "could not be contacted by phone", "took details from email", "Membership stopped by phone", "Wants the newsletter", "Contacted by email 3 March", "Doesn’t want a locker", "not interested in yoga", "complained about the showers", "Card declined", "refused a refund", "Marketing manager at Acme", "photo consent form signed", "remove card details", "be off sick until May", "Send invoice by email",
      "Card declined, emailed him", "Payment declined - email sent", "Membership stopped, emailed her", "deleted attachment from email", "Doesn’t want a locker, contacted by phone", "complained, emailed her back", "Complained about the showers by email", "withdrawn photo consent", "Sent email, declined", "taken off class, newsletter sent", "No contact number", "Removed from Tuesday at her request", "take him through the waiver", "unsubstantiated claim",
      "asked not to be on the waiting list", "not on the list for Saturday", "did not receive our email", "asked why she didn’t receive emails", "best no to contact: 020 7946 0000", "left her bag, emailed", "asked to receive marketing emails", "asked to be on the mailing list", "Emails: not sure", "do not add to Tuesday, emailed her", "not to be booked with Sam", "said no to a refund", "asked to be removed from the 6pm", "Cancelled, email sent", "excluded from the 6pm", "no photo consent", "didn’t agree to the new terms", "stopped coming in May"]) expect([note, said("Notes", note, ["Loves the Tuesday class", "Paid in May", "Left a scarf behind"]).is]).toEqual([note, "yes"]);
  });
  it("in a name, or where the day should be, as people write it when there's nowhere else to", () => {
    const l = look(["Email|First name|Last name|Opt-in date", `${at("ann")}|Ann|Smith (DO NOT EMAIL)|2024-01-02`, `${at("bob")}|Bob UNSUBSCRIBED|Jones|2024-01-02`, `${at("cat")}|Cat|Lee|Unsubscribed`, `${at("dan")}|Dan|Hall (deceased)|2024-01-02`, ...Array.from({ length: 40 }, (_, i) => `p${i}@acme.example|Pat|Hill|2024-01-0${1 + (i % 9)}`)]), s = sort(l);
    expect(l.columns.map((c) => c.means)).toEqual(["email", "first", "last", "agreed_at"]);
    expect([who(s.saidNo), who(s.never), s.agreed.length, saying(l.columns[2], "no"), saying(l.columns[3], "no")]).toEqual([["ann", "bob", "cat"], ["dan"], 40, 1, 1]);
  });
  it("an address with one of those words in it is only an address", () => { const l = look(["Email|Name", "unsubscribe@acme.example|Ada", "stop.mail@acme.example|Ben"]); expect(who(sort(l).agreed)).toEqual(["unsubscribe", "stop.mail"]); });
  it("a line without an address that says no is pointed out: it may be a heading over the people who did", () => {
    const s = sort(look(["Email|Name", `${at("ann")}|Ann`, "UNSUBSCRIBED|", `${at("bob")}|Bob`, "Paid in May|", "ben at acme|opted out"]));
    expect([s.signs, s.badCount, who(s.agreed)]).toEqual([[{ line: 3, value: "UNSUBSCRIBED" }, { line: 6, value: "ben at acme opted out" }], 3, ["ann", "bob"]]);
    // why there's no address isn't a no
    expect(sort(look(["Email|Name", `${at("ann")}|Ann`, "no email|Bob", "NO EMAIL GIVEN|Cat", "email invalid|Eve", "no emails please|Fay"])).signs.map((x) => x.line)).toEqual([6]);
  });
  it("and so is one with nothing but a word for them, as people write over a list; not where the word has other things beside it", () => {
    const over = (h: string) => sort(look(["Email|Name", `${at("ann")}|Ann`, h, `${at("bob")}|Bob`])).signs.map((x) => x.value);
    for (const h of ["Do not email:", "DON’T SEND", "Bounced", "Complaints", "Blacklist", "Suppressed", "People who said no"]) expect(over(`${h}|`), h).toEqual([h]);
    for (const h of ["Members|", "January 2026|", "no email|", "not a valid email|", "Bounced|Ben"]) expect(over(h), h).toEqual([]);
  });
  it("two lists side by side: whoever's under “Unsubscribed” is asked about, and nobody beside them is taken to have said no", () => {
    for (const lines of [["Subscribed|Unsubscribed", `${at("ann")}|${at("bob")}`, `${at("cat")}|${at("dan")}`], ["Email|Opted out", `${at("ann")}|${at("bob")}`, `${at("cat")}|${at("dan")}`, `|${at("eve")}`, `|${at("fay")}`]]) {
      const l = look(lines), s = sort(l);
      expect([l.columns[0].means, l.columns[1].second, toAsk(l.columns).map((a) => [a.at, a.what]), who(s.saidNo)]).toEqual(["email", true, [[1, "column"]], []]);
    }
    // neither is called what a column of addresses is called: the people aren't the ones who said no, however many of those there are
    const m = look(["Customers|Unsubscribed", `${at("ann")}|${at("bob")}`, `|${at("cat")}`, `|${at("dan")}`]);
    expect([m.columns.map((c) => c.means), m.columns[1].second, who(sort(m).agreed)]).toEqual([["email", "out"], true, ["ann"]]);
    // their own address again, on the lines where they've said no, is a no
    const l = look(["Email|Unsubscribed email", `${at("ann")}|ANN@acme.example`, `${at("bob")}|`, `${at("cat")}|${at("cat")}`]);
    expect([toAsk(l.columns), who(sort(l).saidNo)]).toEqual([[], ["ann", "cat"]]);
  });
  it("one column of addresses, called after what they said", () => {
    const g = (header: string) => look([header, at("ann"), at("bob")]).guess;
    expect([g("Unsubscribed"), g("Bounced emails")?.means, g("Do not email")?.means, g("Members"), g("Email")]).toEqual([{ means: "said_no", why: "Its addresses are under “Unsubscribed”." }, "never", "said_no", null, null]);
  });
  it("what could be about it and can't be read is asked about, never quietly left out", () => {
    const many = (header: string, f: (i: number) => string) => look([`Email|${header}`, ...Array.from({ length: 60 }, (_, i) => `p${i}@acme.example|${f(i)}`)]), asked = (l: Look) => toAsk(l.columns).map((a) => a.what);
    expect([asked(many("Contact preferences", (i) => `Phone, email, post ${i % 15}`)), asked(many("Communications", (i) => `Way ${i}`)), asked(many("Blocked", (i) => (i % 9 ? "No" : "Yes"))), asked(many("Deleted?", (i) => (i % 9 ? "" : "TRUE")))]).toEqual([["column"], ["column"], ["answers"], ["answers"]]);
    expect([asked(many("Subscription", (i) => `Plan ${i % 20}`)), asked(many("Marketing cost", (i) => `${i * 7}`)), asked(many("Favourite", (i) => `Class ${i % 20}`)), asked(many("Member", (i) => (i % 9 ? "No" : "Yes")))]).toEqual([[], [], [], []]);
  });
  it.each([
    ["Would you like to hear about future events?", "No"], ["I want to hear from you", "X"], ["Are you happy to receive information about our classes?", "N"], ["Keep me informed", "No"], ["Opt-In", "2"], ["Marketing", "2"], ["Newsletter", "0.0"], ["I do not want to receive a towel", "Yes"],
    ["Reason", "COMPLAINT"], ["Reason", "BOUNCE"], ["Email deliverability status", "Bounced"], ["Email check", "invalid"], ["Group", "Ex-subscribers"], ["Baja", "sí"], ["Fecha de baja", "2026-01-02"], ["Estado", "Baja"], ["Send?", "N"], ["Include", "No"],
  ])("“%s” with “%s” in it is asked about: a question as the form put it, an answer in numbers, one word of why", (header, value) => { const r = said(header, value, ["1", "1"].map((v) => (/^\d/.test(value) ? v : ""))); expect([r.asked, r.is]).toEqual([true, "neither"]); });
  it.each([["How did you hear about us?", "Instagram"], ["Received", "Yes"], ["Do you want to be photographed?", "No"], ["Visits", "2"], ["Offers used", "14"], ["Result", "Won"], ["Region", "Baja California"]])("“%s” with “%s” in it is about something else", (header, value) => { const r = said(header, value, ["", ""]); expect([r.asked, r.is]).toEqual([false, "yes"]); });
  it.each([
    ["CLEAN_TIME", "2023-04-01 10:00:00"], ["Bounced", "yes"], ["Email Bounced Date", "2023-04-01"], ["Email hard bounce reason", "OTHER"], ["Hard bounce", "1"], ["Email Suppressions", "HARD_BOUNCE"], ["Email Suppressions", "['SPAM_COMPLAINT']"], ["recipientState", "HardBounce"], ["recipientState", "Complaint"], ["recipientState", "Suppressed"], ["Spam complaint", "yes"],
    ["Email status", "Cleaned"], ["Email status", "Bounced"], ["Email status", "invalid"], ["Notes", "Marked as spam 2021"], ["Contact status", "Hard bounced"], ["Notes", "Email address invalid"], ["Suppressed", "true"],
  ])("“%s” with “%s” in it: never", (header, value) => expect(said(header, value, ["", "Something else", ""]).is).toBe("never"));

  it.each(["Subscription cancelled at", "Cancelled subscription date", "Subscription end date", "Subscribed until", "Opt-in expires", "Consent expiry", "Left mailing list", "Newsletter ended on", "Removed from list"])("“%s” with a day in it isn't the day they agreed: it has to be asked, and it can be a no", (header) => {
    const l = look([`Email|${header}`, `${at("ann")}|2024-03-05`, `${at("bob")}|`, `${at("cat")}|2025-01-02`]), c = l.columns[1];
    expect([c.means, toAsk(l.columns).map((a) => [a.at, a.what]), who(sort(l).agreed)]).toEqual(["said", [[1, "answers"]], ["bob"]]);
    const s = sort(l, "people", [l.columns[0], c.listed.reduce((x, v) => saysHere(x, v.value, "no"), c)]); expect([who(s.saidNo), who(s.agreed)]).toEqual([["ann", "cat"], ["bob"]]);
  });
  it("why somebody's subscription was cancelled, in everybody's own words, is one question and not forty", () => {
    const l = look(["Email|Subscription cancelled because", ...Array.from({ length: 30 }, (_, i) => `p${i}@acme.example|Reason ${i}`), `${at("ann")}|`]);
    expect(toAsk(l.columns).map((a) => [a.at, a.what])).toEqual([[1, "column"]]);
    expect(sort(l, "people", change(l.columns, 1, "said", { speaks: "no" })).saidNo).toHaveLength(30);
  });

  it("counts a no in a column that's kept for something else", () => {
    const tags: ContactField = { key: "tags", label: "Tags", type: "text" }, lines = ["Email|Tags", `${at("ann")}|VIP, unsubscribed`, `${at("cat")}|hard bounce`, ...["VIP", "Leeds", "Trial", "Press"].map((t) => `${at("bob")}|${t}`)];
    // known already, by its name; and kept because somebody says so
    for (const l of [look(lines, { fields: [tags] }), (() => { const x = look(lines); return { ...x, columns: change(x.columns, 1, "field") }; })()]) {
      expect(l.columns[1].means).toBe("field");
      const s = sort(l);
      expect([who(s.saidNo), who(s.never), who(s.agreed), saying(l.columns[1], "no"), saying(l.columns[1], "never")]).toEqual([["ann"], ["cat"], ["bob"], 1, 1]);
      expect(Object.values(s.saidNo[0].attrs!)).toEqual(["VIP, unsubscribed"]);
    }
  });
  it("doesn't read a line that has slipped, and says so", () => {
    const l = look(["Email|Company|Subscribed|Unsubscribed", `${at("ann")}|Acme|yes|`]), s = sortRows({ means: "people", columns: l.columns, width: 4, now: NOW });
    s.row([at("ann"), "Acme", "yes", ""], 2); s.row([at("bob"), "Smith", " Jones and Co", "yes", "yes"], 3); s.row([at("cat"), "Acme", "yes", "", "", " "], 4);
    const done = s.done();
    expect([who(done.agreed), done.badCount, done.bad]).toEqual([["ann", "cat"], 1, [{ line: 3, value: at("bob"), why: "It has more on it than the file has columns, so we can’t tell what’s what." }]]);
  });
  /** a file as it's read from beginning to end, with its lines as long as they come */
  const lines = (means: SourceMeans, head: string, ...rest: string[]) => { const l = look([head, ...rest]), s = sortRows({ means, columns: l.columns, width: cellsOf(head).length, now: NOW }); l.cells.forEach((r, i) => s.row(r, i + 2)); return s.done(); };
  it("a record cut in two by a line break: what the other half says about them can't be told, so they don't come in, and it says so", () => {
    const why = "It stops halfway, so we can’t tell what the rest of it says.", H = "Email|Address|Unsubscribed|Bounced", rest = [`${at("ann")}|1 High St|no|no`, `${at("bob")}|2 High St`, "Flat 3|yes|no", `${at("cat")}|4 High St|yes|no`];
    const s = lines("people", H, ...rest);
    expect([who(s.agreed), who(s.saidNo), s.bad]).toEqual([["ann"], ["cat"], [{ line: 3, value: at("bob"), why }, { line: 4, value: "Flat 3", why: "It isn’t an address." }]]);
    // a no on the half with their address on is a no; and a file that ends halfway does the same to the last one in it
    expect(who(lines("people", H, `${at("ann")}|1 High St|no|no`, `${at("bob")}|2 High St|yes`, "Flat 3|no").saidNo)).toEqual(["bob"]);
    const end = lines("people", H, `${at("ann")}|1 High St|no|yes`, `${at("bob")}|2 Hi`); expect([who(end.agreed), end.bad.map((b) => b.why)]).toEqual([[], [why]]);
  });
  it("a line that only leaves its empty cells off is whole, whatever comes after it", () => {
    const s = lines("people", "Email|Name|City|Unsubscribed", `${at("ann")}|Ann`, "|Nobody|Leeds", `${at("bob")}|Bob`, `${at("cat")}|Cat||yes`, `${at("dan")}|Dan`, "|Nobody else");
    expect([who(s.agreed).sort(), who(s.saidNo), s.bad.map((b) => b.why)]).toEqual([["ann", "bob", "dan"], ["cat"], ["There’s no address.", "There’s no address."]]);
    expect(who(lines("people", "Email|Name|Unsubscribed", `${at("ann")}|Ann`).agreed)).toEqual(["ann"]);
  });
  it("in a file of people who unsubscribed, a line nobody wrote tidily still says whose no it is", () => {
    const s = lines("said_no", "Name|Email|Reason", `Ann|${at("ann")}|Too many`, `Smith|Bob|${at("bob")}|Too many|thanks`, `Two|${at("cat")}; ${at("dan")}|x`, `Eve|Eve ${at("eve")} (left)|x`, "Nobody|none|x", `Fay|Lee|${at("fay")}|told ${at("gus")}|x`);
    expect([who(s.saidNo), s.bad.map((b) => b.line)]).toEqual([["ann", "bob", "cat", "dan", "eve"], [6, 7]]);
    // whether an address is dead or its mailbox was only full, a line like that can't say
    expect(lines("never", "Email|Recipient state|Message", `${at("ann")}|HardBounce|550`, `${at("bob")}|SoftBounce|full|try later`)).toMatchObject({ never: [{ email: at("ann") }], badCount: 1 });
  });
  it("how many emails somebody was sent isn't a no", () => {
    const l = look(["Email|No. emails sent", `${at("ann")}|12`, `${at("bob")}|40`]);
    expect([l.guess, toAsk(l.columns).map((a) => a.what), sort(l).saidNo]).toEqual([null, ["column"], []]);
  });
  it("a few answers of which one says so, and another may: every one of them is asked about", () => {
    const l = look(["Email|Stage", ...["Lead", "Customer", "Unsubscribed", "Stopped", "Lead"].map((x, i) => `p${i}@acme.example|${x}`)]);
    expect(col(l, "Stage").verdicts).toEqual({ Lead: null, Customer: null, Unsubscribed: "no", Stopped: null });
  });
  it("says no for somebody whichever column says it, whatever the others say", () => {
    const l = look(["Email|Subscribed|Email Opt Out|Notes", `${at("ann")}|Yes|true|`, `${at("bob")}|Yes||he said: never email me`, `${at("cat")}|Yes|false|`]), s = sort(l);
    expect([who(s.saidNo), who(s.agreed)]).toEqual([["ann", "bob"], ["cat"]]);
  });
  it("keeps a no when they're in the file twice, whichever line comes first", () => {
    for (const lines of [["ann|Unsubscribed", "ann|Subscribed"], ["ann|Subscribed", "ann|Unsubscribed"]]) {
      const l = look(["Email|Status", ...lines.map((x) => x.replace("ann", ` ANN@Acme.example`))]), s = sort(l);
      expect([who(s.saidNo), who(s.agreed), s.twice, s.people]).toEqual([["ann"], [], 1, 1]);
    }
    for (const said of [["Hard bounce", "Subscribed"], ["Subscribed", "Hard bounce"]]) { const s = sort(look(["Email|Status", ...said.map((x) => `${at("ann")}|${x}`)])); expect([who(s.never), who(s.agreed)]).toEqual([["ann"], []]); }
  });
  it("never takes an answer nobody has explained for a yes", () => {
    const l = look(["Email|Email status", `${at("ann")}|Subscribed`, `${at("bob")}|Weekly digest`, `${at("cat")}|`]);
    expect(toAsk(l.columns).map((a) => [a.at, a.what])).toEqual([[1, "answers"]]);
    const s = sort(l);
    expect([who(s.agreed), who(s.neither), s.unread]).toEqual([["ann"], ["bob", "cat"], [{ header: "Email status", n: 1, example: "Weekly digest" }]]);
    expect(toAsk([l.columns[0], saysHere(l.columns[1], "Weekly digest", "yes")])).toEqual([]);
    expect(who(sort(l, "people", [l.columns[0], saysHere(l.columns[1], "Weekly digest", "yes")]).agreed)).toEqual(["ann", "bob"]);
  });
  it("asks nothing about the other columns when one of them says that everybody in it has unsubscribed", () => {
    // the second of three exports from one place: the same question again, and no answer to it could change anything
    const lines = ["Email|Marketing preference|Contact about|UNSUB_TIME", `${at("ann")}|Weekly|Offers|2026-01-11 08:00:00`, `${at("bob")}|Monthly|News|2026-02-11 08:00:00`], l = look(lines);
    expect(col(l, "Marketing preference").listed.length).toBe(2);
    for (const means of ["said_no", "people"] as const) { const s = sort(l, means); expect([toAsk(l.columns, { brand: "Northwind", others: [] }), who(s.saidNo), s.agreed, s.against, s.unread]).toEqual([[], ["ann", "bob"], [], [], []]); }
    // one of them hasn't: then it does matter
    const m = look([...lines, `${at("cat")}|Weekly|Offers|`]); expect(toAsk(m.columns).map((a) => m.columns[a.at].header)).toContain("Marketing preference");
    // and so it does when that column's left out
    expect(toAsk(change(l.columns, 3, "out")).map((a) => l.columns[a.at].header)).toContain("Marketing preference");
  });
  it("finds a no among hundreds of different answers, and past the ones it lists", () => {
    const l = look(["Email|Notes", ...Array.from({ length: 1500 }, (_, i) => `p${i}@acme.example|note ${i}`), `${at("ann")}|note: UNSUBSCRIBED by phone`]);
    expect(who(sort(l).saidNo)).toEqual(["ann"]);
    const m = look(["Email|Email status", ...Array.from({ length: 1500 }, (_, i) => `p${i}@acme.example|stage ${i}`), `${at("ann")}|unsubscribed`, `${at("bob")}|subscribed`]), s = sort(m);
    expect([who(s.saidNo), who(s.agreed), col(m, "Email status").rest]).toEqual([["ann"], ["bob"], null]);       // and the other 1,460 have to be explained
    expect(toAsk(m.columns)).toHaveLength(1);
  });
  it("looks past nothing that says no in as many words", () => {
    // every phrase, however it's joined up: what the quick look lets go, the slow one would have too
    const plain = (x: string) => x.toLowerCase().replace(/[’']/g, " ").replace(/[^a-z0-9 ]/g, ""), alone = ALONE.map(plain);
    const phrases = ["unsubscribed", "un subscribed", "unsub", "opt out", "opted out", "opting out", "do not email", "do not contact", "dont mail", "don t market", "don t e mail", "no emails", "no more emails", "no marketing", "no newsletter", "no longer subscribed", "no longer opted in", "never email", "never contact", "hard bounce", "hardbounced", "spam complaint", "reported as spam", "reported spam", "marked as spam", "never to be emailed", "email bounced", "email address bouncing", "email invalid", "e mail invalid", "address doesn t work", "deceased", "passed away", "desabonne", "desinscrit", "abgemeldet", "abbestellt", "desuscrito", "dado de baja", "dada de baja", "disiscritto", "uitgeschreven", "afgemeld", ...NOTED.map(plain), ...alone];
    for (const p of phrases) for (const j of [" ", "-", "_", ".", " - ", "/", "’", "  "]) for (const f of [(s: string) => s, (s: string) => s.toUpperCase(), (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase())]) {
      const cell = alone.includes(p) ? f(p).split(" ").join(j) : `x ${f(p).split(" ").join(j)}, y`;
      if (["no", "never"].includes(verdictOf(cell, "words")!)) expect(WORTH_A_LOOK.test(cell), cell).toBe(true);
      if (j === " ") expect(["no", "never"], cell).toContain(verdictOf(cell, "words"));
    }
  });
});

describe("what isn't a no, and isn't a yes", () => {
  it.each([["unsubscribedChannelIds", "[]"], ["unsubscribedChannelIds", "null"], ["Unsubscribed", "No"], ["Désabonné", "Non"], ["Abgemeldet", "Nein"], ["Unsubscribed", "false"], ["Unsubscribed", "0"], ["Unsubscribed", "0.0"], ["Unsubscribed", "-"], ["Unsubscribed", "N/A"], ["UNSUB_TIME", "0000-00-00 00:00:00"], ["Do not email", "No"], ["Bounced", "FALSE"], ["Bounced", "Soft"], ["Bounce reason", "Soft bounce: mailbox full"], ["recipientState", "SoftBounceMailboxFull"], ["recipientState", "MailBlockSpamContent"], ["Email Suppressions", "[]"], ["Soft bounces", "3"],
    ["Notes", "Loves the Tuesday class"], ["Notes", "no nuts"], ["City", "Never"], ["SMS opt out", "yes"], ["Unsubscribed from texts", "yes"], ["Do not call", "TRUE"], ["Phone opt-out", "1"], ["Accepts SMS Marketing", "no"], ["Card", "Declined"], ["Payment status", "declined"], ["Email verified", "FALSE"], ["Has app", "no"]])("“%s” with “%s” in it says nothing about email", (header, value) => {
    const r = said(header, value, ["", ""]);
    expect([r.is, r.asked]).toEqual(["yes", false]);
  });
  it.each([["Accepts Email Marketing", "no"], ["Newsletter", "No"], ["Subscribed", "FALSE"], ["Email opt-in", "n"], ["Email status", "Not subscribed"], ["Unsubscribe status", "Subscribed"], ["Not subscribed", "Yes"], ["Blocked from mailing", "Yes"], ["GDPR", "Yes"], ["Consent", "Yes"], ["Photo opt-out", "Yes"], ["Opt-in/opt-out", "Yes"], ["Contact preferences", "None"], ["Marketing contact status", "Marketing contact"], ["Email status", "Soft bounced"], ["Subscription status", "Active"], ["Status", "Bounced"], ["Contact status", "Declined"], ["Status", "Inactive"], ["Receives emails", "No"], ["email_disabled", "true"], ["Active", "FALSE"], ["OK to email?", "N"], ["Happy to get news", "no"], ["Opt-in status", "Subscribed, pending"], ["Bounces", "2"], ["Unsubscribe link", "https://news.example/u/8f2a"],
    ["Emails", "Stop"], ["Emails", "Never"], ["Emails", "Paused"], ["Email list", "Removed"], ["Email frequency", "Never"], ["Bulk Email", "Do Not Allow"], ["Preferred contact method", "None"], ["Contact", "None"], ["Mail?", "N"], ["Mktg", "N"], ["Abonné", "non"], ["Subscriber type", "Inactive"], ["Flag", "DNC"], ["Suspended", "Yes"],
    ["Emails disabled", "2024-03-05"], ["Deleted at", "2024-03-05"], ["Blocked on", "2024-03-05"], ["Left the list", "2024-03-05"], ["Do not allow bulk emails", "Allow"], ["", "FALSE"]])("“%s” with “%s” in it has to be asked, and isn't a yes till then", (header, value) => {
    const r = said(header, value, [value.startsWith("http") ? "https://news.example/u/8f2b" : value === "2" ? "3" : "", value]);
    expect([r.asked, r.is === "yes" && r.c.means === "said"]).toEqual([true, false]);
  });
  it.each([["Email Marketing Consent", "NEVER_SUBSCRIBED"], ["Status", "Unconfirmed"], ["Email status", "Pending double opt-in"], ["Marketing contact status", "Non-marketing contact"], ["Subscriber status", "non-subscribed"]])("“%s” with “%s” in it: known, but never agreed", (header, value) => {
    const r = said(header, value, ["Subscribed", "Unsubscribed"]);
    expect(r.is).toBe("neither");
  });
  it.each([["Subscribed", "Yes"], ["Email opt-in", "TRUE"], ["Accepts Email Marketing", "yes"], ["Newsletter", "Y"], ["Email Marketing Consent", "SUBSCRIBED"], ["Status", "Subscribed"], ["Marketing consent", "Given explicit consent"], ["Email status", "Active"], ["Subscribed to newsletter", "✓"]])("“%s” with “%s” in it is a yes, and a blank beside it isn't", (header, value) => {
    const l = look([`email|${header}`, `${at("ann")}|${value}`, `${at("bob")}|`, `${at("cat")}|Unsubscribed`]), s = sort(l);
    expect([toAsk(l.columns), who(s.agreed), who(s.neither), who(s.saidNo)]).toEqual([[], ["ann"], ["bob"], ["cat"]]);
  });
  it.each(["Next subscription payment", "Subscription renewal date", "Confirmed booking date", "Last confirmed class", "Agreed payment date", "Signed up for class", "Sign-up expiry"])("“%s” isn't when they agreed", (header) => {
    const l = look([`Email|${header}`, `${at("ann")}|2024-03-05`, `${at("bob")}|`]), s = sort(l);
    expect([l.columns[1].means, toAsk(l.columns), who(s.undated), s.agreed.some((x) => x.at)]).toEqual(["out", [], [], false]);
  });
  it("a yes to one brand isn't a yes to another: whose it is has to be said, column by column", () => {
    const to = { brand: "Northwind Clay", others: ["Northwind", "Northwind Studio"] }, l = look(["Email|Studio newsletter|Clay newsletter|City", `${at("ann")}|Yes||Leeds`, `${at("bob")}||Yes|York`, `${at("cat")}|Yes|Yes|Leeds`]), asks = (c: Column[]) => toAsk(c, to).map((a) => [a.at, a.what]);
    expect([asks(l.columns), toAsk(l.columns)]).toEqual([[[1, "yes"], [2, "yes"]], []]);                     // (only for a file of people who agreed)
    const theirs = change(l.columns, 1, "out"); expect([asks(theirs), who(sort(l, "people", theirs).agreed), who(sort(l, "people", theirs).neither)]).toEqual([[], ["bob", "cat"], ["ann"]]);
    const both = l.columns.map((c) => (c.means === "said" ? { ...c, counts: true } : c)); expect([asks(both), who(sort(l, "people", both).agreed)]).toEqual([[], ["ann", "bob", "cat"]]);
    expect(asks([l.columns[0], { ...l.columns[1], counts: true }, l.columns[2], l.columns[3]])).toEqual([[2, "yes"]]);
    // one column, called after another brand: the longest name that fits is the one it's about
    const named = (header: string, cell = "Yes") => yesesTo(look([`Email|${header}`, `${at("ann")}|${cell}`, `${at("bob")}|`]).columns, to).map((y) => y.named);
    expect([named("Northwind Studio newsletter"), named("Northwind newsletter"), named("Northwind Clay newsletter"), named("Newsletter"), named("Northwind Studio opt-in date", "2024-03-05"), named("Opt-in date", "2024-03-05")]).toEqual([["Northwind Studio"], ["Northwind"], [], [], ["Northwind Studio"], []]);
    // a day for each brand; a sign-up and its confirmation are one story
    const days = (a: string, b: string) => yesesTo(look([`Email|${a}|${b}`, `${at("ann")}|2024-03-05|`, `${at("bob")}||2025-01-02`]).columns, to).map((y) => y.at);
    expect([days("Studio opt-in date", "Clay opt-in date"), days("OPTIN_TIME", "CONFIRM_TIME")]).toEqual([[1, 2], []]);
  });
  it("takes “no” to “do they agree?” as neither, till somebody says which it is", () => {
    const l = look(["Email|Newsletter", `${at("ann")}|Yes`, `${at("bob")}|No`]), c = col(l, "Newsletter");
    expect([c.verdicts, who(sort(l).neither)]).toEqual([{ Yes: "yes", No: null }, ["bob"]]);
    for (const v of ["no", "neither"] as const) { const s = sort(l, "people", [l.columns[0], saysHere(c, "No", v)]); expect([who(s.saidNo), who(s.neither)]).toEqual(v === "no" ? [["bob"], []] : [[], ["bob"]]); }
  });
});

describe("files from the usual places", () => {
  const ITERABLE = "email|userId|firstName|lastName|unsubscribedChannelIds|unsubscribedMessageTypeIds|subscribedMessageTypeIds|emailListIds|signupDate|signupSource|itblDS.brandAffinityLabel|phoneNumber|profileUpdatedAt";
  it("Iterable: everybody", () => {
    const l = look([ITERABLE, `${at("ann")}|u1|Ann|Lee|[]|[]|[9]|[1,2]|2016-08-02 18:53:45 +00:00|import|loyal|+447700900001|2026-01-01 00:00:00 +00:00`, `${at("bob")}|u2|Bob|Ray|[71002]|||[1]|2019-01-05 09:00:00 +00:00|||`, "7f3@placeholder.email|u3||||||||||"]);
    expect([l.from, l.guess, toAsk(l.columns)]).toEqual(["Iterable", null, []]);
    expect(l.columns.map((c) => c.means)).toEqual(["email", "out", "first", "last", "said", "said", "said", "out", "agreed_at", "out", "out", "out", "out"]);
    expect(l.columns.filter((c) => c.why === "theirs").map((c) => c.header)).toEqual(["userId", "emailListIds", "itblDS.brandAffinityLabel", "profileUpdatedAt"]);
    const s = sort(l);
    expect(s.saidNo).toEqual([{ email: at("bob"), first: "Bob", last: "Ray" }]);
    expect(s.agreed).toEqual([{ email: at("ann"), first: "Ann", last: "Lee", at: "2016-08-02T18:53:45Z" }]);
    expect(s.madeUp).toBe(1);
    // somebody who knows says that channel is texts, and that type 9 is the newsletter
    const columns = l.columns.map((c) => (c.header === "unsubscribedChannelIds" ? saysHere(c, "71002", "nothing") : c.header === "subscribedMessageTypeIds" ? saysHere(c, "9", "yes") : c)), t = sort(l, "people", columns);
    expect([who(t.agreed), who(t.neither), who(t.saidNo)]).toEqual([["ann"], ["bob"], []]);
  });
  it("Iterable: what happened to emails", () => {
    const bounces = look(["createdAt|email|campaignId|recipientState|bounceMessage", `2026-01-01 00:00:00 +00:00|${at("ann")}|4|HardBounce|550 no such user`, `2026-01-01 00:00:00 +00:00|${at("bob")}|4|SoftBounceMailboxFull|full`, `2026-01-01 00:00:00 +00:00|${at("cat")}|4|Complaint|`, `2026-01-02 00:00:00 +00:00|${at("bob")}|4|MailBlock|`]);
    expect(bounces.guess?.means).toBe("never");
    const s = sort(bounces, "never");
    expect([who(s.never), s.alive, s.people]).toEqual([["ann", "cat"], 1, 2]);
    const left = look(["createdAt|email|unsubSource|channelIds|messageTypeIds|emailListIds", `2026-01-01|${at("ann")}|EmailLink|[7]|[]|`, `2026-01-01|${at("bob")}|WebApp|[]|[]|[33]`, `2026-01-01|${at("cat")}|WebApp|[]||[33]`, `2026-02-01|${at("cat")}|EmailLink|[7]||`]);
    expect(left.guess?.means).toBe("said_no");
    const t = sort(left, "said_no");
    expect([who(t.saidNo), who(t.lists)]).toEqual([["ann", "cat"], ["bob"]]);                            // Bob only left a list
    const wrong = sort(left);
    expect([who(wrong.saidNo), who(wrong.agreed), who(wrong.neither)]).toEqual([["ann", "cat"], [], ["bob"]]);       // called people who agreed by mistake: nobody in it is
    const clicks = look(["createdAt|email|campaignId|linkUrl|isBot", `2026-11-01 10:00:00 +00:00|${at("ann")}|4|https://a.example|false`, `2026-12-01 10:00:00 +00:00|${at("ann")}|4|https://a.example|false`, `2026-12-02 10:00:00 +00:00|${at("bob")}|4|https://a.example|true`]);
    expect([clicks.guess?.means, clicks.columns[0].means]).toEqual(["seen", "seen_at"]);
    const c = sort(clicks, "seen");
    expect([c.seen, c.robots]).toEqual([[{ email: at("ann"), at: "2026-12-01T10:00:00Z" }], 1]);
    expect(look(["createdAt|email|campaignId|messageId", `2026-11-01|${at("ann")}|4|m1`]).guess).toMatchObject({ means: null, events: true });
  });
  it("Mailchimp: subscribed, unsubscribed, cleaned, non-subscribed", () => {
    const S = "Email Address|First Name|Last Name|MEMBER_RATING|OPTIN_TIME|OPTIN_IP|CONFIRM_TIME|CONFIRM_IP|LATITUDE|CC|LAST_CHANGED|LEID|EUID|NOTES|TAGS";
    const yes = look([S, `${at("ann")}|Ann|Lee|4||| 2021-03-04 10:11:12|1.2.3.4||GB|2024-01-01 00:00:00|1|aa||"VIP"`], { fileName: "subscribed_email_audience_export_8d1f.csv" });
    expect([yes.from, yes.guess, toAsk(yes.columns), sort(yes).agreed]).toEqual(["Mailchimp", null, [], [{ email: at("ann"), first: "Ann", last: "Lee", at: "2021-03-04T10:11:12Z" }]]);
    const no = look([S.replace("LATITUDE", "UNSUB_TIME|UNSUB_CAMPAIGN_TITLE|UNSUB_REASON"), `${at("ann")}|Ann|Lee|2|||||2022-01-01 00:00:00|May news|NORMAL|GB||1|aa||`], { fileName: "unsubscribed_email_audience_export_8d1f.csv" });
    expect([no.guess?.means, who(sort(no, "said_no").saidNo), who(sort(no, "people").saidNo)]).toEqual(["said_no", ["ann"], ["ann"]]);         // brought in as people who agreed by mistake: still a no
    const cleaned = look([S.replace("LATITUDE", "CLEAN_TIME|CLEAN_CAMPAIGN_TITLE"), `${at("ann")}||||||||2022-01-01 00:00:00|May news|||1|aa||`], { fileName: "cleaned_email_audience_export_8d1f.csv" });
    expect([cleaned.guess?.means, who(sort(cleaned, "people").never)]).toEqual(["never", ["ann"]]);
    expect(look([S, `${at("ann")}||||||||||||||`], { fileName: "nonsubscribed_email_audience_export_8d1f.csv" }).guess).toMatchObject({ means: null, neither: true });
  });
  it("Klaviyo, HubSpot and Shopify", () => {
    const k = look(["Email|Klaviyo ID|First Name|Email Marketing Consent|Email Marketing Consent Timestamp|SMS Marketing Consent|Email Suppressions|Last Click|Last Open", `${at("ann")}|01|Ann|SUBSCRIBED|2024-05-01 10:00:00|UNSUBSCRIBED|[]|2026-06-01 10:00:00|2026-07-01 10:00:00`, `${at("bob")}|02|Bob|NEVER_SUBSCRIBED||||||`, `${at("cat")}|03|Cat|SUBSCRIBED|2024-05-01 10:00:00||['UNSUBSCRIBE']||`, `${at("dan")}|04|Dan|SUBSCRIBED|2024-05-01 10:00:00||['INVALID_EMAIL']||`]), s = sort(k);
    expect([k.from, toAsk(k.columns)]).toEqual(["Klaviyo", []]);
    expect([s.agreed, who(s.neither), who(s.saidNo), who(s.never), s.seen]).toEqual([[{ email: at("ann"), first: "Ann", at: "2024-05-01T10:00:00Z" }], ["bob"], ["cat"], ["dan"], [{ email: at("ann"), at: "2026-06-01T10:00:00Z" }]]);
    const h = look(["Record ID|First Name|Last Name|Email|Unsubscribed from all email|Opted out of email: Newsletter|Email hard bounce reason|Marketing contact status", `1|Ann|Lee|${at("ann")}|||| Marketing contact`, `2|Bob|Ray|${at("bob")}|true|||Marketing contact`, `3|Cat|Fox|${at("cat")}||true||Marketing contact`, `4|Dan|Orr|${at("dan")}|||OTHER|Non-marketing contact`]), t = sort(h);
    expect([h.from, toAsk(h.columns).map((a) => a.words)]).toEqual(["HubSpot", ["Say what the answers in “Marketing contact status” mean."]]);           // it's what's paid for, not what they agreed to
    expect([who(t.saidNo), who(t.never), who(t.agreed)]).toEqual([["bob", "cat"], ["dan"], []]);
    const f = look(["First Name|Last Name|Email|Accepts Email Marketing|Default Address City|Phone|Accepts SMS Marketing|Total Spent|Tax Exempt", `Ann|Lee|${at("ann")}|yes|Leeds|'+447700900001|no|10.00|no`, `Bob|Ray|${at("bob")}|no|York||yes|12.50|no`]), u = sort(f);
    expect([f.from, toAsk(f.columns).length, col(f, "Accepts SMS Marketing").elsewhere, who(u.agreed), who(u.neither)]).toEqual(["Shopify", 1, true, ["ann"], ["bob"]]);
  });
  it("our own download, back in with every no", () => {
    const l = look(["Email|First name|Last name|Joined|Agreed to emails from Northwind Studio|Agreed to emails from Photo & Post Club|Stopped everything|Can’t be emailed because|Last emailed|Last opened|Last clicked|Added", `${at("ann")}|Ann|Lee|2024-01-05|yes|no||||||2026-01-01`, `${at("bob")}|Bob|Ray||no|yes|||||2026-02-03|2026-01-01`, `${at("cat")}|Cat|||yes|yes|yes|||||2026-01-01`, `${at("dan")}|Dan|||||| Reported spam||||2026-01-01`, `${at("eve")}|Eve||||||| | ||2026-01-01`], { fields: [{ key: "joined", label: "Joined", type: "date" }] });
    expect([l.from, l.guess, toAsk(l.columns)]).toEqual(["Kanbo", null, []]);
    const as = (brand: string, one = false) => { const s = sort(l, "people", forBrand(l.columns, brand, one)); return [who(s.agreed), who(s.saidNo), who(s.never), who(s.neither)]; };
    expect(as("Northwind Studio")).toEqual([["ann"], ["bob", "cat"], ["dan"], ["eve"]]);
    expect(as("Photo & Post Club")).toEqual([["bob"], ["ann", "cat"], ["dan"], ["eve"]]);
    expect(as("Northwind Studio", true)).toEqual([[], ["ann", "bob", "cat"], ["dan"], ["eve"]]);         // one company: a no to one is a no to all
    expect(as("Northwind (new name)")).toEqual([["eve"], ["ann", "bob", "cat"], ["dan"], []]);           // not in the file: its noes count, and nobody's yes is this brand's
    // an address that bounced here isn't "never" for that: it would be for good, and go along to their next one
    const b = look(["Email|Agreed to emails from Northwind Studio|Stopped everything|Can’t be emailed because", `${at("ann")}|yes||Address doesn’t work`, `${at("bob")}|no||Address doesn’t work`, `${at("cat")}|yes||Never to be emailed`, `${at("dan")}|yes||`]), s = sort(b, "people", forBrand(b.columns, "Northwind Studio", false));
    expect([toAsk(b.columns), who(s.neither), who(s.saidNo), who(s.never), who(s.agreed)]).toEqual([[], ["ann"], ["bob"], ["cat"], ["dan"]]);
    const told = change(change(l.columns, 3, "out"), 6, "out"), next = forBrand(l.columns, "Photo & Post Club", false, told);           // what they've said about the rest of it stays, whichever brand they choose
    expect([next[3].means, next[6].means, who(sort(l, "people", next).agreed)]).toEqual(["out", "out", ["bob", "cat"]]);
    expect(sort(l, "people", forBrand(l.columns, "Northwind Studio", false)).agreed[0]).toEqual({ email: at("ann"), first: "Ann", last: "Lee", attrs: { joined: "2024-01-05" } });
  });
  it.each<[string, string[], string[], string[]]>([
    ["both its last columns", ["Agreed to emails from Northwind Studio", "Agreed to emails from Northwind Clay", `${at("ann")}|no|yes`, `${at("bob")}|yes|no`], ["ann"], ["bob"]],
    ["the other brand", ["Agreed to emails from Northwind Studio", "Stopped everything", `${at("ann")}|yes|yes`, `${at("bob")}|no|`], [], ["ann", "bob"]],
    ["everything but the reasons", ["Stopped everything", "Can’t be emailed because", `${at("ann")}|yes|`, `${at("bob")}||Reported spam`], [], ["ann", "bob"]],
  ])("our own download, with %s deleted", (_, [one, two, ...rows], agreed, noes) => {
    const l = look([`Email|${one}|${two}`, ...rows, `${at("cat")}||`]), own = forBrand(l.columns, "Northwind Clay", false), s = sort(l, "people", own);
    expect([l.from, toAsk(own, { brand: "Northwind Clay", others: ["Northwind Studio"] }), who(s.agreed).filter((x) => x !== "cat"), who([...s.saidNo, ...s.never])]).toEqual(["Kanbo", [], agreed, noes]);
  });
  it("one column that reads like ours is somebody else's: what its answers mean, and whose they are, is asked", () => {
    const l = look(["Email|Agreed to emails from Northwind Studio", `${at("ann")}|yes`, `${at("bob")}|no`]);
    expect([l.from, toAsk(l.columns, { brand: "Northwind Clay", others: ["Northwind Studio"] }).map((a) => a.what)]).toEqual([null, ["yes", "answers"]]);
  });
  it("a spreadsheet with nothing but addresses, or with no names on its columns", () => {
    const l = look(["|", `${at("ann")}|Leeds`, `${at("bob")}|York`]);
    expect([l.columns[0].means, l.columns[0].why, l.columns[0].header, l.guess]).toEqual(["email", "values", "Column 1", null]);
    expect(look(["Name|City", "Ann|Leeds"]).columns.some((c) => c.means === "email")).toBe(false);
    expect(toAsk(look(["Name|City", "Ann|Leeds"]).columns)[0]).toMatchObject({ what: "email" });
  });
  it("takes the column with the addresses in it, not the one with the name", () => {
    const l = look(["Email|Contact email|Email 2", `yes|${at("ann")}|`, `no|${at("bob")}|old@acme.example`]);
    expect([l.columns.map((c) => c.means), toAsk(l.columns).map((a) => a.at)]).toEqual([["said", "email", "out"], [0]]);      // “Email: yes” is an answer, to a question we can't see
  });
});

describe("what a file could be", () => {
  const plain = ["Email", at("ann")];
  it.each([["Unsubscribed.csv", "said_no"], ["opt-outs May.xlsx", "said_no"], ["do_not_email.csv", "said_no"], ["DNC list.csv", "said_no"], ["Suppression list.csv", "never"], ["hard bounces.csv", "never"], ["cleaned.csv", "never"], ["spam complaints.csv", "never"]])("“%s” says so itself", (fileName, means) => expect(look(plain, { fileName }).guess?.means).toBe(means));
  it.each(["everyone.csv", "members.csv", "Everyone except unsubscribed.csv", "subscribed_and_unsubscribed.csv", "Soft bounces.csv", "not unsubscribed.csv", "newsletter.csv"])("“%s” doesn't", (fileName) => expect(look(plain, { fileName }).guess).toBeNull());
  it("says when every line in it says no", () => {
    expect(look(["Email|Status", `${at("ann")}|Unsubscribed`, `${at("bob")}|Unsubscribed`]).guess).toMatchObject({ means: "said_no", why: "“Status” says that everybody in it has unsubscribed." });
    expect(look(["Email|Status", `${at("ann")}|Unsubscribed`, `${at("bob")}|Subscribed`]).guess).toBeNull();
  });
  it("asks about the ones that say they agreed in a file of people who said no", () => {
    const l = look(["Email|Subscribed", `${at("ann")}|Yes`, `${at("bob")}|`, `${at("cat")}|Unsubscribed`]), s = sort(l, "said_no");
    expect([who(s.against), who(s.saidNo)]).toEqual([["ann"], ["bob", "cat"]]);
    const answers: Answers = { file: "x.csv", brandId: 1, basis: null, told: "", dated: null };
    expect(who(partsOf(s, answers)[0].rows)).toEqual(["bob", "cat", "ann"]);                                 // nobody has said: a no
    expect(who(partsOf(s, { ...answers, against: "out" })[0].rows)).toEqual(["bob", "cat"]);
  });
});

describe("addresses", () => {
  it("keeps what the database keeps, and says why not", () => {
    expect(addressOf(" Ann Lee <ANN@Acme.example> ")).toEqual({ email: at("ann") });
    expect(addressOf("mailto:ann@acme.example")).toEqual({ email: at("ann") });
    expect(addressOf("'ann@acme.example")).toEqual({ email: at("ann") });
    for (const [cell, why] of [["", "There’s no address."], ["Ann Lee", "It isn’t an address."], ["ann@acme", "It isn’t a whole address."], ["ann@@acme.example", "There’s more than one address."], ["ann@acme.example, bob@acme.example", "There’s more than one address."], ["zoë@acme.example", "It has letters email can’t be sent to."], ["a..b@acme.example", "It isn’t a whole address."]]) expect(addressOf(cell), cell).toEqual({ why });
  });
  it("counts what it leaves out, with the line it's on", () => {
    const l = look(["Email|First name", `${at("ann")}|Ann`, "|Bob", "cat at acme|Cat", " | ", "x1@privaterelay.appleid.com|", "abuse@acme.example|"]), s = sort(l);
    expect([s.rows, s.badCount, s.bad, s.hidden, who(s.roles), who(s.agreed)]).toEqual([5, 2, [{ line: 3, value: "", why: "There’s no address." }, { line: 4, value: "cat at acme", why: "It isn’t an address." }], 1, ["abuse"], ["ann", "x1"]]);
  });
  it("keeps a no from an address that reaches a job", () => expect(who(sort(look(["Email|Unsubscribed", "postmaster@acme.example|yes"])).saidNo)).toEqual(["postmaster"]));
});

describe("days", () => {
  it.each([["2016-08-02 18:53:45 +00:00", "2016-08-02T18:53:45Z"], ["2016-08-02 18:53:45 +0100", "2016-08-02T17:53:45Z"], ["2016-08-02T18:53:45.123Z", "2016-08-02T18:53:45Z"], ["2016-08-02", "2016-08-02"], ["2016/8/2", "2016-08-02"], ["13/08/2016", "2016-08-13"], ["08/13/2016", "2016-08-13"], ["2 Aug 2016", "2016-08-02"], ["2nd August 2016 at 6:53pm", "2016-08-02T18:53:00Z"], ["Aug 2nd, 2016", "2016-08-02"], ["Tue, 2 Aug 2016", "2016-08-02"], ["2-Aug-2016", "2016-08-02"], ["42584.79", "2016-08-02T18:57:36Z"], ["42584", "2016-08-02"], ["1470164025", "2016-08-02T18:53:45Z"], ["1470164025000", "2016-08-02T18:53:45Z"], ["13.08.16", "2016-08-13"], ["2016-08-02 25:99", "2016-08-02"], ["12:00 AM", null], ["2016-02-30", null], ["31/04/2016", null], ["2016", null], ["Aug 2016", null], ["soon", null], ["2 Aug 2016 or so", null], ["123456", null]])("reads “%s”", (text, day) => expect(readDay(text, null)).toBe(day));
  it("asks which way round a day is when nothing says, and reads it that way", () => {
    expect([readDay("03/04/2026", "day"), readDay("03/04/2026", "month"), readDay("03/04/2026", null)]).toEqual(["2026-04-03", "2026-03-04", null]);
    const both = look(["Email|Opt-in date", `${at("ann")}|03/04/2026`, `${at("bob")}|05/06/2026`]), clear = look(["Email|Opt-in date", `${at("ann")}|03/04/2026`, `${at("bob")}|25/06/2026`]);
    expect([toAsk(both.columns).map((a) => a.what), toAsk(clear.columns)]).toEqual([["order"], []]);
    expect(sort(clear).agreed[0].at).toBe("2026-04-03");
    expect(sort(both, "people", both.columns.map((c) => ({ ...c, order: "month" as const }))).agreed[0].at).toBe("2026-03-04");
  });
  it("doesn't believe a day that hasn't come, or the first a computer knows", () => {
    const l = look(["Email|Opt-in date", `${at("ann")}|2027-05-01`, `${at("bob")}|1970-01-01 00:00:00`, `${at("cat")}|2020-05-01`]), s = sort(l);
    expect([s.agreed, who(s.undated), s.unread]).toEqual([[{ email: at("cat"), at: "2020-05-01" }], ["ann", "bob"], [{ header: "Opt-in date", n: 1, example: "2027-05-01" }]]);
    const parts = (undated?: "yes" | "neither") => partsOf(s, { file: "x.csv", brandId: 1, basis: "consent", told: "", dated: null, undated }).map((p) => who(p.rows));
    expect([parts(), parts("neither"), parts("yes")]).toEqual([[["cat"], ["ann", "bob"]], [["cat"], ["ann", "bob"]], [["cat", "ann", "bob"]]]);        // no day beside people who have one: they aren't in till somebody says so
  });
  it("takes the best day there is: the one they confirmed on, else the one they signed up on", () => {
    const l = look(["Email|Sign-up date|Consent date|CONFIRM_TIME", `${at("ann")}|2020-01-01|2020-01-02|2020-01-03 10:00:00`, `${at("bob")}|2020-01-01|2020-01-02|`, `${at("cat")}|2020-01-01||`]);
    expect(sort(l).agreed.map((r) => r.at)).toEqual(["2020-01-03T10:00:00Z", "2020-01-02", "2020-01-01"]);
    expect(sort(look(["Email|Last click|Last clicked SMS link|Clicked last", `${at("ann")}|2026-01-01|2026-05-01|2026-03-01`]), "seen").seen).toEqual([{ email: at("ann"), at: "2026-03-01" }]);
  });
  it("shows hundreds of days as one answer", () => {
    const l = look(["Email|Unsubscribed", `${at("ann")}|yes`, ...Array.from({ length: 900 }, (_, i) => `p${i}@acme.example|2024-0${1 + (i % 9)}-${String(1 + (i % 28)).padStart(2, "0")} 10:${String(i % 60).padStart(2, "0")}:00`)]), c = col(l, "Unsubscribed");
    expect(c.listed.map((v) => [v.value, v.n])).toEqual([[DAY, 900], ["yes", 1]]);
    expect(sort(l).saidNo).toHaveLength(901);
  });
});

describe("what's kept about them", () => {
  const fields: ContactField[] = [{ key: "visits", label: "Visits", type: "number" }, { key: "joined", label: "Joined", type: "date" }, { key: "vip", label: "VIP", type: "checkbox" }];
  it("goes in the columns that are here already, and a new one only when somebody says so", () => {
    const l = look(["Email|Visits|joined|VIP|Home studio", `${at("ann")}|1,204|05/13/2024|Yes|Leeds`, `${at("bob")}|lots|2024-01-02|n/a|'=York`], { fields });
    expect(l.columns.map((c) => c.means)).toEqual(["email", "field", "field", "field", "out"]);
    const s = sort(l, "people", change(l.columns, 4, "field"));
    expect(s.agreed.map((r) => r.attrs)).toEqual([{ visits: 1204, joined: "2024-05-13", vip: true, new_4: "Leeds" }, { joined: "2024-01-02", new_4: "=York" }]);
    expect(s.unread).toEqual([{ header: "Visits", n: 1, example: "lots" }]);
    nameFields(s, change(l.columns, 4, "field"), new Map([[4, "home_studio"]]));
    expect(s.agreed[1].attrs).toEqual({ joined: "2024-01-02", home_studio: "=York" });
  });
  it("knows a number from a phone, a postcode and a code", () => {
    const l = look(["Email|Spend|Phone|Membership no|Rating|Joined on|Has app", `${at("ann")}|£1,200.50|07700900001|0012|4.5|2 Jan 2024|TRUE`, `${at("bob")}|£3|07700900002|0013|3|3 Jan 2024|FALSE`]);
    expect(l.columns.map((c) => c.kind)).toEqual(["text", "number", "text", "text", "number", "date", "checkbox"]);
    expect(change(l.columns, 1, "field")[1].field).toEqual({ key: "", label: "Spend", type: "number" });
  });
  it("fills names in from one column when there's only one", () => {
    expect(sort(look(["Name|Email", `Dr Ann Lee|${at("ann")}`, `${at("bob")}|${at("bob")}`])).agreed).toEqual([{ email: at("ann"), first: "Ann", last: "Lee" }, { email: at("bob") }]);
  });
  it("moves what's one of a kind when somebody says it's another column", () => {
    const l = look(["Email|Other", `${at("ann")}|ann@old.example`]), c = change(l.columns, 1, "email");
    expect(c.map((x) => x.means)).toEqual(["out", "email"]);
    expect(change(l.columns, 1, "was").map((x) => x.means)).toEqual(["email", "was"]);
    expect(sort(l, "people", change(l.columns, 1, "was")).agreed).toEqual([{ email: at("ann"), was: "ann@old.example" }]);
  });
  it("joins what two lines say about one person, the later one's answers first", () => {
    const l = look(["Email|First name|City|Opt-in date", `${at("ann")}|Ann|Leeds|2020-01-01`, `${at("ann")}||York|`, `${at("bob")}|Bob||`]);
    expect(sort(l, "people", change(l.columns, 2, "field")).agreed[0]).toEqual({ email: at("ann"), first: "Ann", attrs: { new_2: "York" }, at: "2020-01-01" });
  });
});

describe("what goes to the database, and in which order", () => {
  const l = look(["Email|Status|Last click", `${at("ann")}|Subscribed|2026-01-01`, `${at("bob")}|Unsubscribed|`, `${at("cat")}|Hard bounce|`, `${at("dan")}|Never subscribed|`, "abuse@acme.example|Subscribed|"]), s = sort(l);
  const answers: Answers = { file: "everyone.csv", brandId: 7, basis: "consent", told: " Ticked a box ", dated: "2024-01-01", audienceId: 3 };
  it("puts the noes in first, each part its own, with only the ones who agreed as people who agreed", () => {
    const p = partsOf(s, answers);
    expect(p.map((x) => [x.source.means, x.source.brandId, x.source.basis, x.source.rowsTotal, who(x.rows)])).toEqual([["never", null, null, 1, ["cat"]], ["said_no", 7, null, 1, ["bob"]], ["people", 7, "consent", 1, ["ann"]], ["people", 7, null, 1, ["dan"]], ["seen", null, null, 1, ["ann"]]]);
    expect(p.map((x) => x.source.name)).toEqual(["everyone.csv: never to be emailed", "everyone.csv: people who unsubscribed", "everyone.csv: people who agreed", "everyone.csv: people who haven’t agreed", "everyone.csv: when they last clicked"]);
    expect([p[2].source.told, p[2].source.dated, p[2].source.audienceId, p[1].source.audienceId, p[3].source.told]).toEqual(["Ticked a box", "2024-01-01", 3, undefined, ""]);
    expect(p.every((x) => x.source.kind === "file" && x.source.rowsTotal === x.rows.length)).toBe(true);
  });
  it("subscribes nobody when they aren't sure how people agreed, and leaves nobody out without a word", () => {
    const p = partsOf(s, { ...answers, basis: null });
    expect(p.filter((x) => x.source.basis !== null)).toEqual([]);
    expect(p.filter((x) => x.source.means === "people").map((x) => who(x.rows))).toEqual([["ann", "abuse", "dan"]]);
  });
  it("sends nothing that the database refuses a whole piece for: a zero character, or half an emoji", () => {
    const long = `${"a".repeat(99)}👩`, tags: ContactField = { key: "tags", label: "Tags", type: "text" }, x = look(["Email|First name|Last name|Tags", `${at("ann")}|A\u0000nn|${long}|${"b".repeat(999)}👩 and more`, `${at("bob")}|Bob 👩|\ud83d|\udc69c`], { fields: [tags] });
    const s2 = sort(x, "people", change(x.columns, 3, "field", { field: tags })), parts = partsOf(s2, { ...answers, told: `${"t".repeat(1999)}👩`, file: `${"f".repeat(199)}👩.csv` });
    expect(s2.agreed.map((r) => [r.first, r.last, r.attrs?.tags])).toEqual([["Ann", "a".repeat(99), "b".repeat(999)], ["Bob 👩", undefined, "c"]]);
    expect(JSON.stringify(parts)).not.toMatch(/\\u0000|\\ud[89a-f]/i);                      // (that's how half of one is written)
    expect(JSON.stringify(parts)).toContain("Bob 👩");
  });
  it("leaves out an address that reaches a job, unless somebody wants it", () => {
    expect(who(partsOf(s, { ...answers, roles: "in" })[2].rows)).toEqual(["ann", "abuse"]);
    expect(partsOf(s, answers).flatMap((x) => who(x.rows))).not.toContain("abuse");
  });
  it("calls a file that's all one thing by its own name", () => expect(partsOf(sort(look(["Email", at("ann")]), "said_no"), { ...answers, basis: null, told: "" }).map((p) => [p.source.name, p.source.means])).toEqual([["everyone.csv", "said_no"]]));
  it("puts somebody whose address is dead and who said no in both, with their details once", () => {
    const b = sort(look(["Email|First name|Unsubscribed|Bounced", `${at("ann")}|Ann|yes|yes`]));
    expect([b.never, b.saidNo, b.agreed]).toEqual([[{ email: at("ann"), first: "Ann" }], [{ email: at("ann") }], []]);
  });
});

describe("the line that names the columns", () => {
  it.each([
    ["the first, as nearly always", ["Email|Name", "ann@acme.example|Ann"], 0],
    ["after a title and a blank", ["Members, 29 December", "", "Email|Name|Joined", "ann@acme.example|Ann|2020"], 2],
    ["when a name of a column is a year, or an address", ["2023|Email|Unsubscribed from hello@northwind.example", "1|ann@acme.example|yes"], 0],
    ["in words we don't know, when the first person has no address", ["Courriel|Prénom|Ville", "|Bob|", "ann@acme.example|Ann|Lyon"], 0],
    ["none: addresses from the first line on", ["ann@acme.example", "bob@acme.example"], -1],
    ["none: and what somebody is isn't what a column is", ["ann@acme.example|Member", "bob@acme.example|Client"], -1],
    ["there's no address anywhere", ["Prénom|Ville", "Ann|Lyon"], 0],
    ["nothing at all", [], -1],
  ])("%s", (_, lines, is) => expect(headerAt(lines.map(cellsOf))).toBe(is));
});

describe("the next piece of the same export", () => {
  const first = ["Email|Email status|Joined|Tags", `${at("ann")}|Subscribed|03/04/2021|x`, `${at("bob")}|Weekly digest|05/06/2021|y`], next = ["Email|Email status|Joined|Tags", `${at("cat")}|Weekly digest|07/08/2021|z`, `${at("dan")}|Monthly digest|07/08/2021|z`];
  it("knows what was said about the last one, and asks about what's new", () => {
    const a = look(first), b = look(next);
    let said = [a.columns[0], saysHere(a.columns[1], "Weekly digest", "neither"), change(a.columns, 2, "field")[2], a.columns[3]];
    said = said.map((c) => (c.at === 2 ? { ...c, order: "day" as const } : c));
    said = change(said, 3, "field", { field: { key: "tags", label: "Tags", type: "text" } });
    expect([sameColumns(a.columns, b.columns), toAsk(said)]).toEqual([true, []]);
    const back = asBefore(b.columns, said);
    expect(toAsk(back).map((x) => [x.at, x.what])).toEqual([[1, "answers"]]);
    expect(back[1].verdicts).toEqual({ "Weekly digest": "neither", "Monthly digest": null });
    const s = sort({ ...b, columns: back.map((c) => (c.at === 1 ? saysHere(c, "Monthly digest", "yes") : c)) });
    expect([who(s.neither), who(s.agreed), s.agreed[0].attrs]).toEqual([["cat"], ["dan"], { new_2: "2021-08-07", tags: "z" }]);
  });
  it("looks afresh at a column nobody had a reason to look at last time", () => {
    const H = "Email|Unsubscribed|Comment|Subscription ended|Tags|Consent", a = look([H, `${at("ann")}||||vip|`, `${at("bob")}|||||`]), b = look([H, `${at("cat")}|2026-01-02||||`, `${at("dan")}||please do not email|||`, `${at("eve")}|||2026-02-01||`, `${at("fay")}||||unsubscribed|`, `${at("gus")}|||||No`, ...["vip", "trial", "new"].map((x) => `${at(`p${x}`)}||||${x}|`)]);
    expect(a.columns.map((c) => c.means)).toEqual(["email", "said", "out", "out", "out", "out"]);
    const back = asBefore(b.columns, a.columns), s = sort({ ...b, columns: back });
    expect([who(s.saidNo), toAsk(back).map((x) => [x.at, x.what])]).toEqual([["cat", "dan", "fay"], [[3, "answers"], [5, "answers"]]]);
    // left out on purpose it stays out, till it says no in as many words and didn't then
    const out = asBefore(b.columns, [2, 3, 4].reduce((x, n) => change(x, n, "out"), a.columns));
    expect(out.map((c) => c.means)).toEqual(["email", "said", "said", "out", "said", "said"]);
    const known = look([H, `${at("ann")}||unsubscribed||vip|`]);
    expect(asBefore(b.columns, change(known.columns, 2, "out"))[2].means).toBe("out");
  });
  it("isn't one when a column is called something else", () => {
    expect(sameColumns(look(first).columns, look(["Email|Status|Joined|Tags"]).columns)).toBe(false);
    expect(sameColumns(look(first).columns, look(["Email|Email status|Joined"]).columns)).toBe(false);
  });
});

describe("the small things", () => {
  it("reads names however they're written", () => expect(["unsubscribedChannelIds", "OPTIN_TIME", " Don’t e-mail ", "'=First name", "E-mail (work)", "Prénom"].map(plainName)).toEqual(["unsubscribed channel ids", "optin time", "don t e mail", "first name", "e mail work", "prenom"]));
  it("reads IDs in the three ways they come", () => expect(["[1,2]", "1,2", "1|2", "", "[]", "null", "abc", "1.2E+11"].map(idsIn)).toEqual([["1", "2"], ["1", "2"], ["1", "2"], [], [], [], null, null]));
  it("reads a yes and a no", () => expect(["Yes", "y", "1", "1.0", "✓", "x", "No", "0", "0.0", "off", "maybe", ""].map(readYes)).toEqual([true, true, true, true, true, true, false, false, false, false, null, null]));
  it("isn't fooled by a column called constructor", () => {
    const l = look(["Email|Email status", `${at("ann")}|constructor`, `${at("bob")}|__proto__`]);
    expect([toAsk(l.columns).length, who(sort(l).agreed)]).toEqual([1, []]);
  });
});
