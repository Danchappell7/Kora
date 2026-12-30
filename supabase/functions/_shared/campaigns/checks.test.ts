// What stops a campaign and what's worth a look. A mistake here goes to 50,000 people; a check that nags is one nobody reads.
import { describe, expect, it } from "vitest";
import { type CampaignIn, checkCampaign, checkContent } from "./checks";
import { freezeEmail, untracked } from "./email";
import { type Block, type Brand, DEFAULT_THEME, type Problem, type SendingDomain } from "./types";

const NOW = new Date("2026-12-29T10:00:00Z"), PIC = "https://pics.northwind.co.uk/p.jpg";
const BRAND: Brand = { id: 1, name: "Northwind", domainId: 1, fromName: "Northwind Studio", fromEmail: "hello@news.northwind.co.uk", replyTo: null, addUtm: true, openTracking: true, noneSaidNoAt: null, noesIn: true, archivedAt: null, createdAt: "2026-12-01T00:00:00Z", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "", registeredOffice: "", postalAddress: "1 Example Street, Exampletown", privacyUrl: null };
const DOMAIN: SendingDomain = { id: 1, domain: "news.northwind.co.uk", state: "ready", checkedAt: null, createdAt: "2026-12-01T00:00:00Z", records: [{ type: "TXT", name: "_dmarc.news.northwind.co.uk", value: "v=DMARC1; p=none;", what: "policy", state: "found", optional: true }] };
const FIELDS = [{ key: "city", label: "City", type: "text" as const }];
const TEXT: Block = { id: "t", type: "text", html: '<p>Three new classes start on Monday, and there’s room in all of them for now. <a href="https://northwind.co.uk/timetable">See the timetable</a>.</p>' }, BUTTON: Block = { id: "b", type: "button", label: "Book your place", url: "https://northwind.co.uk/book" };
const GOOD: CampaignIn = { campaign: { name: "January", subject: "{{first_name|Hello}}, the new timetable is here", preview: "Three new classes", design: { v: 1, blocks: [{ id: "h", type: "heading", text: "The new timetable", size: "l" }, TEXT, BUTTON] }, html: null, audience: { include: [{ everyone: true }], exclude: [] }, most: null }, brand: BRAND, domain: DOMAIN, fields: FIELDS, count: { get: 2340, out: {}, leftThisMonth: 60000, leftToday: 20000 }, now: NOW };

const check = (x: { campaign?: Partial<CampaignIn["campaign"]>; brand?: Partial<Brand> | null; domain?: Partial<SendingDomain> | null; count?: Partial<NonNullable<CampaignIn["count"]>> | null } = {}): Problem[] => checkCampaign({ ...GOOD, campaign: { ...GOOD.campaign, ...x.campaign }, brand: x.brand === null ? null : { ...BRAND, ...x.brand }, domain: x.domain === null ? null : { ...DOMAIN, ...x.domain }, count: x.count === null ? null : { ...GOOD.count!, ...x.count } });
const blocks = (...b: Block[]): Problem[] => check({ campaign: { design: { v: 1, blocks: b } } });
const said = (all: Problem[]) => all.map((p) => `${p.level} ${p.part}: ${p.message}`);
const FULL = "<p>Three new classes start on Monday, and there’s room in all of them for now, so come and try one.</p>";
const pasted = (html: string): Problem[] => check({ campaign: { design: null, html } });

it("says nothing about one that's ready, made of blocks or pasted in", () => { expect(check()).toEqual([]); expect(pasted(`${FULL}<a href="https://northwind.co.uk/x">See it</a><img src="${PIC}" alt="">`)).toEqual([]); });
it("one that can't be looked through is stopped: no answer isn't a yes", () => {
  const broken = { v: 1 as const, get blocks(): Block[] { throw new RangeError("Invalid string length"); } };
  expect(said(check({ campaign: { design: broken } }))).toEqual(["stop design: Kanbo can’t look through this email, so it can’t go out as it is. Take some of it out, or make it again more simply."]);
  expect(said(pasted(`${FULL}${"<ol><li>".repeat(100_000)}x`))).toEqual([expect.stringMatching(/^stop design: It’s [\d,]+ KB, which is more than can be sent\./)]);
});
it("says nothing about how many while that isn't known", () => { expect(check({ count: null })).toEqual([]); });

describe("who it's from", () => {
  it.each([
    [{ brand: null }, "stop from: Choose who it’s from."],
    [{ brand: { archivedAt: "2026-12-02T00:00:00Z" } }, "stop from: “Northwind” is archived. Choose another brand, or bring it back in Settings."],
    [{ brand: { fromEmail: null } }, "stop from: “Northwind” has no address to send from yet. An owner or admin adds one in Settings."], [{ domain: null }, "stop from: “Northwind” has no domain to send from yet. An owner or admin adds one in Settings."],
    [{ domain: { state: "waiting" } }, "stop from: news.northwind.co.uk isn’t ready to send from yet: not all of its DNS records are there. Settings shows which are missing."], [{ domain: { state: "broken" } }, "stop from: news.northwind.co.uk has stopped working: one of its DNS records has gone or changed. Settings shows which."],
    [{ brand: { fromEmail: "hello@northwind.co.uk" } }, "stop from: hello@northwind.co.uk isn’t on news.northwind.co.uk, so mail services would turn it away. Change one of them in Settings."],
    [{ brand: { noesIn: false } }, "stop from: The people who’ve unsubscribed from “Northwind” aren’t in Kanbo yet, so they’d get this too. Import the list of them under Contacts. If nobody has ever unsubscribed, an owner or admin can say so in Settings."],
    [{ brand: { company: " ", postalAddress: "" } }, "stop from: Every email has to say who sends it and where they are. An owner or admin adds “Northwind”’s company name and postal address in Settings."], [{ brand: { postalAddress: "" } }, "stop from: Every email has to say who sends it and where they are. An owner or admin adds “Northwind”’s postal address in Settings."],
    [{ brand: { fromName: "{{city}} team" } }, "stop from: The name people see, “{{city}} team”, has a field in it, and nothing fills that in. Change it in Settings."], [{ brand: { fromName: "Northwind 🎉" } }, "warn from: The name people see has an emoji in it, and some mail services take that for spam. Take it out in Settings."],
    [{ brand: { replyTo: "no-reply@northwind.co.uk" } }, "warn from: Answers go to no-reply@northwind.co.uk, which looks as if nobody reads it. Choose an address in Settings where somebody does."],
    [{ domain: { records: [{ ...DOMAIN.records[0], state: "missing" as const }] } }, "warn from: news.northwind.co.uk has no DMARC record, and the big mail services turn away anybody who writes to 5,000 people or more without one. Settings has the line to add."],
  ] as [Parameters<typeof check>[0], string][])("%o", (x, words) => { expect(said(check(x))).toEqual([words]); });
  it("no DMARC record stops it once there are 5,000 people, and one of their own is as good as ours", () => {
    const records = (state: "missing" | "wrong" | "unknown", found?: string) => ({ domain: { records: [{ ...DOMAIN.records[0], state, found }] } });
    expect(check({ ...records("missing"), count: { get: 5000 } })[0].level).toBe("stop"); expect(check({ ...records("missing"), count: { get: 4999 } })[0].level).toBe("warn");
    expect(check(records("wrong", "v=DMARC1; p=quarantine; rua=mailto:a@northwind.co.uk"))).toEqual([]); expect(check(records("unknown"))).toEqual([]);
    expect(said(check({ ...records("wrong", "v=DMARC1; p=none, v=DMARC1; p=reject"), count: { get: 9000 } }))).toEqual([expect.stringMatching(/^stop from: news\.northwind\.co\.uk has two DMARC records/)]);
  });
  it("an address on a part of the domain is on it, and one that only ends the same isn't", () => { expect(check({ brand: { fromEmail: "a@post.news.northwind.co.uk" } })).toEqual([]); expect(check({ brand: { fromEmail: "a@fakenews.northwind.co.uk" } })[0].level).toBe("stop"); });
  it("a trade mark isn't an emoji", () => { expect(check({ brand: { fromName: "Northwind®" } })).toEqual([]); });
  it.each(["noreen", "bounceleeds", "bounce", "nora.reply", "casino.reply"])("somebody reads %s@", (who) => { expect(check({ brand: { replyTo: `${who}@northwind.co.uk` } })).toEqual([]); });
  it.each(["noreply", "do-not-reply", "please_do_not_reply", "studio-noreply", "mailer-daemon"])("nobody reads %s@", (who) => { expect(said(check({ brand: { replyTo: `${who}@northwind.co.uk` } }))).toEqual([expect.stringContaining("looks as if nobody reads it")]); });
});

