import { describe, expect, it } from "vitest";
import type { DocBlock } from "../../../data/types";
import { blockText, insertText, mergeBlocks, splitBlock } from "../../../lib/docBlocks";
import { docSig } from "../../../lib/presence";
import { mergeNote, type Words } from "./noteMerge";

const p = (id: string, text: string, more: Partial<DocBlock> = {}): DocBlock => ({ id, type: "p", spans: text ? [{ text }] : [], ...more });
const note = (title: string, ...blocks: DocBlock[]): Words => ({ title, blocks });
const says = (w: Words) => w.blocks.map(blockText);
const ids = { newId: (from: string) => `new-${from}` };

describe("two people in one note", () => {
  it("takes what each changed in different lines, new lines too", () => {
    const base = note("Call", p("a", "One"), p("b", "Two"));
    const r = mergeNote(base, note("Call", p("a", "One, mine"), p("b", "Two"), p("m", "Mine")), note("Call with Tom", p("a", "One"), p("b", "Two, theirs"), p("t", "Theirs")));
    expect(r.title).toBe("Call with Tom");
    expect(says(r)).toEqual(["One, mine", "Two, theirs", "Mine", "Theirs"]);
    expect([r.moved.size, r.shared]).toEqual([0, []]);
  });

  it("keeps both when they wrote at the same place in one line: theirs there, mine under it", () => {
    const r = mergeNote(note("", p("a", "They want a new menu.")), note("", p("a", "They want a new menu. Budget is 40k.")), note("", p("a", "They want a new menu. Decision by Friday, ask for Tom.")), ids);
    expect(r.blocks).toEqual([p("a", "They want a new menu. Decision by Friday, ask for Tom."), p("new-a", "Budget is 40k.")]);
    expect(r.moved.get("a")).toEqual({ to: "new-a", cut: "They want a new menu. ".length });
  });

  it("repeats the start of the line when the words need it", () => {
    const r = mergeNote(note("", p("a", "Price:")), note("", p("a", "Price: 40")), note("", p("a", "Price: 45")), ids);
    expect(says(r)).toEqual(["Price: 45", "Price: 40"]);
    expect(r.moved.get("a")).toEqual({ to: "new-a", cut: 0 });
    expect(says(mergeNote(note("", p("a", "")), note("", p("a", "Mine")), note("", p("a", "Theirs")), ids))).toEqual(["Theirs", "Mine"]);
  });

  it("puts both in the one line when they wrote in different parts of it, never inside one word", () => {
    const base = note("", p("a", "Meeting notes")), r = mergeNote(base, note("", p("a", "Good meeting notes")), note("", p("a", "Meeting notes from Tom")));
    expect([says(r), r.shared, r.moved.size]).toEqual([["Good meeting notes from Tom"], ["a"], 0]);
    expect(says(mergeNote(note("", p("a", "It is 4000k")), note("", p("a", "It is 5000k")), note("", p("a", "It is 4000m")), ids))).toEqual(["It is 4000m", "It is 5000k"]);
  });

  it("ticking a box is no reason to say a line twice", () => {
    const todo = (text: string, checked: boolean): Words => note("", { id: "a", type: "todo", checked, spans: [{ text }] });
    const r = mergeNote(todo("Call Tom", false), todo("Call Tom", true), todo("Call Tom Price", false));
    expect(r.blocks).toEqual([{ id: "a", type: "todo", checked: true, spans: [{ text: "Call Tom Price" }] }]);
    expect(mergeNote(todo("Call Tom", false), todo("Call Tom on Friday", false), todo("Call Tom", true)).blocks).toEqual([{ id: "a", type: "todo", checked: true, spans: [{ text: "Call Tom on Friday" }] }]);
  });

  it("words that are already in the other's line aren't said twice, however they got there", () => {
    const was = note("", p("a", "Hello there friend")), mine = note("", p("a", "Hello there my friend")), theirs = note("", p("a", "Say hello: Hello there my friend"));
    expect(says(mergeNote(was, mine, theirs))).toEqual(["Say hello: Hello there my friend"]);
    expect(says(mergeNote(was, theirs, mine))).toEqual(["Say hello: Hello there my friend"]);
  });

  it("one writes while the other makes a word bold, or a link: both are there", () => {
    const line = (...spans: DocBlock["spans"] & object): Words => note("", { id: "a", type: "p", spans });
    const was = line({ text: "See the plan" }), wrote = line({ text: "See the plan on Friday" }), linked = line({ text: "See the " }, { text: "plan", href: "https://x.com/" });
    const both = [{ text: "See the " }, { text: "plan", href: "https://x.com/" }, { text: " on Friday" }];
    expect(mergeNote(was, wrote, linked).blocks[0].spans).toEqual(both);
    expect(mergeNote(was, linked, wrote).blocks[0].spans).toEqual(both);
  });

  it("two records read the same in what's kept, but naming another one is still a change", () => {
    const at = (n: number, before = "Met ") => note("", { id: "a", type: "p", spans: [{ text: before }, { text: "a record", mention: `crm:/crm/o/people/2b1f6d1e-0000-4000-8000-00000000000${n}` }] });
    expect(mergeNote(at(1), at(2), at(1, "Today I met ")).blocks).toEqual(at(2, "Today I met ").blocks);
    expect(mergeNote(at(1), at(1, "Today I met "), at(2)).blocks).toEqual(at(2, "Today I met ").blocks);
  });

  it("a line one of us took out stays if the other wrote in it", () => {
    const base = note("", p("a", "One"), p("b", "Two"));
    expect(says(mergeNote(base, note("", p("a", "One")), note("", p("a", "One"), p("b", "Two and more"))))).toEqual(["One", "Two and more"]);
    expect(says(mergeNote(base, note("", p("a", "One"), p("b", "Two and more")), note("", p("a", "One"))))).toEqual(["One", "Two and more"]);
    expect(says(mergeNote(base, base, note("", p("a", "One"))))).toEqual(["One"]);
    // cleared, not taken out
    expect(says(mergeNote(base, note("", p("a", "One"), p("b", "Two and more")), note("", p("a", "One"), p("b", ""))))).toEqual(["One", "Two and more"]);
    expect(says(mergeNote(base, note("", p("a", "One"), p("b", "")), note("", p("a", "One"), p("b", "Two and more"))))).toEqual(["One", "Two and more"]);
  });

  it("two names for a note: theirs is the title, mine the first line", () => {
    const r = mergeNote(note("", p("a", "x")), note("Menu ideas", p("a", "x")), note("Call with Tom", p("a", "x")), ids);
    expect([r.title, says(r)]).toEqual(["Call with Tom", ["Menu ideas", "x"]]);
    expect(r.moved.get("title")).toEqual({ to: "new-title", cut: 0 });
    // somebody who didn't touch it has no say
    expect(mergeNote(note("Call with Tom", p("a", "x")), note("Call with Tom", p("a", "x")), note("Call", p("a", "x"))).title).toBe("Call");
    expect(mergeNote(note("Call", p("a", "x")), note("Call with Tom", p("a", "x")), note("", p("a", "x"))).title).toBe("Call with Tom");
  });

  it("a save of mine whose answer got lost isn't somebody else's words", () => {
    const sent = p("a", "One two"), r = mergeNote(note("", p("a", "One")), note("Named", p("a", "One two three")), note("Name", sent), { sent: (id, b) => id === "a" && blockText(b) === "One two", sentTitle: (t) => t === "Name" });
    expect([r.title, says(r), r.moved.size]).toEqual(["Named", ["One two three"], 0]);
    // even one I've taken out since
    expect(says(mergeNote(note("", p("a", "One"), p("b", "Two")), note("", p("b", "Two")), note("", sent, p("b", "Two")), { sent: () => true }))).toEqual(["Two"]);
  });

  it("a picture both of us touched stays, and so do my words", () => {
    const pic = { id: "a", type: "p" as const, spans: [{ text: "plan.png", mention: "crm-file:2b1f6d1e-0000-4000-8000-0000000000f1" }] };
    const r = mergeNote(note("", p("a", "Look:")), note("", p("a", "Look: here")), note("", pic), ids);
    expect(r.blocks).toEqual([pic, p("new-a", "Look: here")]);
  });
});

