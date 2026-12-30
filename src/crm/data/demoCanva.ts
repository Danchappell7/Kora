/* ============================================================
   KANBO CRM demo — a pretend Canva: the designs of a made-up studio,
   found, exported and fetched as somebody's own are on the live site
   (_shared/campaigns/canva.ts). An email comes as a ZIP built the way
   Canva builds one, a picture as a PNG for each page. Nothing leaves
   the page: the pictures are files of the site (public/crm-demo).
   ============================================================ */
import type { CanvaDesign, CanvaKind } from "../../../supabase/functions/_shared/campaigns/types";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { fold } from "../../../supabase/functions/_shared/crm/values";
import { zip } from "../lib/xlsx";
import { CrmError } from "./backend";
import { pictureName } from "./campaignPicture";
import type { Campaigns } from "./campaigns";
import { newId, type Space } from "./demoState";
import { cantReach } from "./remoteRows";

const DAY = 86_400_000;
/** One design has been changed in Canva by the time somebody comes back to it: this long after it was fetched. */
const CHANGED_AFTER = 4_000;

/* ------------------------------ the emails ------------------------------ */
/* Built the way Canva builds one: words straight in a cell that shows every space (so nothing may ever stand between two tags), pictures without a word for what they show, each button once more for Outlook, and "#" where nobody has said where it goes. */
const SITE = "https://northwind-studio.example", GREEN = "#1f5f54", CLAY = "#a4502f", INK = "#26312f", SAND = "#f1ede4", GREY = "#6d7472";
const SANS = "font-family:Helvetica, Arial, sans-serif", SERIF = "font-family:Georgia, 'Times New Roman', serif", VML = "urn:schemas-microsoft-com:vml", OFFICE = "urn:schemas-microsoft-com:office";
const table = (rows: string, style = "width:100%") => `<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="${style}"><tbody>${rows}</tbody></table>`;
const cell = (inside: string, pad: string, as = "side") => `<tr><td align="center"${as && ` class="${as}"`} style="vertical-align:top;padding:${pad}">${inside}</td></tr>`;
const words = (t: string, style = "", as = "side") => `<tr><td dir="ltr"${as && ` class="${as}"`} style="color:${INK};${SANS};font-size:17px;line-height:27px;text-align:center;white-space:pre-wrap;padding:0px 56px 26px;${style}">${t}<br></td></tr>`;
const title = (t: string, style: string, as = "side") => words(t, `color:${GREEN};${SERIF};${style}`, as), headline = (t: string) => title(t, "font-size:40px;line-height:46px;padding-bottom:14px", "side big");
/** `pieces`: Canva cuts words up wherever somebody once stopped typing. */
const link = (to: string, ...pieces: string[]) => `<a href="${to}" target="_blank" rel="noopener nofollow" style="color:${GREY};text-decoration:inherit">${pieces.map((x) => `<span style="text-decoration:underline;white-space:pre-wrap">${x}</span>`).join("")}</a>`;
const button = (t: string, to: string, back = GREEN, ink = "#ffffff") => `<!--[if mso]><v:roundrect xmlns:v="${VML}" xmlns:w="${OFFICE}:word" href="${to}" style="height:50px;width:${64 + t.length * 9}px;v-text-anchor:middle;" arcsize="50%" stroke="false" fillcolor="${back}"><w:anchorlock/><v:textbox inset="0px,0px,0px,0px"><center style="color:${ink};font-family:sans-serif;font-size:16px;font-weight:700">${t}</center></v:textbox></v:roundrect><![endif]--><!--[if !mso]><!-->${table(`<tr><td bgcolor="${back}" style="background-color:${back};border-radius:26px"><a href="${to}" target="_blank" rel="noopener"${to === "#" ? ' ses:no-track=""' : ""} style="display:block;padding:15px 32px;${SANS};font-size:16px;line-height:20px;font-weight:700;color:${ink};text-decoration:none;text-align:center"><span style="word-break:break-word;color:${ink}">${t}</span></a></td></tr>`, "border-collapse:separate;border-spacing:0")}<!--<![endif]-->`;
const picture = (file: string, wide: number, tall: number) => `<img src="images/${file}" width="${wide}" height="${tall}" style="display:block;width:${wide}px;height:auto;max-width:100%">`;
const across = (file: string, tall: number) => cell(picture(file, 600, tall), "0px 0px 34px", "");
/** Words on a coloured ground with a picture behind them, which Outlook has to be told in its own way. */
const band = (back: string, rows: string) => `<tr><td align="center" bgcolor="${back}" style="background-color:${back};background-image:url('images/waves.png');background-position:center;background-size:cover;padding:46px 0px"><!--[if mso]><v:rect xmlns:v="${VML}" fill="true" stroke="false" style="width:600px"><v:fill type="frame" src="images/waves.png" color="${back}"/><v:textbox inset="0,0,0,0" style="mso-fit-shape-to-text:true"><![endif]-->${table(rows)}<!--[if mso]></v:textbox></v:rect><![endif]--></td></tr>`;
const halves = (...two: [string, string][]) => cell(table(`<tr>${two.map(([head, t]) => `<td width="47%" class="half" style="width:47%;box-sizing:border-box;vertical-align:top">${table(title(head, "font-size:24px;line-height:28px;text-align:left;padding:0px 0px 8px", "") + words(t, "text-align:left;padding:0px 0px 24px", ""))}</td>`).join('<td width="32" class="gap" style="width:32px;font-size:0">&nbsp;</td>')}</tr>`, "width:100%;table-layout:fixed"), "40px 56px 14px");
const SMALL = `color:${GREY};font-size:12px;line-height:20px;`;
/** One page of a design as an email of its own. The design's number is in it, every picture is named in the head too, and there are three style sheets, one of them kept from Outlook. */
const email = (id: string, rows: string) => `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd"><html xmlns:v="${VML}" xmlns:o="${OFFICE}:office"><head><meta name="viewport" content="width=device-width, initial-scale=1.0">${[...new Set(rows.match(/images\/[\w-]+\.png/g))].map((p) => `<link rel="preload" as="image" href="${p}">`).join("")}<meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><meta name="format-detection" content="telephone=no, date=no, address=no, email=no"><meta name="keywords" content="${id}, BAFexample01"><style>body{margin:0;padding:0}@media (max-width:599px){.page{width:100%!important;min-width:0!important}}</style><!--[if mso]><xml>
  <o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings>
</xml><![endif]--><!--[if !mso]><!--><style>@media (max-width:450px){
.half{display:block!important;width:100%!important}
.gap{display:none!important}
}</style><!--<![endif]--><style>@media(max-width:550px){.big{font-size:32px!important;line-height:38px!important}.side{padding-left:24px!important;padding-right:24px!important}}</style></head><body style="width:100%;background-color:${SAND};margin:0;padding:0"><table width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="${SAND}" style="background-color:${SAND}"><tbody><tr><td><!--[if mso]><center><table align="center" border="0" cellpadding="0" cellspacing="0" width="600"><tbody><tr><td><![endif]--><table align="center" width="600" border="0" cellpadding="0" cellspacing="0" role="presentation" class="page" style="max-width:600px;margin:0 auto;background-color:#ffffff;width:600px;min-width:600px"><tbody>${rows}</tbody></table><!--[if mso]></td></tr></tbody></table></center><![endif]--></td></tr></tbody></table></body></html>`;
/** What's in every one of theirs. At the bottom they've left what Canva puts there as an example, and it makes a link to telephone of any long number. */
const whole = (rows: string) => words(link("{{ view_in_browser }}", "View in browser"), `${SMALL}padding-top:14px;padding-bottom:0px`) + cell(picture("logo.png", 176, 48), "18px 56px 26px") + rows
  + `<tr><td bgcolor="${SAND}" style="background-color:${SAND};padding:30px 0px 8px">${table(words(`Northwind Studio<br>123 Anywhere St., Any City, ST 12345<br>Company Number: <a href="tel:00000000" target="_blank" rel="noopener noreferrer" style="color:${GREY};text-decoration:none">00000000</a><br>${link("{{ unsubscribe }}", "Unsubscribe")}<span style="white-space:pre-wrap"> or </span>${link("{{ update_preferences }}", "c", "hoose what you get")}`, SMALL))}</td></tr>`;