describe("who gets it", () => {
  it.each([
    [{ campaign: { audience: { include: [], exclude: [] } } }, "stop to: Choose who gets it."], [{ campaign: { audience: { include: [{ rules: { join: "and", items: [{ field: "town", op: "is", value: "x" }] } }], exclude: [] } } }, "stop to: This rule is about something that isn’t here any more. Choose another field, or take the rule out."],
    [{ campaign: { most: 0 } }, "stop to: Say how many people can get it, from 1 up, or take that limit off."],
    [{ count: { get: 0, out: { never_agreed: 40, unsubscribed: 2 } } }, "stop to: Nobody would get it. 40 people have never agreed to hear from this brand. Choose again who it’s for."], [{ count: { get: 0 } }, "stop to: Nobody would get it. Choose again who it’s for."],
    [{ count: { get: 5000, leftThisMonth: 1200 } }, "stop to: That’s 5,000 people, and 1,200 more emails can go this month. Choose fewer people, or ask Kanbo to raise the limit."], [{ count: { get: 5, leftThisMonth: 0 } }, "stop to: This month’s emails are used up. Wait for the next month, or ask Kanbo to raise the limit."],
  ] as [Parameters<typeof check>[0], string][])("%o", (x, words) => { expect(said(check(x))).toEqual([words]); });
});

describe("the subject and the line after it", () => {
  it.each([
    [{ subject: " " }, "stop subject: Write a subject."], [{ subject: "Hi {{first_name}}" }, "stop subject: “First name” leaves a gap for anybody who hasn’t got one. Press it, and say what to write instead."], [{ subject: "Hi *|FNAME|*" }, "stop subject: “*|FNAME|*” is how another tool writes a field, and people would see it just like that. Take it out, and choose “First name” from the menu."],
    [{ preview: "Hi {{shoe|x}}" }, "stop subject: In the preview text: “{{shoe|x}}” isn’t one of your fields. Take it out, or choose one from the menu."],
    [{ subject: "Re: your booking" }, "warn subject: A subject that starts like an answer or a forwarded email looks like a trick, to people and to spam filters. Take that off."], [{ subject: "TEST - ignore" }, "warn subject: Is “TEST - ignore” really the subject? It looks unfinished."], [{ subject: "Copy of January news" }, "warn subject: Is “Copy of January news” really the subject? It looks unfinished."],
    [{ subject: "The new timetable", preview: "the new timetable" }, "warn subject: The preview text says the same as the subject. Use it to say something more, or leave it empty."], [{ subject: `The new timetable ${"and more ".repeat(8)}x` }, "warn subject: The subject is 91 letters long. Inboxes show about the first 60, and phones about 40, so put what matters first or make it shorter."],
    [{ subject: "Doors open at [time]" }, "warn subject: “[time]” looks like a space that’s still to be filled in, and people would see it just like that. Write what goes there, or take it out."],
  ] as [Partial<CampaignIn["campaign"]>, string][])("%o", (campaign, words) => { expect(said(check({ campaign }))).toEqual([words]); });
  it.each(["Test your knowledge", "Ready for January?", "Reformer classes: new times", "Fwd motion", "Drafting table sale", "50% off {today}", "Test-drive our new classes", "Draft-proof your January", "Testing times? Breathe", "RE:SET your week", "Re:fresh"])("%s is a fine subject", (subject) => { expect(check({ campaign: { subject } })).toEqual([]); });
  it.each(["test", "Test email", "test 2", "Testing", "This is a test", "[DRAFT] January news", "Test – please ignore"])("%s was left there from trying it out", (subject) => { expect(said(check({ campaign: { subject } }))).toEqual([`warn subject: Is “${subject}” really the subject? It looks unfinished.`]); });
  it("a subject that's only a field has words in it", () => { expect(check({ campaign: { subject: "{{first_name|Hello}}" } })).toEqual([]); });
});

