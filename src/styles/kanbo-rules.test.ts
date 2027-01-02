/* Guards interaction rules in kanbo.css that are easy to regress because
   they only show up in a real browser: keyboard-only reveals, matching
   React's serialised inline styles, and touch-only visibility. */
import { describe, it, expect } from "vitest";

const nodeFs = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (p: string, enc: string) => string };
const { cwd } = (globalThis as unknown as { process: { cwd(): string } }).process;
const css = readFileSync(`${cwd()}/src/styles/kanbo.css`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every top-level (and one-level @media) rule as [selector list, body]. */
function rules(src: string): Array<[string[], string]> {
  const out: Array<[string[], string]> = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push([m[1].replace(/@media[^{]*\{/, "").split(",").map((s) => s.trim()), m[2]]);
  return out;
}
const all = rules(css);
const selectorsSetting = (prop: RegExp) => all.filter(([, body]) => prop.test(body)).flatMap(([sels]) => sels);
/** The body of every `@media …` block (brace-matched, so nested rules come whole). */
function mediaBlocks(src: string): Array<{ query: string; body: string }> {
  const out: Array<{ query: string; body: string }> = [];
  const re = /@media([^{]*)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1, i = re.lastIndex;
    for (; i < src.length && depth; i++) depth += src[i] === "{" ? 1 : src[i] === "}" ? -1 : 0;
    out.push({ query: m[1].trim(), body: src.slice(re.lastIndex, i - 1) });
  }
  return out;
}
const bodyOf = (selector: string) => all.filter(([sels]) => sels.includes(selector)).map(([, body]) => body).join(";");

describe("hover-revealed row actions", () => {
  const reveals = selectorsSetting(/opacity:\s*1/);

  it("never reveal on :focus-within (Chrome focuses a clicked button, leaving delete controls stuck on screen)", () => {
    const leaky = reveals.filter((s) => /focus-within/.test(s) && /(tagchip-del|ksaved-del|Select task)/.test(s));
    expect(leaky).toEqual([]);
  });

  it("reveal for keyboard focus anywhere in the row", () => {
    for (const s of [
      ".tagchip:has(:focus-visible) .tagchip-del",
      ".ksaved-row:has(:focus-visible) .ksaved-del",
      '.task-row:has(button:focus-visible) button[aria-label="Select task"]',
    ]) expect(reveals, s).toContain(s);
  });

  it("keep :has() out of the hover rule's selector list (an unsupported selector drops the whole rule)", () => {
    for (const [sels] of all) {
      if (sels.some((s) => /:hover/.test(s) && /-del\b/.test(s))) expect(sels.join(","), "hover rule").not.toMatch(/:has\(/);
    }
  });

  // (the sidebar's project actions live in Sidebar.tsx; Sidebar.test.tsx guards them)
});

describe("Kanbo's mark beside a team's name", () => {
  it("keeps its own corners: only a team's picture is rounded off", () => {
    const src = readFileSync(`${cwd()}/src/components/Sidebar.tsx`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rounded = [...src.matchAll(/([^{}]*\.ksb-ws-mark[^{}]*)\{([^{}]*)\}/g)].filter((m) => /border-radius/.test(m[2])).flatMap((m) => m[1].split(",").map((s) => s.trim()));
    expect(rounded).toContain(".ksb-ws-mark > img");
    expect(rounded.filter((s) => /\bsvg\b/.test(s))).toEqual([]);
  });
});

describe("rules that match React's inline border:none", () => {
  // Chrome serialises style.border = "none" as longhands in the style
  // attribute ("border-width: medium; border-style: none; …"); a selector
  // looking only for "border: none" never matched there.
  it.each([
    ["borderless icon buttons are transparent in light", /\.btn-icon:is\(/],
    ["borderless inline editors get the rounded offset ring", /:is\(input,\s*textarea\):is\(/],
  ])("%s", (_name, sel) => {
    const hit = all.find(([sels]) => sels.join(",").match(sel) && /\[style\*="border: none"\]/.test(sels.join(",")));
    expect(hit, "rule present").toBeTruthy();
    expect(hit![0].join(",")).toContain('[style*="border-style: none;"]');
  });
});

describe("progress tracks", () => {
  it("--track is declared in both themes and light tracks use it", () => {
    const light = css.match(/:root, \[data-theme="light"\] \{([\s\S]*?)\n\}/)![1];
    const dark = css.match(/\n\[data-theme="dark"\] \{([\s\S]*?)\n\}/)![1];
    for (const block of [light, dark]) expect(block).toMatch(/--track:\s*var\(--fill-2\)/);
    const track = all.find(([sels]) => sels.some((s) => s.includes('background: var(--surface-2); overflow: hidden;')));
    expect(track?.[1]).toMatch(/background:\s*var\(--track\)\s*!important/);
  });
});

describe("kit primitives", () => {
  const KIT = /^\.k(btn|ibtn|kbd|tabs?|meter|glyph|prio|date|dp|aimark|prov|vellum|empty|sheet|pill|pdot|section|toggle|spin)\b/;

  it("an element the kit toggles with [hidden] isn't forced visible by a display rule", () => {
    const hit = all.find(([sels]) => sels.includes(".kprov-list[hidden]"));
    expect(hit?.[1]).toMatch(/display:\s*none/);
  });

  it("switches off every kit animation and transform under reduced motion", () => {
    const block = css.split("@media (prefers-reduced-motion: reduce)").slice(1)
      .map((b) => b.slice(0, b.indexOf("\n}"))).find((b) => b.includes(".kglyph-pop")) ?? "";
    for (const cls of [".kglyph-pop", ".kglyph-draw", ".kspin", ".ksheet", ".kaimark", ".kbtn:active"]) expect(block, cls).toContain(cls);
  });

  it("never blurs what's behind a kit surface (no glass)", () => {
    const blurred = all.filter(([sels, body]) => sels.some((s) => KIT.test(s)) && /backdrop-filter/.test(body)).flatMap(([sels]) => sels);
    expect(blurred).toEqual([]);
  });
});

describe("Paper & Navy", () => {
  it("has no glass: cards and overlays never blur what's behind them", () => {
    for (const sel of [".glass", ".kbackdrop", ".kbackdrop::before"]) {
      const body = bodyOf(sel);
      expect(body, sel).not.toMatch(/backdrop-filter:(?!\s*none)/);
    }
    expect(bodyOf(".glass::before"), "the glass top edge is retired").toBe("");
  });

  it("the backdrop is one static halo: no aurora drift, intro or grain", () => {
    expect(bodyOf(".app-bg")).toMatch(/background:\s*var\(--halo\)/);
    expect(bodyOf(".app-bg")).not.toMatch(/animation/);
    expect(bodyOf(".app-bg::after")).toBe("");
    expect(all.some(([sels, body]) => sels.some((x) => x.includes(".app-bg")) && /animation/.test(body))).toBe(false);
    expect(bodyOf(".app-grid")).toMatch(/display:\s*none/);
  });

  it("section labels are sentence case, never uppercase eyebrows", () => {
    const kicker = bodyOf(".kicker");
    expect(kicker).toMatch(/text-transform:\s*none/);
    expect(kicker).not.toMatch(/uppercase/);
    expect(kicker, "never spaced out").not.toMatch(/letter-spacing:\s*0?\.\d*[1-9]/);
  });

  it("switches off the route change and the completion pop under reduced motion", () => {
    const reduced = mediaBlocks(css).filter((b) => /prefers-reduced-motion:\s*reduce/.test(b.query)).map((b) => b.body).join("\n");
    for (const cls of [".kroute", ".kglyph-pop", ".kcheck-pop", ".kstagger", ".ktoast", ".kland"]) expect(reduced, cls).toContain(cls);
  });

  it("never declares a bare :root inside @media (the token parser would read it as a theme token)", () => {
    for (const { query, body } of mediaBlocks(css)) {
      const bare = rules(body).flatMap(([sels]) => sels).filter((sel) => sel === ":root");
      expect(bare, `@media ${query}`).toEqual([]);
    }
  });

  it("buttons only come in three heights (28 · 32 · 40) and never lift on hover", () => {
    // (the controls themselves: not things inside them such as a button's kbd,
    // nor the invisible 44px touch target drawn on ::before)
    const heights = all.filter(([sels]) => !sels.join(",").includes("::") && sels.some((x) => /^\.(btn|btn-icon|btn-accent|btn-ghost|kbtn|kibtn|kseg)(?![\w-])[^ >]*$/.test(x)))
      .flatMap(([, body]) => [...body.matchAll(/(?:^|;|\s)height:\s*([^;!]+)/g)].map((m) => m[1].trim()));
    expect(heights.length).toBeGreaterThan(0);
    for (const h of heights) expect(["var(--h-sm)", "var(--h-md)", "var(--h-lg)"], h).toContain(h);
    const lifts = all.filter(([sels, body]) => sels.some((x) => /:hover/.test(x)) && /translateY\(-/.test(body)).flatMap(([sels]) => sels);
    expect(lifts).toEqual([]);
  });

  it("a button's label has room for the feet of g, p and y where it hides the end of a long one, and stays where it was", () => {
    const label = bodyOf(".kbtn-label");
    expect(bodyOf(".kbtn")).toMatch(/font:[^;]*13px\/1 /);                                    // a line no taller than its letters
    expect(label).toMatch(/overflow:\s*hidden/); expect(label).toMatch(/padding-block:\s*2px/); expect(label).toMatch(/margin-block:\s*-2px/);
  });

  it("legacy buttons sized by inline padding land on the scale", () => {
    // (an :is() list holds commas, so match on the whole selector text)
    const sm = all.find(([sels]) => { const x = sels.join(","); return x.startsWith(".btn:is(") && x.includes('[style*="padding: 5px"]'); });
    const lg = all.find(([sels]) => { const x = sels.join(","); return x.startsWith(".btn:is(") && x.includes('[style*="padding: 11px"]'); });
    expect(sm?.[1]).toMatch(/height:\s*var\(--h-sm\)/);
    expect(lg?.[1]).toMatch(/height:\s*var\(--h-lg\)/);
  });

  it("menu items fill on hover and keyboard focus themselves, and a danger item stays in the signal colour", () => {
    expect(bodyOf(".kmenu-item:hover:not(:disabled)")).toMatch(/background:\s*var\(--fill-1\)/);
    expect(bodyOf(".kmenu-item:focus-visible")).toMatch(/background:\s*var\(--fill-1\)/);
    const danger = [".kmenu-item[data-tone=\"danger\"]:hover:not(:disabled)", ".kmenu-item[data-tone=\"danger\"]:focus-visible"];
    for (const s of danger) {
      const body = bodyOf(s);
      expect(body, s).toMatch(/background:\s*var\(--signal-tint\)/);
      for (const m of body.matchAll(/(?:^|;|\s)color:\s*([^;]+)/g)) expect(m[1].trim(), s).toBe("var(--signal)");
    }
  });

  it("a bottom sheet let go mid-drag exits on downward from where it was, and dragging never restarts its entrance", () => {
    expect(css).toMatch(/@keyframes ksheetOutDown \{ to \{[^}]*translate: 0 calc\(var\(--drag-y, 0px\)[^}]*\} \}/);
    // switching the animation off while dragging would replay the entrance on release
    expect(bodyOf(".ksheet[data-dragging=\"true\"]")).not.toMatch(/animation/);
  });

  it("docks the task panel at 1280px and wider", () => {
    const wide = mediaBlocks(css).find((b) => /min-width:\s*1280px/.test(b.query));
    expect(wide?.body).toMatch(/\[data-panel="open"\] #main\s*\{[^}]*margin-right:\s*var\(--detail-w\)/);
  });
});

describe("project identity", () => {
  it("covers are static (nothing for reduced motion to stop) with a grain of 4–6% in both themes", () => {
    for (const s of [".kpcover", ".kpcover::before", ".kpcover::after", ".kpcover-wrap"]) expect(bodyOf(s), s).not.toMatch(/animation|transition/);
    const grains = [...css.matchAll(/--spec-cover-grain:\s*([\d.]+)/g)].map((m) => +m[1]);
    expect(grains).toHaveLength(2);
    for (const g of grains) { expect(g).toBeGreaterThanOrEqual(0.04); expect(g).toBeLessThanOrEqual(0.06); }
    expect(bodyOf(".kpcover::before")).toMatch(/opacity:\s*var\(--spec-cover-grain/);
  });

  it("the tile is a square with corners at a quarter of its size, for every size", () => {
    const sizes: Array<[string, number]> = [[".kptile", 20], ...[16, 18, 28, 44, 64].map((n) => [`.kptile[data-size="${n}"]`, n] as [string, number])];
    for (const [sel, n] of sizes) {
      const body = bodyOf(sel);
      expect(body, sel).toMatch(new RegExp(`width:\\s*${n}px`));
      expect(body, sel).toMatch(new RegExp(`border-radius:\\s*${Math.round(n / 4)}px`));
    }
  });

  it("an emoji stands on its own, with no box round it; an initial is white on the project's solid colour", () => {
    const boxed = all.filter(([sels, body]) => sels.some((s) => /\.kptile/.test(s)) && /(?:^|[;\s])(?:background|border|box-shadow|outline)\s*:/.test(body)).flatMap(([sels]) => sels);
    for (const s of boxed) expect(s, s).toMatch(/\[data-glyph="initial"\]|\[data-empty="true"\]/);
    expect(bodyOf('.kptile[data-glyph="initial"]')).toMatch(/background:\s*var\(--p-solid\);\s*color:\s*oklch\(1 0 0\)/);
  });

  it("only an interactive chip washes in the project's tint", () => {
    // (an :is() list holds a comma, so match on the whole selector text)
    const hover = all.find(([sels]) => sels.join(",") === ":is(button,a).kpchip:hover");
    expect(hover?.[1]).toMatch(/background:\s*var\(--p-tint\)/);
    expect(bodyOf(".kpchip")).toMatch(/background:\s*transparent/);
  });
});

describe("forced colours (Windows high contrast)", () => {
  // backgrounds and shadows go there, so what's only drawn with them needs the system's own colours
  const forced = mediaBlocks(css).filter((b) => /forced-colors:\s*active/.test(b.query)).map((b) => b.body).join("\n");
  it.each([
    ["a switch has an edge", /button\[role="switch"\]\s*\{[^}]*border:\s*1px solid ButtonText/],
    ["and a thumb", /button\[role="switch"\] > span\s*\{[^}]*background:\s*ButtonText/],
    ["and says when it's on", /button\[role="switch"\]\[aria-checked="true"\]\s*\{[^}]*background:\s*Highlight/],
    ["a segmented control says which half is chosen", /\.kseg-btn\[data-active="true"\][^{]*\{[^}]*background:\s*Highlight[^}]*color:\s*HighlightText/],
    ["a tab keeps its underline", /\.ktab:is\([^{]*::after\s*\{[^}]*background:\s*Highlight/],
    ["the current page and whatever's pressed or picked are outlined", /\[aria-current\][^{]*\[aria-selected="true"\][^{]*\[aria-pressed="true"\][^{]*\{[^}]*outline:\s*2px solid Highlight/],
  ])("%s", (_what, rule) => { expect(forced).toMatch(rule); });

  it("nothing in it can be seen without forced colours", () => {
    const outside = mediaBlocks(css).filter((b) => /forced-colors/.test(b.query)).reduce((s, b) => s.replace(b.body, ""), css);
    expect(outside).not.toMatch(/\b(Highlight|HighlightText|ButtonText|ButtonFace)\b/);
  });
});

describe("toasts", () => {
  it("sit beside the sidebar on desktop, never over its footer (Focus, the account row, theme, Settings)", () => {
    const desktop = mediaBlocks(css).find((b) => /min-width:\s*800px/.test(b.query) && /\.ktoasts/.test(b.body));
    expect(desktop).toBeDefined();
    expect(desktop!.body).toMatch(/:has\(aside\.ksb\)\s+\.ktoasts\s*\{[^}]*left:\s*calc\(var\(--sidebar-w[^)]*\)\s*\+\s*24px\)/);
    // phones keep theirs above the bottom bar
    const phone = mediaBlocks(css).find((b) => /max-width:\s*799px/.test(b.query) && /\.ktoasts/.test(b.body));
    expect(phone!.body).toMatch(/\.ktoasts\s*\{[^}]*bottom:\s*calc\(72px/);
  });
});

describe("with less motion", () => {
  it("nothing has a transition, not even a very short one (in Safari a menu still counted as hidden as it took the focus, so its keys went to the page)", () => {
    const every = mediaBlocks(css).filter((b) => /prefers-reduced-motion:\s*reduce/.test(b.query)).flatMap((b) => rules(b.body)).filter(([sels]) => sels.includes("*")).map(([, body]) => body).join(";");
    expect(every).toMatch(/transition:\s*none\s*!important/); expect(every).not.toMatch(/transition-duration/);
  });
});
