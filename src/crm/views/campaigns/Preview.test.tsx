/* The email in its frame. A pasted email is somebody else's page: nothing in it may run, ask, send or reach the page around it, wherever it's shown. */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME, type Brand, type ContactsPage, type ContactRow, type Content } from "../../../../supabase/functions/_shared/campaigns/types";
import { CrmError } from "../../data/backend";
import { makeTestCrm } from "../../data/testkit";
import { user } from "../email/testUser";
import { EmailPreview, EmailThumb, frameDoc, PreviewSheet, SANDBOX } from "./Preview";
import { file } from "./testCanva";

const brand = { id: 4, name: "Northwind Studio", fromName: "Ada at Northwind", logoUrl: null, theme: DEFAULT_THEME, company: "Northwind Studio Ltd", companyNo: "", registeredOffice: "", postalAddress: "1 Example Street", privacyUrl: null } as unknown as Brand;
const letter = (html = "<p>Hello {{first_name|there}}</p>"): Content => ({ subject: "For {{first_name|you}}", preview: "A line", design: { v: 1, blocks: [{ id: "a", type: "text", html }] }, html: null });
const pasted = (html: string): Content => ({ subject: "S", preview: "", design: null, html });
const person = (id: number, firstName: string, o: Partial<ContactRow> = {}): ContactRow => ({ id, email: `${firstName.toLowerCase() || "x"}@acme.example`, firstName, lastName: "", company: "", fields: {}, ...o }) as unknown as ContactRow;
const page = (...rows: ContactRow[]): ContactsPage => ({ rows, total: rows.length }) as unknown as ContactsPage;
const frames = () => [...document.querySelectorAll("iframe")];
const inside = (f = frames()[0]) => new DOMParser().parseFromString(f.getAttribute("srcdoc")!, "text/html");
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

/** Everything anybody has tried in an email, and a few things only a browser would think of. */
const HOSTILE = `<!doctype html><html><head><title>x</title><base href="https://bad.example/"><meta http-equiv="refresh" content="0;url=https://bad.example/"><meta http-equiv="Content-Security-Policy" content="script-src *">
<script>parent.steal()</script><script src="https://bad.example/a.js"></script><link rel="stylesheet" href="https://bad.example/a.css"><link rel="preload" as="script" href="https://bad.example/b.js"></head>
<body onload="steal()" background="javascript:steal()"><img src=x onerror=steal()><img src="x" OnErRoR = 'steal()'/><svg><script>steal()</script><animate onbegin=steal() attributeName=x dur=1s /></svg><svg/onload=steal()>
<a href="javascript:steal()">one</a><a href="  jAvA&#x09;script:steal()">two</a><a href="data:text/html,<script>steal()</script>">three</a><a href="vbscript:steal()">four</a>
<iframe src="https://bad.example/"></iframe><iframe srcdoc="<script>steal()</script>"></iframe><object data="https://bad.example/x.swf"></object><embed src="https://bad.example/x">
<form action="https://bad.example/" method="post"><input name="password" type="password" autofocus onfocus=steal()><button formaction="javascript:steal()">Sign in</button></form>
<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=steal()&gt;"></table></mtext></math><noscript><p title="</noscript><img src=x onerror=steal()>"></noscript>
<template><img src=x onerror=steal()></template><video><source onerror=steal()></video><details open ontoggle=steal()>x</details><marquee onstart=steal()>y</marquee><p style="background:url(javascript:steal())">Fine words</p></body></html>`;
const things = (d: Document) => [...d.querySelectorAll("script, iframe, frame, object, embed, form, applet, link, meta[http-equiv=refresh i], base:not([target])")].map((e) => e.outerHTML);
function runs(d: Document): string[] {
  const bad: string[] = [...things(d), ...[...d.querySelectorAll("input, button")].map((e) => e.outerHTML)];
  for (const el of d.querySelectorAll("*")) for (const a of el.attributes) if (/^on/i.test(a.name) || a.name === "srcdoc" || a.name === "formaction" || /^[\s\u0000-\u0020]*(?:javascript|vbscript)\s*:/i.test(a.value.replace(/[\t\n\r]/g, "")) || (a.name === "href" && /^\s*data:/i.test(a.value))) bad.push(`${el.tagName} ${a.name}=${a.value}`);
  return bad;
}