describe("a design", () => {
  const link = (url: string, words = "See it"): Block => ({ id: "l", type: "text", html: `<p>Three new classes start on Monday, and there’s room in all of them. <a href="${url}">${words}</a></p>` });
  it.each([
    [[], "stop design: There’s nothing in the email yet. Add a block to begin.", undefined], [[{ id: "d", type: "divider" }], "stop design: There’s nothing to read in the email yet. Write something, or add a picture.", undefined],
    [[TEXT, { ...BUTTON, url: "" }], "stop design: The button “Book your place” doesn’t go anywhere yet. Give it an address.", "b"], [[TEXT, { ...BUTTON, label: "" }], "warn design: This button has no words on it, so it won’t show. Say what happens when it’s pressed, or delete it.", "b"],
    [[TEXT, { ...BUTTON, url: "https://northwind.co.uk/{{city}}" }], "stop design: The button “Book your place” has a field in its address, “https://northwind.co.uk/{{city}}”. An address has to be the same for everybody, so write it out in full.", "b"],
    [[TEXT, { ...BUTTON, url: "http://localhost:3000/x" }], "stop design: The button “Book your place” goes to “http://localhost:3000/x”, which only works on the computer it was made on. Put in the page’s address on the web.", "b"], [[TEXT, { ...BUTTON, url: "book now" }], "stop design: The button “Book your place” goes to “book now”, which isn’t a whole address. It should start with https://.", "b"],
    [[TEXT, { ...BUTTON, url: "https://www.example.com" }], "stop design: The button “Book your place” goes to “https://www.example.com”, which is only an example. Put the real address in.", "b"], [[TEXT, { ...BUTTON, label: "Unsubscribe", url: "https://northwind.co.uk/stop" }], "stop design: The button “Unsubscribe” isn’t our way to unsubscribe, so nobody who used it would be taken off. Take it out: there’s one at the bottom of every email.", "b"],
    [[link("http://northwind.co.uk/x")], "warn design: The link “See it” goes to an address that starts http://, and browsers warn people off those. Use https:// if the page has it.", "l"], [[link("https://bit.ly/x")], "warn design: The link “See it” goes through a short address, “https://bit.ly/x”, which hides where it leads. Spam filters mistrust those, so use the whole one.", "l"],
    [[TEXT, { id: "h", type: "heading", text: " ", size: "l" }], "warn design: This heading has nothing in it, so it won’t show. Write one, or delete it.", "h"], [[TEXT, { id: "w", type: "text", html: "<p>Lorem ipsum dolor sit amet</p>" }], "warn design: There’s still filler text here. Write your own words, or delete it.", "w"],
    [[TEXT, { id: "h", type: "heading", text: "Hi {{first_name}}", size: "l" }], "stop design: “First name” leaves a gap for anybody who hasn’t got one. Press it, and say what to write instead.", "h"], [[TEXT, { id: "h", type: "heading", text: "Hi [first name]", size: "l" }], "warn design: “[first name]” looks like a space that’s still to be filled in, and people would see it just like that. For each person’s own, choose “First name” from the menu.", "h"],
    [[TEXT, { id: "h", type: "heading", text: "Hard to see", size: "l", color: "#eeeeee" }], "warn design: These words are hard to read on that colour. Choose a darker one for them.", "h"], [[TEXT, { id: "h", type: "heading", text: "Hard to see", size: "l", color: "#333333", fill: "#111111" }], "warn design: These words are hard to read on that colour. Choose a lighter one for them.", "h"],
    [[TEXT, { ...BUTTON, color: "#facc15", ink: "#ffffff" }], "warn design: The words on this button are hard to read. Choose another colour for them, or for the button.", "b"], [[TEXT, { ...BUTTON, color: "#fefefe" }], "warn design: This button is the same colour as what’s behind it, so it doesn’t look like one. Choose another colour.", "b"],
    [[TEXT, { id: "p", type: "image", url: "", alt: "" }], "warn design: There’s no picture here yet, so nothing shows. Add one, or delete this.", "p"], [[TEXT, { id: "p", type: "image", url: PIC, alt: "" }], "warn design: This picture has no words to stand in for it. Many mail apps hide pictures at first, and not everybody can see them, so say what it shows.", "p"],
    [[TEXT, { id: "p", type: "image", url: "https://northwind.co.uk/p.svg", alt: "x" }], "warn design: This picture is an SVG, which Gmail and Outlook don’t show. Use a PNG instead.", "p"], [[TEXT, { id: "p", type: "image", url: "https://northwind.co.uk/p.webp?w=2", alt: "x" }], "warn design: This picture is a WebP, which Outlook on Windows doesn’t show. Use a JPEG or a PNG instead.", "p"],
    [[TEXT, { id: "p", type: "image", url: "data:image/png;base64,iVBORw0KGgo=", alt: "x" }], "stop design: This picture is written into the email itself, and most mail apps don’t show those. Put it on the web and use its address.", "p"], [[TEXT, { id: "p", type: "image", url: "http://localhost/p.png", alt: "x" }], "stop design: This picture is at “http://localhost/p.png”, which is only there on the computer it was made on. Put it on the web and use its whole address.", "p"],
    [[TEXT, { id: "p", type: "image", url: PIC, alt: "x", link: "nowhere" }], "stop design: This picture’s link goes to “nowhere”, which isn’t a whole address. It should start with https://.", "p"], [[{ id: "p", type: "image", url: PIC, alt: "Sale" }], "warn design: It’s nearly all pictures, and many mail apps hide those until they’re asked for. Write the main thing in words as well.", undefined],
    [[TEXT, { id: "s", type: "social", links: [{ kind: "instagram", url: "https://instagram.com/n" }, { kind: "x", url: "" }] }], "warn design: X has no address, so it won’t show. Add it, or take it out.", "s"], [[TEXT, { id: "c", type: "columns", split: "half", left: [], right: [] }], "warn design: Both columns are empty, so nothing shows here. Put something in them, or delete them.", "c"],
    [[TEXT, { id: "c", type: "columns", split: "half", left: [TEXT as never], right: [{ ...BUTTON, id: "in", url: "" } as never] }], "stop design: The button “Book your place” doesn’t go anywhere yet. Give it an address.", "in"],
  ] as [Block[], string, string | undefined][])("%j", (list, words, blockId) => { const all = blocks(...list); expect(said(all)).toEqual([words]); expect(all[0].blockId).toBe(blockId); });
  it("words that can be read on their colour are left alone, and so is a field with something to say", () => { expect(blocks({ ...TEXT, fill: "#0f766e" }, { id: "h", type: "heading", text: "Hi {{first_name|there}} from {{city|Exampletown}}", size: "l", color: "#ffffff", fill: "#0f766e" }, { ...BUTTON, color: "#0f766e", ink: "#ffffff" })).toEqual([]); });
  it("a way out of one thing, on their own page, is a kindness and doesn't stop it; a way out of our emails does", () => {
    const of = (label: string) => said(blocks(TEXT, { ...BUTTON, label, url: "https://northwind.co.uk/mothers-day" }));
    expect(of("Opt out of Mother’s Day emails")).toEqual(["warn design: The button “Opt out of Mother’s Day emails” goes to a page of your own, so nobody who uses it is taken off anything here. Make sure somebody does that, or take it out."]);
    for (const label of ["Opt out", "Opt out here", "Opt out of our emails", "Opt out of all emails", "Unsubscribe from Mother’s Day emails"]) expect(of(label)).toEqual([expect.stringMatching(/^stop design: .* isn’t our way to unsubscribe/)]);
  });
  it("a slip of the finger in a web address is a link to nowhere", () => { for (const url of ["https://northwind,co.uk", "https://northwind.co.uk)", "mailto:hello"]) expect(said(blocks(TEXT, { ...BUTTON, url }))).toEqual([`stop design: The button “Book your place” goes to “${url}”, which isn’t a whole address. It should start with https://.`]); expect(blocks(TEXT, { ...BUTTON, url: "mailto:?subject=Look: this&body=https://northwind.co.uk" }, { ...BUTTON, id: "b2", url: "020 7946 0000" })).toEqual([]); });
  it("a field that was never finished is quoted without the tags round it", () => { expect(said(blocks(TEXT, { id: "x", type: "text", html: "<p>Hello <strong>{{first_name</strong></p>" }))).toEqual(["stop design: There’s a field that isn’t finished by “Hello {{first_name”. Take it out, and choose it from the menu again."]); });
  it("says it of each block, so that each can be found", () => { expect(blocks(TEXT, { ...BUTTON, url: "" }, { ...BUTTON, id: "b2", url: "" }).map((p) => p.blockId)).toEqual(["b", "b2"]); });
  it("a picture inside its own address is fine in the demo, which has nowhere to put one", () => {
    const content = { ...GOOD.campaign, design: { v: 1 as const, blocks: [TEXT, { id: "p", type: "image", url: "data:image/png;base64,iVBORw0KGgo=", alt: "x" } as Block] } };
    expect(checkContent({ content, look: BRAND, fields: FIELDS, demo: true })).toEqual([]); expect(checkContent({ content, look: BRAND, fields: FIELDS })).toHaveLength(1);
    expect(checkCampaign({ ...GOOD, campaign: content, brand: { ...BRAND, fromEmail: "a@news.northwind.example" }, domain: { ...DOMAIN, domain: "news.northwind.example" } })).toEqual([]);
  });
});