/** By its design: the rows of a page of it. */
const EMAILS: Record<string, (page: number, newer: boolean) => string> = {
  news: (_page, newer) => across("morning.png", 310) + headline(newer ? "January, at your own pace" : "A gentler January") + words("Nobody needs a new you. Come when it suits you, do as much as you like, and stay for tea. Here’s what’s new this month.") + cell(button("See the timetable", `${SITE}/timetable`), "0px 56px 44px")
    + band(newer ? CLAY : GREEN, title("Your first week is free", "color:#ffffff;font-size:32px;line-height:37px;padding-bottom:14px") + words("Bring somebody who has never been. They come free too.", "color:#ffffff;padding-bottom:18px") + cell(button("Book your free week", "#", "#ffffff", newer ? CLAY : GREEN), "0px 56px"))
    + (newer ? across("tea.png", 364) + title("Tea’s on us, all month", "font-size:28px;line-height:32px;padding-bottom:10px") + words("After every evening class, in all four studios.", "padding-bottom:4px") : cell(picture("canva-offer.png", 600, 600), "0px", ""))
    + halves(["Before work", "Flow at 06:30, Monday to Friday. Fifty minutes, and showers after."], ["After dark", "Slow stretch at 20:15 on Tuesdays and Thursdays. Blankets and low lights."]),
  welcome: (page) => (page === 1
    ? across("tea.png", 364) + headline("Come in, the kettle’s on") + words("You’re a member now. Wear something you can move in, bring water, and come ten minutes early the first time.") + cell(button("Find your first class", `${SITE}/timetable`), "0px 56px 44px")
    // (its last picture is taller than Outlook takes)
    : across("morning.png", 310) + headline("How was your first week?") + words("Too hard, too easy, or just right? Tell us how it felt, and we’ll find you the class to try next.") + cell(button("Tell us how it went", "#", CLAY), "0px 56px 48px") + title("Or go slow", "font-size:28px;line-height:32px;padding-bottom:18px") + cell(picture("canva-stretch.png", 400, 711), "0px 56px 48px")),
};