describe("nothing can run", () => {
  it("the frame may open a link in a new tab, and that's all it may do", () => {
    expect(SANDBOX.split(" ").sort()).toEqual(["allow-popups", "allow-popups-to-escape-sandbox"]);
  });
  it("wherever an email is shown: the preview, the little pictures and the big sheet", async () => {
    const { Wrapper, backend } = makeTestCrm();
    vi.spyOn(backend, "mktContacts").mockResolvedValue(page(person(1, "Ada")));
    for (const c of [letter(), pasted(HOSTILE)]) {
      const shown = render(<><EmailPreview content={c} brand={brand} fields={[]} /><EmailPreview content={c} brand={brand} fields={[]} device="phone" /><EmailThumb content={c} brand={brand} fields={[]} width={200} /><EmailThumb content={c} brand={brand} fields={[]} /><PreviewSheet content={c} brand={brand} fields={[]} onClose={() => {}} /></>, { wrapper: Wrapper });
      await screen.findByRole("button", { name: /Shown as Ada/ });
      await waitFor(() => expect(frames()).toHaveLength(5));      // (six for a moment: the sheet's, for nobody and then for Ada)
      for (const f of frames()) {
        // (an iframe with no sandbox attribute at all, or with a source of its own, would be a hole)
        expect(f.getAttribute("sandbox")).toBe(SANDBOX);
        expect(f.getAttribute("sandbox")).not.toMatch(/allow-(?:scripts|same-origin|forms|modals|top-navigation|downloads|pointer-lock|presentation)/);
        expect(f).not.toHaveAttribute("src"); expect(f).not.toHaveAttribute("allow");
        expect(f).toHaveAttribute("referrerpolicy", "no-referrer");
        expect(runs(inside(f))).toEqual([]);
        expect(inside(f).body.textContent).toMatch(c.html ? /Fine words/ : /Hello/);
      }
      shown.unmount();
    }
  });
  it("the frame's own page takes scripts, frames, forms and refreshes out by itself too, should the email ever come to it uncleaned", () => {
    const d = new DOMParser().parseFromString(frameDoc(HOSTILE), "text/html");
    expect(things(d)).toEqual([]);
    expect(d.body.textContent).toContain("Fine words");
  });
  it("the policy comes before anything of the email's, and lets nothing in but pictures and its own styles", () => {
    for (const html of [HOSTILE, "<p>No page round it</p>", "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Strict//EN\" \"x\"><html><head><style>p{}</style></head><body>x</body></html>", ""]) {
      const doc = frameDoc(html), policy = /content="([^"]*)"/.exec(doc)![1];
      expect(doc).toMatch(/^<!doctype[^>]*><meta http-equiv="Content-Security-Policy"/i);
      expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.search(/<(?:html|head|style|p|body)\b/i) === -1 ? Infinity : doc.search(/<(?:html|head|style|p|body)\b/i));
      const rules = Object.fromEntries(policy.split(";").map((r) => { const [k, ...v] = r.trim().split(" "); return [k, v.join(" ")]; }));
      expect(rules).toEqual({ "default-src": "'none'", "img-src": "https: http: data:", "style-src": "'unsafe-inline'", "font-src": "data:", "form-action": "'none'" });
    }
    // a link opens beside Kanbo, not in the frame, whatever the email says about it
    expect(new DOMParser().parseFromString(frameDoc(HOSTILE), "text/html").querySelector("base")!.outerHTML).toBe('<base target="_blank">');
  });
  it("made smaller, the pieces of a tall picture lie over each other, or a line would show between them; as big as it is nothing is moved", () => {
    expect(frameDoc("<p>Hi</p>", true)).toContain("td.k-more>*{position:relative;top:-3px;margin-bottom:-3px!important}"); expect(frameDoc("<p>Hi</p>")).not.toContain("k-more");
  });
  it("a person's own name can't bring anything in with it", () => {
    render(<EmailPreview content={letter()} brand={brand} fields={[]} person={person(1, `<img src=x onerror=steal()>`)} />);
    expect(runs(inside())).toEqual([]);
    expect(inside().body.textContent).toContain("Hello <img src=x onerror=steal()>");
    expect(inside().querySelectorAll("img")).toHaveLength(0);
  });
});