describe("pasted HTML", () => {
  it.each([
    ["", "stop design: There’s no code here yet. Paste the email’s HTML, or go back to blocks."], ["<table></table>", "stop design: There’s nothing to read in that code. Paste the whole of the email’s HTML."], ["<script>1</script>", "stop design: There’s nothing to read in that code. Paste the whole of the email’s HTML."],
    [`${FULL}<a href="#">See it</a>`, "stop design: The link “See it” doesn’t go anywhere yet. Give it an address."], [`${FULL}<a>See it</a>`, "stop design: The link “See it” doesn’t go anywhere yet. Give it an address."], [`${FULL}<a href="javascript:alert(1)">See it</a>`, "stop design: The link “See it” doesn’t go anywhere yet. Give it an address."],
    [`${FULL}<a href="https://northwind.co.uk/?n={{first_name}}">See it</a>`, "stop design: The link “See it” has a field in its address, “https://northwind.co.uk/?n={{first_name}}”. An address has to be the same for everybody, so write it out in full."], [`${FULL}<a href="*|URL:X|*">See it</a>`, "stop design: The link “See it” has a field in its address, “*|URL:X|*”. An address has to be the same for everybody, so write it out in full."],
    [`${FULL}<a href="timetable.html">See it</a>`, "stop design: The link “See it” goes to “timetable.html”, which isn’t a whole address. It should start with https://."],
    [`${FULL}<a href="https://links.old.co.uk/u/click?_t=abc&_m=def&_e=ghi">See it</a>`, "stop design: The link “See it” still goes through the platform this was made in, which counts who presses it and can stop working at any time. Put in the page’s own address."],
    [`${FULL}<a href="https://links.northwind.co.uk/e/c/1-1-aaaaaaaaaaaaaaaaaaaaaaaa/1">See it</a>`, "stop design: The link “See it” was copied out of an email that somebody got, so it’s tied to that person. Put in the page’s own address."],
    [`${FULL}<a href="https://links.old.co.uk/e/encryptedUnsubscribe?_r=abc">Unsubscribe</a>`, "stop design: The link “Unsubscribe” isn’t our way to unsubscribe, so nobody who used it would be taken off. Make its address {{unsubscribe}}, or take it out: there’s one at the bottom of every email."], [`${FULL}<a href="https://old.co.uk/x">Opt out here</a>`, "stop design: The link “Opt out here” isn’t our way to unsubscribe, so nobody who used it would be taken off. Make its address {{unsubscribe}}, or take it out: there’s one at the bottom of every email."],
    [`${FULL}<img src="img/p.png" alt="x">`, "stop design: The picture “x” is at “img/p.png”, which is only there on the computer it was made on. Put it on the web and use its whole address."], [`${FULL}<img src="${PIC}">`, "warn design: A picture has no words to stand in for it. Many mail apps hide pictures at first, and not everybody can see them, so say what it shows."],
    [`${FULL}<table background="bg.png"><tr><td>x</td></tr></table>`, "warn design: The picture behind part of it is at “bg.png”, which is only there on the computer it was made on. Put it on the web and use its whole address."],
    [`${FULL}<p>Hi {{first_name}}</p>`, "stop design: “{{first_name}}” leaves a gap for anybody who hasn’t got one. Say what to write instead, as in {{first_name|there}}."], [`${FULL}<p>In {{ contact.city }}</p>`, "stop design: “{{ contact.city }}” isn’t one of your fields. Write {{city|your words}} instead."], [`${FULL}<p>&copy; {{now format='yyyy'}}</p>`, "stop design: “{{now format='yyyy'}}” isn’t one of your fields. Write the year itself."],
    [`${FULL}<p class="{{city}}">x</p>`, "stop design: “{{city}}” is inside the code of a tag, where nothing fills it in. A field can only stand among the words."],
    [`${FULL}<table><tr><td style="padding:12px;background:{{ brand.accent }}">x</td></tr></table>`, "stop design: “{{ brand.accent }}” is in a style, where nothing fills it in. Write the colour or the size itself."], [`<style>@media (max-width:600px){p{color:{{{accent}}}}}</style>${FULL}`, "stop design: “{{{accent}}}” is in a style, where nothing fills it in. Write the colour or the size itself."], [`${FULL}{% if vip %}Hi{% else %}Yo{% endif %}`, "stop design: “{% if vip %}” is how another tool decides who sees what, and nothing here does that. Keep the words that suit everybody, and take the rest of it out."],
    [`<style>@media (width >= 500px){p{color:red}}</style>${FULL}`, "warn design: Gmail throws away the whole style sheet, because of something in it that it can’t read. Write the width the old way, as in (min-width: 500px)."], [`<style>p{color:rgb(0 0 0 / 50%)}</style>${FULL}`, "warn design: Gmail throws away the whole style sheet, because of something in it that it can’t read. Write its colours with commas, as in rgba(0, 0, 0, 0.5)."], [`<style>p{color:red}}</style>${FULL}`, "warn design: Gmail throws away the whole style sheet, because of something in it that it can’t read. There’s a { or a } missing in it."],
    [`<html><head></head><body>${FULL}<style>p{color:red}</style></body></html>`, "warn design: The style sheet is in the body, and Gmail only reads those in the <head>. Move it up there."], [`<style>${"p{color:red}".repeat(1500)}</style>${FULL}`, "warn design: Its style sheets are 18,000 letters long, and Gmail reads 16,384. What’s after that is ignored, so take out what isn’t used."],
    [`${FULL}<a href="https://a.co.uk`, "stop design: The code stops in the middle of a tag, and nothing after that shows. Paste the whole of it again."], [`${FULL}<!-- the rest`, "stop design: The comment never ends, so nothing after it shows. Close it, or paste the whole of the code again."], [`${FULL}<p>Lorem ipsum</p>`, "warn design: There’s still filler text in it (“Lorem ipsum”). Put your own words there."],
    [`${FULL}<p>Hi [name]</p>`.replace("Hi", "About"), "warn design: “[name]” looks like a space that’s still to be filled in, and people would see it just like that. For each person’s own, write {{first_name|there}}."],
  ])("%s", (html, words) => { expect(said(pasted(html))).toEqual([words]); });
  it("says which lines, and says it once for what's wrong in the same way", () => {
    const html = `<table>\n<tr><td>${FULL}\n<a href="">One</a>\n</td></tr>\n<tr><td>\n<a href="#">Two</a>\n<img src="a.png" alt="">\n{{#if x}}\nHi\n{{/if}}\n*|MC:DATE|*\n</td></tr>\n</table>`;
    expect(said(pasted(html))).toEqual([
      "stop design: “{{#if x}}” (lines 8 and 10) is how another tool decides who sees what, and nothing here does that. Keep the words that suit everybody, and take the rest of it out.",
      "stop design: “*|MC:DATE|*” (line 11) is how another tool writes a field, and people would see it just like that. Take it out.",
      "stop design: 2 links don’t go anywhere yet (lines 3 and 6). Give each of them an address.",
      "stop design: A picture (line 7) is at “a.png”, which is only there on the computer it was made on. Put it on the web and use its whole address.",
    ]);
    expect(said(pasted(`${FULL}\n\n\n${'<a href="">x</a>\n'.repeat(9)}`))[0]).toContain("9 links don’t go anywhere yet (lines 4, 5, 6 and 6 more).");
    expect(said(pasted(`<style>\np { color: {{ ink }}; }\na { color: {{ ink }}; }\n</style>\n${FULL}\n<p style="color:{{ ink }}">Hi</p>`))).toEqual(["stop design: “{{ ink }}” (lines 2, 3 and 6) is in a style, where nothing fills it in. Write the colour or the size itself."]);
  });
  it("a tag of theirs that was turned into ours is named as they wrote it, or they'd never find it", () => { expect(said(pasted(`${FULL}<p>Dear *|LNAME|*</p>`))).toEqual(["stop design: “*|LNAME|*” leaves a gap for anybody who hasn’t got one. Say what to write instead, as in {{last_name|your words}}."]); });
  it("our own unsubscribe link, a jump inside the email and one to write or ring are links like any other", () => { expect(pasted(`${FULL}<a href="{{unsubscribe}}">Unsubscribe</a><a href="*|UNSUB|*">Unsubscribe here</a><a href="#top">Up</a><a name="top"></a><a href="mailto:a@b.co.uk">Ask</a><a href="tel:+441234567890">Ring</a>`)).toEqual([]); expect(pasted(`${FULL}<a href="#gone">Up</a>`)[0].message).toContain("doesn’t go anywhere yet"); });
  it("in a link with nothing in it there's nothing to press, so it can go nowhere", () => {
    expect(pasted(`${FULL}<a href=""></a><a href="#"> &nbsp;<b></b></a>`)).toEqual([]);
    // (a picture is something, and so is an area of one, and what Outlook draws)
    for (const x of [`<a href="#"><img src="${PIC}" alt="Our hall"></a>`, '<map><area href="#"></map>', '<!--[if mso]><v:rect href="#"/><![endif]-->']) expect(said(pasted(FULL + x)), x).toEqual([expect.stringMatching(/^stop design: .* doesn’t go anywhere yet/)]);
  });
  it("what only Outlook reads is looked at too, and not said twice", () => {
    const pair = (a: string, b: string) => `${FULL}<!--[if mso]><v:rect href="${a}"><center>Go</center></v:rect><![endif]--><!--[if !mso]><!--><a href="${b}">Go</a><!--<![endif]-->`;
    expect(pasted(pair("https://northwind.co.uk/x", "https://northwind.co.uk/x"))).toEqual([]); expect(pasted(pair("book.html", "book.html"))).toHaveLength(1); expect(said(pasted(pair("book.html", "https://northwind.co.uk/x")))).toEqual(["stop design: A link goes to “book.html”, which isn’t a whole address. It should start with https://."]);
  });
  it("a style sheet full of comments that never end takes a moment, not minutes", () => { const from = performance.now(); pasted(`${FULL}<style>${"/* x ".repeat(100_000)}</style>`); expect(performance.now() - from).toBeLessThan(5_000); });
});