/* ------------------------------ the designs ------------------------------ */
interface Sample { title: string; kind: CanvaKind; pages: number | null; /** its picture, public/crm-demo/canva-….png, with its page's number after it when it has several */ look: string; days: number }
const SAMPLES: Sample[] = [
  { title: "January news", kind: "email", pages: 1, look: "news", days: 0.1 },
  { title: "New year offer", kind: "picture", pages: 1, look: "offer", days: 1 },
  { title: "Bring a friend", kind: "picture", pages: 1, look: "friend", days: 2.2 },
  { title: "Open weekend poster", kind: "picture", pages: 3, look: "open", days: 4 },
  { title: "Welcome, in two emails", kind: "email", pages: 2, look: "welcome", days: 6.1 },
  { title: "Slow stretch story", kind: "picture", pages: 1, look: "stretch", days: 8 },
  { title: "Members’ evening", kind: "picture", pages: 4, look: "evening", days: 11 },
  { title: "What to say on the phone", kind: "no", pages: null, look: "doc", days: 13 },
  { title: "Winter evenings at Northwind Clay: mugs, supper and a slow stretch by candlelight, every Thursday until the clocks change (the one for the door, second try)", kind: "picture", pages: 1, look: "winter", days: 16 },
  { title: "Our prices from April", kind: "email", pages: 1, look: "prices", days: 19 },
  { title: "Leaflet for the front desk", kind: "picture", pages: 1, look: "", days: 23 },
];
const WEEK = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long" });