describe("the email", () => {
  it("is this person's, or has the stand-in where nobody's named", async () => {
    const { rerender } = render(<EmailPreview content={letter()} brand={brand} fields={[]} person={person(1, "Ada")} />);
    expect(inside().body.textContent).toContain("Hello Ada");
    rerender(<EmailPreview content={letter()} brand={brand} fields={[]} />);
    expect(inside().body.textContent).toContain("Hello there");
    // and what Kanbo adds to every one is there
    expect(inside().body.textContent).toMatch(/Unsubscribe/);
    await waitFor(() => expect(frames()).toHaveLength(1));
  });
  it("another email comes in a frame of its own, under the one that's there until it's drawn: a frame that's given another page leaves a step in the browser's history, and Back would go through every change they made", async () => {
    const See = ({ html }: { html: string }) => <EmailPreview content={pasted(html)} brand={brand} fields={[]} />, says = () => frames().map((f) => inside(f).querySelector("i")!.textContent), { rerender } = render(<See html="<i>One</i>" />), [first] = frames();
    rerender(<See html="<i>Two</i>" />); expect(says()).toEqual(["Two", "One"]); expect(frames()[1]).toBe(first); expect(screen.getAllByTitle("The email")).toEqual([first]); const [second] = frames();
    // (only the newest waits)
    rerender(<See html="<i>Three</i>" />); expect(says()).toEqual(["Three", "One"]); expect(second.isConnected).toBe(false); const [third] = frames();
    fireEvent.load(third); expect(frames()).toEqual([third]); expect(screen.getByTitle("The email")).toBe(third);
    // a picture in it that takes for ever doesn't keep it away
    rerender(<See html='<i>Four</i><img src="https://pictures.example/slow.png">' />); expect(says()).toEqual(["Four", "Three"]); await waitFor(() => expect(says()).toEqual(["Four"]));
  });
  it("says what it is to somebody who can't see it, and the little one says nothing: its name is beside it", () => {
    render(<><EmailPreview content={letter()} brand={brand} fields={[]} device="phone" title="Spring" /><EmailThumb content={letter()} brand={brand} fields={[]} /></>);
    expect(screen.getByTitle("Spring, as on a phone")).toHaveAttribute("tabindex", "0");
    const small = document.querySelector(".kcm-d-thumb")!;
    expect(small).toHaveAttribute("aria-hidden", "true");
    expect(small.querySelector("iframe")).toHaveAttribute("tabindex", "-1"); expect(small.querySelector("iframe")).toHaveAttribute("scrolling", "no"); expect(screen.getByTitle("Spring, as on a phone")).not.toHaveAttribute("scrolling");
  });
  it("a link that goes nowhere yet can't be pressed or reached: it would open a second Kanbo", () => {
    render(<EmailPreview content={pasted('<p><a href="https://acme.example/a">Real</a> <A class="x" HREF=#top>Up</A> <a style="color:red" href="#">Nowhere</a></p>')} brand={brand} fields={[]} />);
    const all = [...inside().querySelectorAll("a")], dead = all.filter((a) => (a.getAttribute("href") ?? "").startsWith("#"));
    expect(dead.map((a) => a.textContent)).toEqual(expect.arrayContaining(["Unsubscribe", "Choose what you get"]));
    expect(dead.map((a) => a.getAttribute("tabindex"))).toEqual(dead.map(() => "-1"));
    expect(all.find((a) => a.textContent === "Real")!.getAttribute("tabindex")).toBeNull();
    expect(inside().querySelector("style")!.textContent).toContain('a[href^="#"]{pointer-events:none!important}');
  });
  it("a picture brought in with the code is seen in the demo too, where its address leads nowhere", async () => {
    const { backend } = makeTestCrm(), url = await backend.mktUploadPicture(file("mugs.png"), "mugs.png", true); expect(url).toMatch(/^https:/);
    render(<EmailPreview content={pasted(`<p>Mugs</p><img src="${url}" alt="Mugs">`)} brand={brand} fields={[]} />); expect(inside().querySelector("img")!.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
  });
  it("in less room than it needs it's the computer's one made smaller, never the phone's", () => {
    const wide = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(324);
    render(<EmailPreview content={letter()} brand={brand} fields={[]} />);
    expect(frames()[0].style).toMatchObject({ width: "648px", transform: "scale(0.5)", height: "200%" });
    cleanup(); render(<EmailPreview content={letter()} brand={brand} fields={[]} device="phone" />);
    expect(frames()[0].style.transform).toBe("");
    wide.mockReturnValue(1000); cleanup(); render(<EmailPreview content={letter()} brand={brand} fields={[]} />);
    expect(frames()[0].style.transform).toBe("");
  });
  it("fifty little ones don't all get a frame: only those in sight", () => {
    let see: (all: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal("IntersectionObserver", class { constructor(f: typeof see) { see = f; } observe() {} disconnect() {} });
    render(<EmailThumb content={letter()} brand={brand} fields={[]} />);
    act(() => see([{ isIntersecting: false }]));
    expect(frames()).toHaveLength(0);
    act(() => see([{ isIntersecting: true }]));
    expect(frames()).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});

describe("the preview, shown as a real person", () => {
  const open = (rows: ContactRow[] | Error, o: { onClose?(): void } = {}) => {
    const { Wrapper, backend } = makeTestCrm(), ask = vi.spyOn(backend, "mktContacts");
    ask.mockImplementation(async (q) => { if (rows instanceof Error) throw rows; const f = (q as { find?: string }).find?.toLowerCase(); return page(...rows.filter((r) => !f || r.email.includes(f))); });
    render(<PreviewSheet content={letter()} brand={brand} fields={[]} onClose={o.onClose ?? (() => {})} />, { wrapper: Wrapper });
    return ask;
  };
  const says = () => inside().body.textContent;
  it("starts with the first who can get it, then the next and the one before, round and round", async () => {
    const ask = open([person(1, "Ada"), person(2, "Grace"), person(3, "Alan")]);
    await screen.findByRole("button", { name: /Shown as Ada/ });
    // only people this brand may write to
    expect(ask.mock.calls[0][0]).toMatchObject({ show: "can_get", brandId: 4 });
    expect(says()).toContain("Hello Ada"); expect(screen.getByText("For Ada")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "The next person" })); expect(says()).toContain("Hello Grace");
    await user.click(screen.getByRole("button", { name: "The person before" })); await user.click(screen.getByRole("button", { name: "The person before" }));
    expect(says()).toContain("Hello Alan"); expect(screen.getByText("For Alan")).toBeVisible();
  });
  it("finds somebody by name, and says when there's nobody", async () => {
    open([person(1, "Ada"), person(2, "Grace")]);
    await user.click(await screen.findByRole("button", { name: /Shown as Ada/ }));
    const find = await screen.findByPlaceholderText("Find somebody");
    await user.type(find, "grace");
    await waitFor(() => expect(screen.queryByRole("option", { name: /Ada/ })).toBeNull());
    await user.click(await screen.findByRole("option", { name: /Grace/ }));
    await waitFor(() => expect(says()).toContain("Hello Grace"));
    await user.click(screen.getByRole("button", { name: /Shown as Grace/ }));
    await user.type(await screen.findByPlaceholderText("Find somebody"), "nobody");
    expect(await screen.findByText("Nobody by that name can get this.")).toBeVisible();
  });
  it("on a phone or a computer; closes; and is still an email when nobody can get it", async () => {
    const close = vi.fn(); open([], { onClose: close });
    expect(await screen.findByText("Nobody can get this yet, so names are stand-ins.")).toBeVisible();
    expect(says()).toContain("Hello there");
    const dialog = screen.getByRole("dialog", { name: "Preview" });
    expect(dialog.querySelector(".kcm-d-preview")).toHaveAttribute("data-device", "desktop");
    await user.click(within(dialog).getByRole("button", { name: "Phone" }));
    expect(dialog.querySelector(".kcm-d-preview")).toHaveAttribute("data-device", "phone");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(close).toHaveBeenCalled());
  });
  it("when the people don't come, the email does, with the reason and another go", async () => {
    const ask = open(new CrmError("OFFLINE", "Kanbo couldn’t reach the server."));
    const why = await screen.findByRole("alert");
    expect(why).toHaveTextContent("Kanbo couldn’t reach the server.");
    expect(says()).toContain("Hello there");
    ask.mockResolvedValue(page(person(1, "Ada")));
    await user.click(within(why).getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: /Shown as Ada/ });
  });
});