describe("a picture that isn't on the web", () => {
  const ON_IT = "which is only there on the computer it was made on. Put it on the web and use its whole address.";
  const behind = (x: string) => `warn design: The picture behind part of it is at “${x}”, ${ON_IT}`, cell = (attrs: string, inside = "x") => `${FULL}<table><tr><td ${attrs}>${inside}</td></tr></table>`;
  it("stops it when it's there to be seen, whatever's wrong behind something before it", () => {
    expect(said(pasted(cell('background="bg.png"', '<img src="img/p.png" alt="Ada">')))).toEqual([`stop design: The picture “Ada” is at “img/p.png”, ${ON_IT}`, behind("bg.png")]);
    expect(said(pasted(cell('background="one.png"', '<b style="background:url(two.png)">x</b>')))).toEqual(["warn design: 2 background pictures are only there on the computer they were made on. Put them on the web and use their whole addresses."]);
  });
  it.each([
    [cell("style=\"color:red;background:#fff url('bg.png') no-repeat\""), behind("bg.png")], [cell('style="background-image:url(&quot;images/a b.png&quot;)"'), behind("images/a b.png")],
    [`${FULL}<!--[if gte mso 9]><v:rect fill="true"><v:fill type="tile" src="bg.png"/></v:rect><![endif]-->`, behind("bg.png")], [`${FULL}<!--[if mso]><table background="bg.png"><tr><td></td></tr></table><![endif]-->`, behind("bg.png")],
    [`${FULL}<img src="${PIC}" srcset="${PIC} 1x, img/p@2x.png 2x" alt="Ada">`, `stop design: The picture “Ada” is at “img/p@2x.png”, ${ON_IT}`], [`${FULL}<picture><source srcset="img/small.png" media="(max-width:600px)"><img src="${PIC}" alt="Ada"></picture>`, `stop design: A picture is at “img/small.png”, ${ON_IT}`],
    ...['<v:image src="img/p.png"/>', '<v:shape><v:imagedata src="img/p.png"/></v:shape>', '<img src="img/p.png">'].map((x) => [`${FULL}<!--[if mso]>${x}<![endif]-->`, `stop design: A picture for Outlook on Windows is at “img/p.png”, ${ON_IT}`]),
  ])("is noticed wherever a mail app looks for one: %s", (html, words) => { expect(said(pasted(html))).toEqual([words]); });
  it("is said once, however many times it's there for different mail apps", () => {
    expect(said(pasted(cell('background="bg.png" style="background-image:url(bg.png)"', '<!--[if mso]><v:rect fill="true"><v:fill src="bg.png"/></v:rect><![endif]-->x')))).toEqual([behind("bg.png")]);
    expect(said(pasted(`${FULL}<img src="p.png" srcset="p.png 1x, p2.png 2x" alt="Ada"><!--[if mso]><v:image src="p.png"/><![endif]-->`))).toEqual([`stop design: The picture “Ada” is at “p.png”, ${ON_IT}`]);
  });
  it("two whose long addresses only differ at the end are two", () => {
    const long = (n: number) => `pictures/${"of-the-big-studio-".repeat(6)}${n}.png`;
    expect(said(pasted(`${FULL}<b style="background:url(${long(1)})">x</b><b style="background:url(${long(2)})">x</b><b style="background:url(${long(1)})">x</b>`))).toEqual(["warn design: 2 background pictures are only there on the computer they were made on. Put them on the web and use their whole addresses."]);
    expect(said(pasted(cell(`background="${long(1)}"`)))).toEqual([behind("pictures/of-the-big-studio-of-the-big-studio-of-the-big-stu…")]);
  });
  it("says which line it's on in Outlook's part too", () => { expect(said(pasted(`${FULL}\n<!--[if mso]>\n<v:rect>\n<v:fill src="bg.png"/>\n</v:rect>\n<![endif]-->`))).toEqual([behind("bg.png").replace("part of it", "part of it (line 4)")]); });
  it("one that is on the web is fine in all of those places, and so is a style that names none", () => {
    expect(pasted(cell(`background="${PIC}" style="background:url(${PIC});filter:url(#soft)"`, `<!--[if mso]><v:rect><v:fill src="${PIC}"/></v:rect><v:image src="${PIC}"/><![endif]--><img src="${PIC}" srcset="${PIC}?w=1,h=2 1x,${PIC}?w=2 2x, //pics.northwind.co.uk/3.jpg 3x" alt="Ada">`))).toEqual([]);
    expect(pasted(cell('style="background:url(data:image/png;base64,iVBORw0KGgo=)"'))).toEqual([]);
  });
});