interface Job { by: Id; design: Design; pages: number[]; small: boolean; newer: boolean; asked: number }
interface Design extends Sample { id: string; at: number }
interface Canva { designs: Design[]; on: Set<Id>; jobs: Map<string, Job>; /** design → when a file of it was first fetched */ taken: Map<string, number> }
const canvas = new WeakMap<Space, Canva>();
/** Theirs, as old as they are when somebody first looks: nothing gets newer by itself. */
function canvaOf(s: Space, now: number): Canva {
  let c = canvas.get(s);
  if (!c) {
    const monday = now - (((new Date(now).getUTCDay() + 6) % 7) + 21) * DAY;
    const weeks = Array.from({ length: 46 }, (_, i): Sample => ({ title: `Timetable, week of ${WEEK.format(monday - i * 7 * DAY)}`, kind: "picture", pages: 1, look: "timetable", days: (now - monday) / DAY + i * 7 + 3 }));
    canvas.set(s, c = { designs: [...SAMPLES, ...weeks].map((x, i) => ({ ...x, id: `DAFexample${String(i + 1).padStart(2, "0")}`, at: now - x.days * DAY })), on: new Set(), jobs: new Map(), taken: new Map() });
  }
  return c;
}
const site = async (name: string): Promise<Uint8Array> => {
  const res = await fetch(`/crm-demo/${name}`).catch(() => null);
  if (!res?.ok) throw cantReach();
  return new Uint8Array(await res.arrayBuffer());
};
/** As Canva packs it: the code, its words once more without any, and the pictures, each called after what's in it. */
async function bundle(id: string, rows: string): Promise<Uint8Array> {
  let html = email(id, whole(rows));
  const text = html.replace(/<head>.*?<\/head>|<!--.*?-->/gs, "").replace(/<br>|<\/td>/g, "\n").replace(/<[^>]*>|&nbsp;/g, "").replace(/\s*\n\s*/g, "\n").trim(), pictures: { name: string; data: Uint8Array }[] = [];
  for (const file of new Set(Array.from(html.matchAll(/images\/([\w-]+\.png)/g), (m) => m[1]))) {
    const data = await site(file), name = `images/${(await pictureName(new Blob([data as BlobPart]))).replace(/-/g, "")}.png`;
    html = html.split(`images/${file}`).join(name); pictures.push({ name, data });
  }
  return zip([{ name: "email.html", data: html }, { name: "email.txt", data: text }, ...pictures]);
}

// (the words are the server's own)
const invalid = (m: string) => new CrmError("CRM_INVALID", m), gone = () => new CrmError("CRM_NOT_FOUND", "That file isn’t there any more. Try again.");

