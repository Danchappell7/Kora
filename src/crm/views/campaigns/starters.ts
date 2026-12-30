/* ============================================================
   KANBO CRM — Campaigns: emails to start from. Real words any small business
   could send, in the brand's own name, logo and colours, so the first thing
   anybody sees is an email that's nearly done. No pictures (they'd have to be
   somebody's), and every button waits for its link: the check before sending
   asks for it, which is better than guessing where 50,000 people should go.
   ============================================================ */
import { DEFAULT_THEME, type Block, type Brand, type ButtonBlock, type Cell, type ColumnsBlock, type Content, type HeadingBlock, type TextBlock, type Theme } from "../../../../supabase/functions/_shared/campaigns/types";
import { newBlockId } from "../../../lib/docBlocks";
import { inkOn, legible, mixed } from "./ColourField";

/** Emails to start from. `content` makes a fresh one each time (new block ids). */
export interface Starter { id: string; name: string; about: string; content(brand: Brand | null): Content }

type Rest<T extends Block> = Partial<Omit<T, "id" | "type">>;
const h = (text: string, o: Rest<HeadingBlock> = {}): HeadingBlock => ({ id: newBlockId(), type: "heading", text, size: "m", ...o });
const p = (html: string, o: Rest<TextBlock> = {}): TextBlock => ({ id: newBlockId(), type: "text", html: html.startsWith("<") ? html : `<p>${html}</p>`, ...o });
const press = (label: string, o: Rest<ButtonBlock> = {}): ButtonBlock => ({ id: newBlockId(), type: "button", label, url: "", ...o });
const logo = (align: "left" | "center" = "center", o: { top?: number; bottom?: number } = {}): Block => ({ id: newBlockId(), type: "logo", align, top: 32, bottom: 16, ...o });
const line = (o: { top?: number; bottom?: number; color?: string } = {}): Block => ({ id: newBlockId(), type: "divider", ...o });
const two = (left: Cell[], right: Cell[], o: Rest<ColumnsBlock> = {}): ColumnsBlock => ({ id: newBlockId(), type: "columns", split: "half", ...o, left, right });

/** The brand's colours, and a few made of them: a band in the main colour with words that show on it, and a soft one. */
interface Kit { name: string; from: string; t: Theme; band: string; on: string; soft: string; /** the main colour as words, on the email and on the soft band */ label: string; softLabel: string; quiet: string; line: string }
const kitOf = (b: Brand | null): Kit => {
  const t = b?.theme ?? DEFAULT_THEME, soft = mixed(t.accent, t.paper, 0.08);
  return { name: b?.name || "us", from: b?.fromName || b?.name || "Your name", t, band: t.accent, on: inkOn(t.accent, t.paper, t.ink), soft, label: legible(t.accent, t.paper), softLabel: legible(t.accent, soft), quiet: legible(mixed(t.ink, t.paper, 0.65), t.paper), line: mixed(t.ink, t.paper, 0.14) };
};
const starter = (id: string, name: string, about: string, subject: (k: Kit) => string, preview: string, blocks: (k: Kit) => Block[]): Starter => ({
  id, name, about, content: (brand) => { const k = kitOf(brand); return { subject: subject(k), preview, design: { v: 1, blocks: blocks(k) }, html: null }; },
});