describe("what comes from Canva", () => {
  const FILE = "In Canva, choose Share, then Download, then HTML and images, and drop that file in here.", STILL = (it: string) => `stop design: ${it} still at Canva, and may not stay there for long. ${FILE}`;
  it.each(["https://media.canva.com/x/p.png", "https://export-download.canva.com/p.png?X=1", "//document-export.canva.com/p.png", "https://northwind.my.canva.site/p.png", "https://canva-mail.s3.amazonaws.com/p.png"])("a picture that's still there stops it, and says what to do instead: %s", (at) => {
    expect(said(pasted(`${FULL}<img src="${at}" alt="Ada">`))).toEqual([STILL("The picture “Ada” is")]); expect(said(pasted(`${FULL}<img src="${at}">`))).toEqual([STILL("A picture is")]);
  });
  it("and so it does behind something, in a style sheet and for Outlook, all in one line", () => {
    const at = (n: number) => `https://media.canva.com/${n}.png`;
    expect(said(pasted(`${FULL}<table background="${at(1)}"><tr><td style="background:url(${at(2)})"><img src="${PIC}" srcset="${at(3)} 2x" alt="Ada"><!--[if mso]><v:fill src="${at(4)}"/><![endif]--></td></tr></table>`))).toEqual([STILL("4 pictures are")]);
    expect(said(pasted(`<style>@font-face{font-family:x;src:url(https://font-public.canva.com/x.woff2)} .a{background:url(${at(5)})}</style>${FULL}`))).toEqual([STILL("A picture in a style sheet is")]);
  });
  it("in a picture block it says what to do with one picture, also when it's the rest of a tall one", () => {
    const words = "stop design: This picture is still at Canva, and may not stay there for long. In Canva, choose Share, then Download, and put that file here instead.", pic = (url: string, more?: string): Block => ({ id: "p", type: "image", url, alt: "Ada", ...(more !== undefined ? { more: [{ url: PIC, w: 1200, h: 900 }, { url: more, w: 1200, h: 900 }] } : {}) });
    for (const b of [pic("https://media.canva.com/p.png"), pic(PIC, "https://media.canva.com/p.png")]) { const all = blocks(TEXT, b); expect(said(all)).toEqual([words]); expect(all[0].blockId).toBe("p"); }
    expect(blocks(TEXT, pic(PIC, PIC))).toEqual([]); expect(said(blocks(TEXT, pic(PIC, "")))).toEqual(["warn design: This picture has no address, so nothing shows there. Give it one, or take it out."]);
  });
  it("in the demo a tall picture's pieces are inside their own addresses, and that's fine there", () => {
    const content = { ...GOOD.campaign, design: { v: 1 as const, blocks: [TEXT, { id: "p", type: "image", url: "data:image/png;base64,iVBORw0KGgo=", alt: "Ada", more: [{ url: "data:image/jpeg;base64,/9j/4AAQSkY=", w: 1200, h: 900 }] } as Block] } };
    expect(checkContent({ content, look: BRAND, fields: FIELDS, demo: true })).toEqual([]); expect(checkContent({ content, look: BRAND, fields: FIELDS })).toHaveLength(1);
  });
  it("a link to a design or a website there is a link like any other, and other names with those letters in them aren't Canva", () => {
    expect(pasted(`${FULL}<a href="https://www.canva.com/design/DAFexample01/x/view">The programme</a><a href="https://northwind.my.canva.site/menu">The menu</a><img src="https://www.canvasprints.example/p.png" alt="Ada"><img src="https://americanvalues.example/p.png" alt="Ada">`)).toEqual([]);
  });
  it("its code for websites is no email: it says so, and what to do instead", () => {
    const frame = '<div style="position:relative">\n<iframe loading="lazy"\n src="https://www.canva.com/design/DAFexample01/x/view?embed" allowfullscreen></iframe>\n</div>', words = (at = "") => `stop design: That’s Canva’s code for websites${at}, and an email can’t show it. ${FILE}`;
    expect(said(pasted(`${frame}\n<a href="https://www.canva.com/design/DAFexample01/x/view">January news</a> by Ada`))).toEqual([words(" (line 2)")]); expect(said(pasted(frame.replace(/\n/g, " ")))).toEqual([words()]); expect(said(pasted(`${FULL}${frame.replace(/\n/g, " ")}`))).toEqual([words()]);
    expect(pasted(`${FULL}<iframe src="https://film.northwind.co.uk/x"></iframe><a href="https://www.canva.com/x">Canva</a>`)).toEqual([]);
  });
  it.each(["Image", " image ", "IMAGE 2", "img_1", "Photo", "january-news.png"])("%j says nothing of a picture, so it counts as no words", (alt) => {
    const words = "has no words to stand in for it. Many mail apps hide pictures at first, and not everybody can see them, so say what it shows.";
    expect(said(pasted(`${FULL}<img src="${PIC}" alt="${alt}">`))).toEqual([`warn design: A picture ${words}`]); expect(said(blocks(TEXT, { id: "p", type: "image", url: PIC, alt }))).toEqual([`warn design: This picture ${words}`]);
    // (nor is it a name to find one by)
    expect(said(pasted(`${FULL}<a href="#"><img src="${PIC}" alt="${alt}"></a>`))[0]).toBe("stop design: The link on a picture doesn’t go anywhere yet. Give it an address."); expect(said(pasted(`${FULL}<img src="p.png" alt="${alt}">`))[0]).toMatch(/^stop design: A picture is at “p\.png”/);
  });
  it.each(["Image of Ada at the barre", "Images from January", "Photo: Ada", "Picture this"])("%j does say something", (alt) => { expect(pasted(`${FULL}<img src="${PIC}" alt="${alt}">`)).toEqual([]); expect(blocks(TEXT, { id: "p", type: "image", url: PIC, alt })).toEqual([]); });

  it.each(["123 Anywhere St., Any City, ST 12345", "123 ANYWHERE ST., ANY CITY", "123 Anywhere Street, Any City 12345", "123 Anywhere St", "Any City, ST 12345", "123-456-7890", "+123-456-7890", "(123) 456-7890", "+1 123 456 7890", "123.456.7890", "www.reallygreatsite.com", "hello@reallygreatsite.com", "@reallygreatsite"])("%j came with a template, and is pointed out by name", (x) => {
    const words = `warn design: “${x}” is a sample that came with the template. Put your own there, or take it out.`;
    expect(said(pasted(`${FULL}<p>Find us: ${x.replace(" ", " <b></b>")}, or not.</p><p>${x.toUpperCase()}.</p>`))).toEqual([words]); expect(said(blocks(TEXT, { id: "x", type: "text", html: `<p>${x}, and more</p>` }))).toEqual([words]); for (const b of [{ id: "x", type: "heading", text: x, size: "s" }, { ...BUTTON, label: x }] as Block[]) expect(said(blocks(TEXT, b))).toEqual([words]);
  });
  it("several are said together", () => { expect(said(pasted(`${FULL}<p>123 Anywhere St., Any City, ST 12345<br>+123-456-7890<br>www.reallygreatsite.com</p>`))).toEqual(["warn design: “123 Anywhere St., Any City, ST 12345”, “+123-456-7890” and “www.reallygreatsite.com” are samples that came with the template. Put your own there, or take them out."]); });
  it.each(["We deliver to any city, state or county", "Ring 0123 456 7890", "Ring 01234 567890", "Order 1234567890", "123 456 people came", "At 123 Any Street", "A really great site"])("%j didn't", (x) => { expect(pasted(`${FULL}<p>${x}</p>`)).toEqual([]); expect(blocks(TEXT, { id: "x", type: "text", html: `<p>${x}</p>` })).toEqual([]); });
  it("a link to its made-up website, or to an address there, is only an example, and isn't said again as a sample", () => {
    const link = '<a href="https://www.reallygreatsite.com">www.reallygreatsite.com</a>', words = "stop design: The link “www.reallygreatsite.com” goes to “https://www.reallygreatsite.com”, which is only an example. Put the real address in.";
    expect(said(pasted(FULL + link))).toEqual([words]); expect(said(blocks(TEXT, { id: "x", type: "text", html: `<p>${link}</p>` }))).toEqual([words]);
    expect(said(blocks(TEXT, { ...BUTTON, url: "mailto:hello@reallygreatsite.com?subject=Hi" }))).toEqual(["stop design: The button “Book your place” goes to “mailto:hello@reallygreatsite.com?subject=Hi”, which is only an example. Put the real address in."]);
    // (in the words of a link and in those beside it: two places to change)
    expect(said(pasted(`${FULL}<a href="https://www.reallygreatsite.com">Visit us</a><p>www.reallygreatsite.com</p>`))).toEqual([words.replace("www.reallygreatsite.com", "Visit us"), "warn design: “www.reallygreatsite.com” is a sample that came with the template. Put your own there, or take it out."]);
    // (several links are only counted, so there the names are what's left to find them by)
    expect(said(pasted(`${FULL}${link}<a href="mailto:hello@reallygreatsite.com">hello@reallygreatsite.com</a>`))).toEqual(["stop design: 2 links go to example addresses. Put the real ones in.", "warn design: “www.reallygreatsite.com” and “hello@reallygreatsite.com” are samples that came with the template. Put your own there, or take them out."]);
  });

  /** As Canva writes a button: once for Outlook on Windows, and once for everybody else. */
  const button = (words: string, outlook: string, rest: string) => `<table><tr><td>\n<!--[if mso]><v:roundrect href="${outlook}" style="height:54px;width:202px"><v:textbox><center>${words}</center></v:textbox></v:roundrect><![endif]-->\n<!--[if !mso]><!--><a href="${rest}"><span>${words[0]}</span><span>${words.slice(1)}</span></a><!--<![endif]-->\n</td></tr></table>\n`, TO = "https://northwind.co.uk/book";
  it("a button that's there twice is one button", () => {
    expect(said(pasted(FULL + button("Book now", "#", "#")))).toEqual(["stop design: The link “Book now” (line 3) doesn’t go anywhere yet. Give it an address."]); expect(pasted(FULL + button("Book now", TO, TO))).toEqual([]);
    expect(said(pasted(FULL + button("Book now", "#", "#") + button("Our prices", "#", "#")))[0]).toBe("stop design: 2 links don’t go anywhere yet (lines 3 and 7). Give each of them an address.");
  });
  it("one that's dead only in Outlook on Windows is named, whatever else goes nowhere: nobody else would ever tell", () => {
    const words = "stop design: The button “Book now” for Outlook on Windows (line 2) doesn’t go anywhere yet. Give it an address.";
    expect(said(pasted(FULL + button("Book now", "#", TO)))).toEqual([words]); expect(said(pasted(FULL + button("Book now", "", TO)))).toEqual([words]);
    expect(said(pasted(FULL + button("Book now", "#", TO) + button("Our prices", "#", "#")))[0]).toBe("stop design: 2 links don’t go anywhere yet (lines 2 and 7). Give each of them an address.");
    // (a shape without words can't be told from the others)
    expect(said(pasted(`${FULL}<!--[if mso]><v:rect href="#"></v:rect><![endif]--><a href="#">Book now</a>`))).toEqual(["stop design: The link “Book now” doesn’t go anywhere yet. Give it an address."]);
  });
  it("a whole email of its own kind: what's still to finish, each once, and no lines of code for somebody who only sees the email", () => {
    const html = `<!-- kanbo-from file January%20news -->\n<!DOCTYPE html><html><head><link rel="preload" as="image" href="images/a.jpg"><meta name="keywords" content="DAFexample01, BAFexample01"></head><body style="margin:0">\n<table><tr><td><img src="https://pics.northwind.co.uk/a.jpg" width="600" height="850"></td></tr></table>\n${FULL}\n${button("Book now", "#", "#")}<p><a href="{{ view_in_browser }}"><span>View email in browser<br></span></a><a href="{{ update_preferences }}"><span>U</span><span>pdate your preferences</span></a> or <a href="{{ unsubscribe }}">unsubscribe</a>.<br>123 Anywhere St., Any City, ST 12345<br>Company number: <a href="tel:01234567">01234567</a></p>\n</body></html>`;
    expect(said(pasted(html))).toEqual([
      "stop design: The link “Book now” doesn’t go anywhere yet. Give it an address.",
      "warn design: “123 Anywhere St., Any City, ST 12345” is a sample that came with the template. Put your own there, or take it out.",
      "warn design: A picture has no words to stand in for it. Many mail apps hide pictures at first, and not everybody can see them, so say what it shows.",
    ]);
    // (pasted by hand, it's code: there the line is a help)
    expect(said(pasted(html.slice(html.indexOf("\n") + 1)))[0]).toBe("stop design: The link “Book now” (line 6) doesn’t go anywhere yet. Give it an address.");
  });
});

