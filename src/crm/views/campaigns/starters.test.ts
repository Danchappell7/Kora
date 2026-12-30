/* The emails people start from: real words, in the brand's own colours, that can always be read, and that send nobody anywhere by themselves. */
import { describe, expect, it } from "vitest";
import { checkContent } from "../../../../supabase/functions/_shared/campaigns/checks";
import { previewEmail } from "../../../../supabase/functions/_shared/campaigns/email";
import { contrast } from "../../../../supabase/functions/_shared/campaigns/render";
import { DEFAULT_THEME, type Block, type Brand, type Content, type Theme } from "../../../../supabase/functions/_shared/campaigns/types";
import { mailHtmlText } from "../../../../supabase/functions/_shared/crm/mailHtml";
import { allOf, lookOf } from "./blocks";
import { STARTERS } from "./starters";

const brand = (theme: Partial<Theme> = {}, o: Partial<Brand> = {}): Brand => ({ id: 1, name: "Northwind Studio", fromName: "Ada at Northwind", logoUrl: null, theme: { ...DEFAULT_THEME, ...theme }, company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "", postalAddress: "1 Example Street, Exampletown", privacyUrl: null, ...o }) as Brand;
/** Brands whose colours fight: too pale, too dark, the same as the paper, a dark email. */
const HARD: [string, Partial<Theme>][] = [["ours", {}], ["yellow", { accent: "#facc15" }], ["white", { accent: "#ffffff" }], ["nearly the paper", { accent: "#fafafa", paper: "#ffffff" }], ["a dark email", { accent: "#ffb703", ink: "#f5f5f5", back: "#0b0b0c", paper: "#18181b" }], ["dark on dark", { accent: "#1f2937", ink: "#e5e7eb", paper: "#111827", back: "#000000" }], ["red on pink", { accent: "#e11d48", paper: "#ffe4e6", ink: "#881337" }]];
const wordsOf = (c: Content) => [c.subject, c.preview, ...allOf(c.design!).map((b) => (b.type === "heading" ? b.text : b.type === "button" ? b.label : b.type === "text" ? mailHtmlText(b.html) : ""))].filter(Boolean);

/** What each says that's made up, and that nobody may notice is still there. */
const MADE_UP: Record<string, string[]> = { newsletter: ["Late opening every Thursday"], offer: ["THANKYOU"], event: ["Thursday 14 May", "12 High Street, upstairs"], timetable: ["Places open on Friday at 9am"], announcement: ["The doors open in April"], product: ["from £45", "The first 100 are ready now"] };

describe("eight emails to start from", () => {
  it("are the eight that were promised, each a new one every time", () => {
    expect(STARTERS.map((s) => s.id)).toEqual(["newsletter", "offer", "event", "timetable", "miss-you", "announcement", "product", "letter"]);
    const ids = STARTERS.flatMap((s) => [s.content(brand()), s.content(brand())]).flatMap((c) => allOf(c.design!).map((b) => b.id));
    expect(new Set(ids).size).toBe(ids.length);
  });
  for (const s of STARTERS) describe(s.name, () => {
    it("has only its links left to do, and the few facts that are made up: that's all the checks find", () => {
      const c = s.content(brand()), found = checkContent({ content: c, look: lookOf(brand()), fields: [] }), links = found.filter((p) => /doesn’t go anywhere yet/.test(p.message)), rest = found.filter((p) => !links.includes(p));
      expect(rest.map((p) => p.message)).toEqual((MADE_UP[s.id] ?? []).map((x) => `“${x}” came with the ready-made email. Put your own there, or leave it if it’s right.`)); for (const p of rest) expect(p).toMatchObject({ level: "warn", part: "design", blockId: expect.any(String) });
      expect(links.length).toBe(allOf(c.design!).filter((b) => b.type === "button").length);
    });
    it("reads like a person wrote it: short lines, curly quotes, nothing shouted, no dashes for pauses", () => {
      const all = wordsOf(s.content(brand()));
      for (const w of all) { expect(w).not.toMatch(/[!'"]|—|–| {2,}|\blorem\b|\b[A-Z]{12,}\b/); expect(w.length).toBeLessThan(520); }
      expect(s.content(brand()).subject.length).toBeLessThan(60);
      expect(s.content(brand()).preview).toMatch(/\S.{10,}/);
      // a name always has a word to stand in for it
      for (const f of all.join(" ").match(/\{\{[^}]*\}\}/g) ?? []) expect(f).toMatch(/^\{\{first_name\|[a-z]+\}\}$/);
    });
    it("can be read in any brand's colours", () => {
      for (const [name, theme] of HARD) {
        const b = brand(theme), c = s.content(b), paper = b.theme.paper;
        const see = (x: Block, behind: string) => {
          const on = x.fill ?? behind;
          if (x.type === "columns") { [...x.left, ...x.right].forEach((y) => see(y, on)); return; }
          if (x.type === "heading" || x.type === "text") { if (x.color) expect(contrast(x.color, on), `${name}: ${wordsOf({ ...c, subject: "", preview: "", design: { v: 1, blocks: [x] } })}`).toBeGreaterThanOrEqual(4.5); }
          if (x.type === "button" && x.color && x.ink) expect(contrast(x.ink, x.color), `${name}: ${x.label}`).toBeGreaterThanOrEqual(4.5);
        };
        c.design!.blocks.forEach((x) => see(x, paper));
        expect(checkContent({ content: c, look: lookOf(b), fields: [] }).filter((p) => /hard to read/i.test(p.message)), name).toEqual([]);
      }
    });
  });
  it("say whose they are, however the brand spells it, and look as if they are", () => {
    const b = brand({ accent: "#0f766e" }, { name: `Fish & <b>Chips</b>`, fromName: "" });
    const whole = STARTERS.map((s) => previewEmail({ content: s.content(b), look: lookOf(b), fields: [] }, null).html);
    for (const html of whole) { expect(html).toContain("Fish &amp; &lt;b&gt;Chips&lt;/b&gt;"); expect(html).not.toContain("<b>Chips"); }
    expect(whole.filter((h) => /#0f766e/i.test(h)).length).toBeGreaterThanOrEqual(7);
    for (const s of STARTERS) expect(() => previewEmail({ content: s.content(null), look: lookOf(null), fields: [] }, null)).not.toThrow();
  });
});