export const STARTERS: Starter[] = [
  starter("newsletter", "Newsletter", "What’s new and what’s next, in a minute’s read", (k) => `This month at ${k.name}`, "What’s new, what’s coming up, and one thing we love.", (k) => [
    logo(),
    h("This month", { size: "s", align: "center", color: k.label, bottom: 4 }),
    h("A few good things to start the month", { size: "l", align: "center", top: 0 }),
    p("Hello {{first_name|there}}. Here’s what we’ve been up to, what’s coming next, and something we think you’ll like.", { align: "center", size: "l", bottom: 32 }),
    two(
      [h("What’s new", { size: "s" }), p("We’ve made room for more of what you asked for, and tidied up the parts that got in the way. Have a look next time you’re in.")],
      [h("Coming up", { size: "s" }), p("<ul><li>Late opening every Thursday</li><li>A morning for beginners</li><li>Our summer party</li></ul>")],
      { bottom: 32 }),
    h("One thing we love", { fill: k.soft, top: 36, bottom: 8 }),
    p("A regular of ours has just finished something wonderful, and she let us tell the story. It takes three minutes to read and it made our week.", { fill: k.soft, bottom: 16 }),
    press("Read her story", { fill: k.soft, align: "left", bottom: 40 }),
    p("Got a question? Just reply. A real person reads every one.", { size: "s", align: "center", color: k.quiet, top: 28, bottom: 28 }),
  ]),
  starter("offer", "Offer", "One good reason to come today", () => "20% off, until Sunday", "A thank you, for people on this list only.", (k) => [
    logo("center", { bottom: 28 }),
    h("20% off everything", { size: "l", align: "center", color: k.on, fill: k.band, top: 56, bottom: 8 }),
    p("Until midnight on Sunday, and only for people on this list.", { size: "l", align: "center", color: k.on, fill: k.band, top: 0, bottom: 20 }),
    press("Use my 20% off", { align: "center", color: k.on, ink: inkOn(k.on, k.band), fill: k.band, bottom: 60 }),
    p("Your code is <strong>THANKYOU</strong>. Type it in when you pay, or say it at the till.", { align: "center", size: "l", top: 32, bottom: 16 }),
    line({ color: k.line }),
    two(
      [h("What’s included", { size: "s" }), p("Everything we make, everything we do, and gift cards too.", { size: "s" })],
      [h("The small print", { size: "s" }), p("Once each, and not with another offer. Ends Sunday at midnight.", { size: "s" })],
      { bottom: 24 }),
  ]),
  starter("event", "Event", "An invitation: what, when, where", () => "You’re invited, {{first_name|friend}}", "An evening with us. Bring somebody you like.", (k) => [
    logo("left"),
    h("You’re invited", { size: "s", color: k.label, bottom: 4 }),
    h("An evening with us", { size: "l", top: 0 }),
    p("Come and see what we’ve been working on, meet the people behind it, and stay for a drink. Bring somebody you like.", { size: "l", bottom: 24 }),
    two(
      [h("When", { size: "s" }), p("Thursday 14 May<br>6pm to 9pm")],
      [h("Where", { size: "s" }), p("12 High Street, upstairs<br>Step-free by the side door")],
      { fill: k.soft, top: 24, bottom: 24 }),
    press("Save my place", { align: "left", top: 32, bottom: 16 }),
    p("Can’t make it? Reply and we’ll tell you about the next one.", { size: "s", color: k.quiet, bottom: 32 }),
  ]),
  starter("timetable", "New timetable", "New times, side by side", () => "A new timetable, from Monday", "Earlier mornings, later evenings, the same friendly faces.", (k) => [
    logo("left"),
    h("A new timetable, from Monday", { size: "l" }),
    p("You asked for earlier mornings and later evenings, so we’ve made room for both. Here’s a taste.", { size: "l", bottom: 24 }),
    line({ color: k.line }),
    two(
      [h("Weekdays", { size: "s", color: k.label }), p("<p><strong>6.30am</strong> Early start</p><p><strong>12.15pm</strong> Lunch break</p><p><strong>7.45pm</strong> Late finish</p>")],
      [h("Weekends", { size: "s", color: k.label }), p("<p><strong>8am</strong> First in</p><p><strong>10am</strong> For beginners</p><p><strong>4pm</strong> Slow Sunday</p>")]),
    line({ color: k.line }),
    press("See every time", { align: "left", top: 24 }),
    p("Places open on Friday at 9am. The early ones go first.", { size: "s", color: k.quiet, bottom: 32 }),
  ]),
  starter("miss-you", "We miss you", "For people who haven’t been for a while", () => "It’s been a while, {{first_name|friend}}", "Here’s something to come back for.", (k) => [
    logo("center", { top: 40 }),
    h("We’ve missed you", { size: "l", align: "center", top: 24 }),
    p("Hello {{first_name|there}}. It’s been a while, so here’s something to come back for: your next visit is on us.", { size: "l", align: "center", bottom: 16 }),
    press("Claim my free visit", { align: "center", bottom: 48 }),
    h("What you’ve missed", { size: "s", align: "center", fill: k.soft, top: 32, bottom: 4 }),
    p("New times, a warmer welcome and much better coffee.<br>The rest is just as you left it.", { align: "center", fill: k.soft, top: 0, bottom: 32 }),
    p("Not for you any more? No hard feelings. The link below stops these for good.", { size: "s", align: "center", color: k.quiet, top: 24, bottom: 24 }),
  ]),
  starter("announcement", "Announcement", "Big news, said plainly", (k) => `Some news from ${k.name}`, "We’re opening a second home, and you’re the first to know.", (k) => [
    logo("left", { bottom: 24 }),
    h("Some news", { size: "s", color: k.on, fill: k.band, top: 48, bottom: 4 }),
    h("We’re opening a second home", { size: "l", color: k.on, fill: k.band, top: 0, bottom: 48 }),
    p("<p>Hello {{first_name|there}},</p><p>For years people have asked when we’d come a little closer. This spring, we are. The doors open in April, and we wanted you to hear it from us first.</p>", { top: 32 }),
    two(
      [h("What changes", { size: "s" }), p("More room, more times and a shorter walk for many of you.")],
      [h("What doesn’t", { size: "s" }), p("The people, the prices and the way we look after you.")]),
    press("Have a first look", { align: "left" }),
    p(`Thank you for being part of it.<br>Everyone at ${k.name === "us" ? "our place" : escaped(k.name)}`, { bottom: 32 }),
  ]),
  starter("product", "New product", "Show something you’re proud of", () => "New in: made for every day", "We spent a year getting it right.", (k) => [
    logo(),
    h("New in", { size: "s", align: "center", color: k.softLabel, fill: k.soft, top: 48, bottom: 4 }),
    h("Made for every day", { size: "l", align: "center", fill: k.soft, top: 0, bottom: 8 }),
    p("Lighter, tougher and easier to live with. We spent a year getting it right, and we think it shows.", { size: "l", align: "center", fill: k.soft, top: 0, bottom: 20 }),
    press("Have a look, from £45", { align: "center", fill: k.soft, bottom: 52 }),
    two(
      [h("Lighter", { size: "s" }), p("Half the weight of the last one. You’ll feel it by lunchtime.")],
      [h("Tougher", { size: "s" }), p("If it ever breaks, we’ll mend it. No receipt, no questions.")],
      { top: 28, bottom: 28 }),
    p("The first 100 are ready now. After that, it’s a short wait.", { size: "s", align: "center", color: k.quiet, bottom: 28 }),
  ]),
  starter("letter", "Plain letter", "Just words, like an email from a person", () => "A quick note", "It won’t take a minute.", (k) => [
    p(`<p>Hello {{first_name|there}},</p><p>I wanted to write to you myself, rather than send something shiny.</p><p>We’re making a few changes over the next month, and they came from things you told us. If there’s one more you’d like to see, reply to this and tell me. I read every answer.</p><p>Thank you for sticking with us.</p><p>${escaped(k.from)}</p>`, { top: 32, bottom: 32 }),
  ]),
];
function escaped(s: string): string { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