describe("its size", () => {
  const of = (kb: number) => said(pasted(`<p>${"word ".repeat(Math.round((kb * 1024) / 5))}</p>`));
  it("is said as Gmail's limit comes near, and stops only what can't be sent", () => {
    expect(of(70)).toEqual([]);
    expect(of(86)[0]).toMatch(/^warn design: It’s (?:8|9)\d KB\. Gmail hides what comes after about 102, so there isn’t much room left\.$/); expect(of(92)[0]).toMatch(/^warn design: It’s \d+ KB, very nearly more than Gmail shows/);
    expect(of(120)[0]).toMatch(/^warn design: It’s 12\d KB, and Gmail shows about the first 102\. The rest, with the link to unsubscribe, is hidden behind “View entire message”/); expect(of(700)[0]).toMatch(/^stop design: It’s 70\d KB, which is more than can be sent\. Take some of it out\.$/);
  });
  it("what it lets through can be handed over: its words twice, and each link as it was typed for those who aren't counted", () => {
    const long = `https://northwind.co.uk/?t=${"x".repeat(250)}`, stopped = (html: string) => pasted(html).some((p) => p.level === "stop");
    for (const [row, fits, not] of [["<p>Three new classes start on Monday &amp; there’s room.</p>", 420, 500], [`<p style="margin:0"><a href="https://northwind.co.uk/x">See</a></p>`, 150, 250], [`<p><a href="${long}">See</a></p>`, 250, 400]] as const) {
      const of = (kb: number) => row.repeat(Math.round((kb * 1024) / row.length)), f = freezeEmail({ content: { subject: "x", preview: "", design: null, html: of(fits) }, look: BRAND, fields: [], from: "a@northwind.co.uk", replyTo: null, linkHost: "links.northwind.co.uk", opens: true, utm: { source: "kanbo", medium: "email", campaign: "January news" } });
      expect(stopped(of(fits))).toBe(false); for (const x of [f.frozen, untracked(f.frozen, f.links)]) expect(new TextEncoder().encode(JSON.stringify([x.html, x.text])).length).toBeLessThan(930_000);
      expect(stopped(of(not))).toBe(true);
    }
  });
  it("one full of pictures inside their own addresses is told so", () => { expect(said(pasted(`${FULL}<img alt="x" src="data:image/png;base64,${"A".repeat(950_000)}">`)).join()).toMatch(/Put its pictures on the web instead of inside the code/); });
});