/** `asked`: whoever may write campaigns here, else the reason why not · `leaving`: whoever's in the workspace */
export function demoCanva({ asked, leaving, clock }: { asked(): { s: Space }; leaving(): { s: Space }; clock(): Date }): Pick<Campaigns, "mktCanva" | "mktCanvaStart" | "mktCanvaFinish" | "mktCanvaDesigns" | "mktCanvaDesign" | "mktCanvaExport" | "mktCanvaFile" | "mktCanvaLeave"> {
  const mine = () => { const { s } = asked(), now = clock().getTime(); return { me: s.me, now, c: canvaOf(s, now) }; };
  const on = () => { const m = mine(); if (!m.c.on.has(m.me.id)) throw invalid("Connect Canva first."); return m; };
  const find = (c: Canva, id: string): Design => { const d = c.designs.find((x) => x.id === id); if (!d) throw new CrmError("CRM_NOT_FOUND", "That design isn’t in Canva any more."); return d; };
  const newer = (c: Canva, d: Design, now: number) => d.look === "news" && now - (c.taken.get(d.id) ?? now) > CHANGED_AFTER;
  const design = (c: Canva, d: Design, now: number): CanvaDesign => {
    const v2 = newer(c, d, now);
    return { id: d.id, title: d.title, kind: d.kind, pages: d.pages, look: d.look ? `/crm-demo/${fileOf(d, 1, v2)}` : null, changedAt: new Date(v2 ? c.taken.get(d.id)! + CHANGED_AFTER : d.at).toISOString() };
  };
  const fileOf = (d: Design, page: number, v2 = false): string => `canva-${d.look || "open-3"}${v2 ? "-2" : d.kind === "picture" && d.pages! > 1 ? `-${page}` : ""}.png`;
  const jobOf = (c: Canva, me: Id, id: string): Job => { const j = c.jobs.get(id); if (j?.by !== me) throw gone(); return j; };
  const ready = (j: Job) => j.asked >= (j.small ? 1 : 2);

  return {
    async mktCanva() { const { me, c } = mine(), connected = c.on.has(me.id); return { ready: true, connected, name: connected ? me.name : null }; },
    async mktCanvaStart() { const { me, c } = mine(); c.on.add(me.id); return null; },
    async mktCanvaFinish() { mine(); throw invalid("This link has expired. Connect Canva again."); },
    async mktCanvaDesigns({ find: words = "", after = null }) {
      const { c, now } = on(), want = fold(words).split(/\s+/).filter(Boolean), from = Number(after) || 0;
      const rows = c.designs.map((d) => design(c, d, now)).filter((d) => { const t = fold(d.title); return want.every((w) => t.includes(w)); }).sort((a, b) => (a.changedAt < b.changedAt ? 1 : -1));
      return { rows: rows.slice(from, from + 50), next: rows.length > from + 50 ? String(from + 50) : null };
    },
    async mktCanvaDesign(id) { const { c, now } = on(); return design(c, find(c, id), now); },
    async mktCanvaExport(ask) {
      const { me, c, now } = on();
      if ("job" in ask) {
        const j = jobOf(c, me.id, ask.job);
        j.asked++;
        // (Canva says so once it has begun)
        if (j.design.look === "prices") throw new CrmError("CRM_RULE", "Your Canva team has to approve this design first. Ask for that in Canva, then try again.");
        return { job: ask.job, ready: ready(j), kind: j.design.kind as "email" | "picture", files: ready(j) ? j.pages.length : 0, ...(j.small && ready(j) ? { looks: j.pages.map((p) => `/crm-demo/${fileOf(j.design, p)}`) } : {}) };
      }
      const d = find(c, ask.design), job = newId(), small = !!ask.small, all = Array.from({ length: d.pages ?? 0 }, (_, i) => i + 1), pages = all.filter((p) => ask.pages.includes(p));
      if (d.kind === "no") throw invalid("Canva can’t turn this one into an email or a picture.");
      if (d.kind === "email" && !small && new Set(ask.pages).size !== 1) throw invalid("Choose one page. Each page is an email of its own.");
      if (!pages.length || ask.pages.some((p) => !all.includes(p))) throw invalid("That page isn’t in the design any more. Choose again.");
      // (small pictures are only to choose by: an email has none, and then there are still the numbers)
      if (small && d.kind === "email") return { job: "", ready: true, kind: null, files: 0, looks: [] };
      c.jobs.set(job, { by: me.id, design: d, pages, small, newer: newer(c, d, now), asked: 0 });
      return { job, ready: false, kind: d.kind, files: 0 };
    },
    async mktCanvaFile(job, n) {
      const { me, c, now } = on(), j = jobOf(c, me.id, job), page = j.pages[n];
      if (!ready(j) || page === undefined) throw gone();
      const data = j.design.kind === "email" ? await bundle(j.design.id, EMAILS[j.design.look](page, j.newer)) : await site(fileOf(j.design, page));
      if (!c.taken.has(j.design.id)) c.taken.set(j.design.id, now);
      return new Blob([data as BlobPart], { type: "application/octet-stream" });
    },
    async mktCanvaLeave() { const { s } = leaving(); canvas.get(s)?.on.delete(s.me.id); },
  };
}