/* Two (or three) people type, split, join, tick, delete and save at once, over a server that only takes a save made on what it has. */
describe("whatever they do at the same time", () => {
  const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const run = (seed: number, people: number) => {
    const rnd = seeded(seed), pick = <T,>(l: T[]): T => l[Math.floor(rnd() * l.length)]!;
    let version = 1, stored: Words = note("Call", p("a", "They want a new menu."), p("b", "Budget: 40"), p("c", "Ask Tom about dates"));
    let word = 0, made = 0;
    const hands = Array.from({ length: people }, (_, i) => ({ who: "xyz"[i], base: stored, at: 1, now: stored, typed: new Set<string>(), took: new Set<string>() }));
    const take = (h: (typeof hands)[number]) => {
      if (h.at === version) return;
      const r = mergeNote(h.base, h.now, stored, { newId: () => `n${made++}` });
      Object.assign(h, { base: stored, at: version, now: { title: r.title, blocks: r.blocks } });
    };
    const save = (h: (typeof hands)[number]) => {
      for (let i = 0; i < 5; i++) { if (h.at !== version) { take(h); continue; } if (docSig(h.now.title, h.now.blocks) !== docSig(stored.title, stored.blocks)) { stored = h.now; version++; } Object.assign(h, { base: stored, at: version }); return; }
    };
    const lost = new Set<string>();
    for (let step = 0; step < 60; step++) {
      const h = pick(hands), l = h.now.blocks, i = Math.floor(rnd() * l.length), b = l[i]!, d = rnd();
      const put = (...x: DocBlock[]) => { h.now = { ...h.now, blocks: [...l.slice(0, i), ...x, ...l.slice(i + 1)] }; };
      if (d < 0.5) { // types a word, at the end or somewhere between two words
        const w = `${h.who}${word++}`, t = blockText(b), gaps = [t.length, ...[...t.matchAll(/ /g)].map((m) => m.index!)];
        put({ ...b, spans: insertText(b.spans, pick(gaps), ` ${w}`) }); h.typed.add(w);
      } else if (d < 0.6) { const w = `${h.who}${word++}`; h.now = { ...h.now, title: `${h.now.title} ${w}`.trim() }; h.typed.add(w); }
      else if (d < 0.7) { const [x, y] = splitBlock(b, Math.floor(rnd() * (blockText(b).length + 1))); const cut = blockText(b).split(/\s+/).filter((w) => ![...blockText(x).split(/\s+/), ...blockText(y).split(/\s+/)].includes(w)); if (!cut.length) put(x, y.id === b.id ? y : { ...y, id: `n${made++}` }); }
      else if (d < 0.75 && i > 0 && blockText(b)) { const prev = l[i - 1]!; h.now = { ...h.now, blocks: [...l.slice(0, i - 1), mergeBlocks({ ...prev, spans: insertText(prev.spans, blockText(prev).length, " ") }, b), ...l.slice(i + 1)] }; }
      else if (d < 0.8 && l.length > 1) { for (const w of blockText(b).split(/\s+/)) lost.add(w); h.now = { ...h.now, blocks: l.filter((x) => x !== b) }; } // taken out on purpose
      else if (d < 0.93) save(h);
      else take(h);
    }
    for (let i = 0; i < 2; i++) hands.forEach(save);
    hands.forEach(take);
    return { stored, hands, lost };
  };
  it("no word is ever lost, and everyone ends with the same note", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { stored, hands, lost } = run(seed, seed % 3 === 0 ? 3 : 2), all = `${stored.title} ${says(stored).join(" ")}`.split(/\s+/);
      for (const h of hands) {
        expect(docSig(h.now.title, h.now.blocks), `seed ${seed}`).toBe(docSig(stored.title, stored.blocks));
        for (const w of h.typed) if (!lost.has(w)) expect(all, `seed ${seed}, ${w}`).toContain(w);
      }
      expect(new Set(stored.blocks.map((b) => b.id)).size, `seed ${seed}`).toBe(stored.blocks.length);
      expect(stored.blocks.length, `seed ${seed}`).toBeLessThan(60);
    }
  });
});