describe("all of it together", () => {
  it("what stops it comes first, each in the checklist's order, and nothing twice", () => {
    const all = check({ brand: { noesIn: false, replyTo: "noreply@northwind.co.uk" }, count: { get: 0 }, campaign: { subject: "", design: { v: 1, blocks: [TEXT, { ...BUTTON, url: "" }, { ...BUTTON, url: "" }, { id: "p", type: "image", url: PIC, alt: "" }] } } });
    expect(all.map((p) => `${p.level} ${p.part}`)).toEqual(["stop from", "stop to", "stop subject", "stop design", "warn from", "warn design"]);
  });
  it("every message is a sentence or more, in our own way of writing", () => {
    const all = [...check({ brand: null, count: { get: 0 }, campaign: { subject: "Re: {{x}} [name]", preview: "*|X|*" } }), ...pasted(`<a href="">a</a><img src="x.svg"><p class="{{a}}">{{#if}} %%b%% {{{c}}} {{</p>`), ...blocks({ ...BUTTON, url: "" }, { id: "p", type: "image", url: "", alt: "" })];
    expect(all.length).toBeGreaterThan(12); for (const { message } of all) expect(message).toMatch(/^[A-Z“1-9].*[.)]$|^[a-z.]+ (?:has|isn)/); for (const { message } of all) expect(message).not.toMatch(/undefined|NaN|\bplease\b|—|!|recipient|\busers?\b|(?:^|[^=])"(?!})/i);
  });
  it("takes nonsense without falling over", () => {
    for (const design of [null, {}, { v: 1 }, { v: 1, blocks: "x" }, { v: 1, blocks: [null, 1, {}, { type: "columns" }, { type: "social", links: 3 }, { type: "text" }, { type: "button" }] }] as never[]) expect(() => check({ campaign: { design } })).not.toThrow();
    expect(() => checkCampaign({ campaign: { subject: null, preview: undefined, design: null, html: undefined, audience: null } as never, brand: { ...BRAND, fromName: null as never, company: undefined as never }, domain: { ...DOMAIN, records: undefined as never }, fields: [], count: null, now: NOW })).not.toThrow();
  });
});
