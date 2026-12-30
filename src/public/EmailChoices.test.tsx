/* The page a campaign's emails lead to, against the real public door (linkDoor)
   over a small studio kept here: what somebody who wants fewer emails does, and
   what must never happen to them. */
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { linkDoor } from "../../supabase/functions/_shared/campaigns/linkDoor.ts";
import { linkToken } from "../../supabase/functions/_shared/campaigns/links.ts";
import { scrubText } from "../lib/monitoring";
import { after, EmailChoices, type Who } from "./EmailChoices";
import Unsubscribe from "./UnsubscribePage";

const KEY = "northwind-links", CAMPAIGN = 16, ADA = 123;
const BRANDS = [{ id: 1, name: "Northwind Studio", on: true }, { id: 2, name: "Northwind Kids", on: true }, { id: 3, name: "Northwind Clay", on: true }], CLOSED = { id: 9, name: "Northwind Press" };
/** What the database holds: `asked` is every call it had. `away`: it doesn't answer. `blocked`: Amazon itself won't write to them. */
let db: { who: (Omit<Who, "test" | "brand"> & { brand: number; logoUrl?: string | null }) | null; away: boolean; blocked?: boolean; asked: [string, Record<string, unknown>][] };
let hold: Promise<void> | null = null, skipped = 0;
const calls = (fn = "") => db.asked.filter(([f]) => f.includes(fn));
/** Longer than the page ignores a second tap for. */
const aMoment = () => { skipped += 1000; };

async function rpc(fn: string, a: Record<string, unknown>): Promise<unknown> {
  if (hold && fn === "mkt_svc_who") await hold;
  db.asked.push([fn, a]);
  if (db.away) throw new Error("the database is away");
  const w = db.who, own = a.p_campaign === 0;
  if (!w) return null;
  if (fn === "mkt_svc_unsubscribe") {
    const every = a.p_scope === "all" || (!a.p_brand && w.oneCompany);
    db.who = { ...w, stopped: w.stopped || a.p_scope === "all", brands: w.brands.map((b) => (every || b.id === (a.p_brand ?? w.brand) ? { ...b, on: false } : b)) };
  } else if (fn === "mkt_svc_back") db.who = { ...w, brands: w.brands.map((b) => (b.id === (a.p_brand ?? w.brand) ? { ...b, on: !db.blocked } : b)) };
  else {
    const { brand, logoUrl, ...rest } = w, b = w.brands.find((x) => x.id === brand) ?? CLOSED;
    return { ...rest, test: a.p_contact === 0, brand: own ? null : { id: b.id, name: b.name, logoUrl: logoUrl ?? null } };
  }
  return null;
}
const studio = (over: Partial<NonNullable<typeof db.who>> = {}) => { db = { who: { email: "a•••@acme.example", company: "Northwind Studio", brand: 2, brands: BRANDS, oneCompany: true, stopped: false, ...over }, away: false, asked: [] }; };
const alone = (over: Partial<NonNullable<typeof db.who>> = {}) => studio({ brand: 1, brands: BRANDS.slice(0, 1), ...over });

/** The network: our function at the app's own address, and whatever `elsewhere` says about any other. */
let network: ReturnType<typeof vi.fn>;
const flying = new Set<Promise<Response>>();
function connect(elsewhere?: (url: string, init: RequestInit) => Promise<Response>) {
  const door = linkDoor({ appUrl: "https://app.example", keys: async () => ({ link: KEY, events: "e" }), rpc, background: () => {}, sleep: async () => {}, now: Date.now, warn: () => {}, sns: { region: "eu-west-2", fetch } });
  network = vi.fn((url: string, { signal: _, ...init }: RequestInit) => {
    const answer = elsewhere ? elsewhere(url, init) : door(new Request(`https://x.example/campaign-events${url.replace(/^\/e/, "")}`, init as RequestInit)), done = () => { flying.delete(answer); };
    flying.add(answer); answer.then(done, done);
    return answer;
  });
  vi.stubGlobal("fetch", network);
  return door;
}
async function open(contact = ADA, campaign = CAMPAIGN): Promise<string> {
  const token = await linkToken(KEY, campaign, contact);
  render(<EmailChoices token={token} />);
  return token;
}
const heading = () => screen.getByRole("heading", { level: 1 });
const button = (name: string) => screen.getByRole("button", { name });
const theirs = (name: string) => screen.getByRole("switch", { name }) as HTMLButtonElement;
const is = (name: string) => theirs(name).getAttribute("aria-checked") === "true";
const ready = () => screen.findByText(/Kanbo sends these emails for/);
const press = (e: HTMLElement) => { aMoment(); fireEvent.click(e); };

beforeEach(() => {
  studio(); hold = null; skipped = 0;
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + skipped);
  connect();
});
afterEach(async () => {
  cleanup(); vi.useRealTimers();
  // what a page sent as it closed mustn't arrive in the next test. (One that failed may have left something waiting for good)
  await Promise.race([Promise.allSettled(flying), new Promise((r) => setTimeout(r, 1000))]); flying.clear();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
});

describe("opening the link", () => {
  it("says who it's for, and changes nothing: scanners open every link", async () => {
    render(<StrictMode><EmailChoices token={await linkToken(KEY, CAMPAIGN, ADA)} /></StrictMode>);
    await ready();
    expect(heading().textContent).toBe("Stop these emails?");
    expect(screen.getByText("a•••@acme.example").parentElement!.textContent).toBe("a•••@acme.example won’t get any more from Northwind Kids, Northwind Studio or Northwind Clay.");
    expect(new Set(calls().map(([f]) => f))).toEqual(new Set(["mkt_svc_who"]));
    expect(document.title).toBe("Stop these emails? · Northwind Kids");
    expect(document.querySelector('meta[name="robots"]')!.getAttribute("content")).toContain("noindex");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("offers it in the order people want it: these emails, one brand, everything", async () => {
    await open(); await ready();
    expect([...document.querySelectorAll("button")].map((b) => b.textContent || document.querySelector(`label[for="${b.id}"]`)!.textContent)).toEqual(["Stop these emails", "Northwind Kids", "Northwind Studio", "Northwind Clay", "Stop everything"]);
    expect(within(screen.getByRole("region", { name: "Or choose what you get" })).getAllByRole("switch")).toHaveLength(3);
    // every one is reached with Tab, in that order, and says what it does
    for (const b of document.querySelectorAll("button")) expect([b.disabled, b.tabIndex, b.type]).toEqual([false, 0, "button"]);
    expect(button("Stop everything").getAttribute("aria-describedby")).toBe(screen.getByText("Also stops the automatic emails the team at Northwind Studio sends.").id);
  });

  it("shows the brand's logo, and its name when the picture won't load", async () => {
    alone({ logoUrl: "https://files.example/logo.png" }); await open(); await ready();
    const img = screen.getByRole("img", { name: "Northwind Studio" });
    expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");      // the address of this page is their link
    fireEvent.error(img);
    expect(screen.queryByRole("img")).toBeNull();
    expect(document.querySelector(".kunsub-brand")!.textContent).toBe("Northwind Studio");
  });

  it("a link that was cut short asks nobody, and one that was changed is told so", async () => {
    const token = await linkToken(KEY, CAMPAIGN, ADA);
    for (const bad of ["", "x", token.slice(0, -2), `${token}x`, token.replace(/-/g, " ")]) {
      const { unmount } = render(<EmailChoices token={bad} />);
      expect(heading().textContent).toBe("This link doesn’t work");
      expect(screen.queryByRole("button")).toBeNull();
      unmount();
    }
    expect(network).not.toHaveBeenCalled();
    render(<EmailChoices token={token.replace(/^\w+-\w+/, `${CAMPAIGN.toString(36)}-${(ADA + 1).toString(36)}`)} />);
    await waitFor(() => expect(heading().textContent).toBe("This link doesn’t work"));
    expect(calls()).toEqual([]);
    expect(document.body.textContent).not.toMatch(/Northwind|acme/);
  });

  it("somebody who's been forgotten: there's nothing to stop, and nothing says who they were", async () => {
    db.who = null; await open();
    await waitFor(() => expect(heading().textContent).toBe("There’s nothing to stop"));
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).not.toMatch(/Northwind|acme/);
  });

  it("somebody who'd already said no is told so, with a way back", async () => {
    studio({ brands: BRANDS.map((b) => ({ ...b, on: false })) }); await open(); await ready();
    expect(heading().textContent).toBe("You’re unsubscribed");
    expect(screen.queryByRole("button", { name: "Stop these emails" })).toBeNull();
    expect(screen.getByRole("region", { name: "Changed your mind?" })).toBeTruthy();
  });
});

describe("stopping", () => {
  it("one press stops every brand of one company, and says so where a screen reader is", async () => {
    await open(); await ready();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(document.activeElement).toBe(heading());
    expect(document.getElementById(heading().getAttribute("aria-describedby")!)!.textContent).toBe("a•••@acme.example won’t get any more of these. One that’s already on its way may still arrive.");
    expect(BRANDS.map((b) => is(b.name))).toEqual([false, false, false]);
    expect(db.who!.brands.some((b) => b.on)).toBe(false);
    expect(document.title).toBe("You’re unsubscribed · Northwind Kids");
  });

  it("works before we know who it's for: nobody waits for a name to say no", async () => {
    let go!: () => void; hold = new Promise((r) => { go = r; });
    await open();
    expect(screen.queryByText(/Northwind/)).toBeNull();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(calls("unsubscribe")).toHaveLength(1));
    expect(button("Stopping…").getAttribute("aria-busy")).toBe("true");
    go(); hold = null;
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
  });

  it("an answer from before they pressed, that comes last, brings nothing back", async () => {
    let go!: () => void; const late = new Promise<void>((r) => { go = r; }), door = connect();
    connect(async (url, init) => { const res = await door(new Request(`https://x.example${url}`, init)); if (url.endsWith("who")) await late; return res; });
    await open();
    await waitFor(() => expect(calls("who")).toHaveLength(1));
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    await act(async () => { go(); await new Promise((r) => setTimeout(r, 20)); });
    expect(BRANDS.map((b) => is(b.name))).toEqual([false, false, false]);
  });

  it("and when the details never come", async () => {
    connect(async (url) => (url.endsWith("choose") ? Response.json({ ok: true }) : Response.json({ error: "UNAVAILABLE" }, { status: 503 })));
    await open();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("only this brand: its switch, saved at once, and the others stay", async () => {
    await open(); await ready();
    press(theirs("Northwind Kids"));
    expect(is("Northwind Kids")).toBe(false);                    // before it's saved
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved. Northwind Kids won’t email you any more."));
    expect(calls("unsubscribe").map(([, a]) => a.p_brand)).toEqual([2]);
    expect(db.who!.brands.map((b) => b.on)).toEqual([true, false, true]);
    expect(heading().textContent).toBe("Your choices are saved");
    fireEvent.click(button("Stop the others too"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(db.who!.brands.some((b) => b.on)).toBe(false);
  });

  it("everything: the team's own automatic emails too, and there's nothing left to offer", async () => {
    await open(); await ready();
    press(button("Stop everything"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(calls("unsubscribe")[0][1]).toMatchObject({ p_scope: "all" });
    expect(document.getElementById("kunsub-what")!.textContent).toContain("won’t get any more automatic emails from Northwind Studio or its team");
    expect(screen.queryByRole("button", { name: "Stop everything" })).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  it("separate companies: the others aren't shown, and aren't stopped", async () => {
    studio({ oneCompany: false, company: "Acme Group" }); await open(); await ready();
    expect(document.body.textContent).not.toMatch(/Northwind (Studio|Clay)/);
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(db.who!.brands.map((b) => b.on)).toEqual([true, false, true]);
  });

  it("the brand that wrote has closed since: they can still say no to it, and to the others", async () => {
    studio({ brand: CLOSED.id }); await open(); await ready();
    expect(document.getElementById("kunsub-what")!.textContent).toBe("a•••@acme.example won’t get any more from Northwind Press, or from the 3 others below.");
    expect(BRANDS.map((b) => is(b.name))).toEqual([true, true, true]); expect(screen.queryByText("This email came from them")).toBeNull();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(calls("unsubscribe")[0][1]).toMatchObject({ p_campaign: CAMPAIGN, p_brand: null });
    expect(BRANDS.map((b) => is(b.name))).toEqual([false, false, false]);
    // with nobody else to choose, or somebody else's company: the question is still asked, and nothing's offered that isn't there
    for (const over of [{ brands: [] }, { oneCompany: false }]) {
      cleanup(); studio({ brand: CLOSED.id, ...over }); await open(); await ready();
      expect([heading().textContent, document.getElementById("kunsub-what")!.textContent]).toEqual(["Stop these emails?", "a•••@acme.example won’t get any more from Northwind Press."]);
      fireEvent.click(button("Stop these emails"));
      await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
      expect([screen.queryByRole("switch"), screen.queryByRole("button", { name: "Get these emails again" })]).toEqual([null, null]);
    }
  });

  it("the switches wait for each other, so the last word is theirs, and closing the page loses none of them", async () => {
    let go!: () => void; const slow = new Promise<void>((r) => { go = r; }), door = connect();
    connect(async (url, init) => { if (url.endsWith("choose")) await slow; return door(new Request(`https://x.example${url}`, init)); });
    await open(); await ready();
    press(theirs("Northwind Kids")); press(theirs("Northwind Kids")); press(theirs("Northwind Clay"));
    expect([is("Northwind Kids"), is("Northwind Clay")]).toEqual([true, false]);
    const sent = () => network.mock.calls.filter(([u]) => String(u).endsWith("choose")).map(([, i]) => { const { m: _, ...c } = JSON.parse(String((i as RequestInit).body)); return c; });
    await waitFor(() => expect(sent()).toEqual([{ do: "brand", brand: 2 }]));
    window.dispatchEvent(new Event("pagehide"));
    expect(sent()).toEqual([{ do: "brand", brand: 2 }, { do: "back", brand: 2 }, { do: "brand", brand: 3 }]);
    expect(network.mock.calls.every(([u, i]) => !String(u).endsWith("choose") || (i as RequestInit).keepalive)).toBe(true);
    go();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved. Northwind Clay won’t email you any more."));
    expect(sent()).toHaveLength(3);                              // and none of them twice
    expect([is("Northwind Kids"), is("Northwind Clay")]).toEqual([true, false]);
  });
});

describe("a way back", () => {
  it("each brand's own switch, when there are several", async () => {
    await open(); await ready();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    press(theirs("Northwind Clay"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved. Northwind Clay will email you again."));
    expect(calls("back").map(([, a]) => a)).toEqual([{ p_campaign: CAMPAIGN, p_contact: ADA, p_brand: 3 }]);
    expect(heading().textContent).toBe("Your choices are saved");
    expect(screen.queryByRole("button", { name: /^Stop these|^Stop the others/ })).toBeNull();        // it doesn't ask again
  });

  it("one press, when there's one", async () => {
    alone(); await open(); await ready();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    press(button("Get these emails again"));
    await waitFor(() => expect(heading().textContent).toBe("You’re back on the list"));
    expect(document.activeElement).toBe(heading());
    expect(db.who!.brands[0].on).toBe(true);
    press(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
  });

  it("after stopping everything it's only what they switch on: the team's own emails stay off, and the page says so", async () => {
    alone(); await open(); await ready();
    press(button("Stop everything"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    press(button("Get these emails again"));
    await waitFor(() => expect(heading().textContent).toBe("You’re back on the list"));
    expect(document.getElementById("kunsub-what")!.textContent).toBe("a•••@acme.example will get emails from Northwind Studio again. The team’s own automatic emails stay off.");
  });

  it("never says yes for an address that can't be written to: Amazon keeps its own list", async () => {
    const no = "This address can’t be sent emails at the moment, so nothing has changed. Reply to one you’ve had and ask the team to look into it.";
    studio({ brands: BRANDS.map((b) => ({ ...b, on: false })) }); db.blocked = true;
    await open(); await ready();
    press(theirs("Northwind Clay"));
    expect((await screen.findByRole("alert")).textContent).toBe(no);
    expect([is("Northwind Clay"), screen.getByRole("status").textContent, heading().textContent]).toEqual([false, "", "You’re unsubscribed"]);
    cleanup();
    alone({ brands: [{ ...BRANDS[0], on: false }] }); db.blocked = true;
    await open(); await ready();
    press(button("Get these emails again"));
    expect((await screen.findByRole("alert")).textContent).toBe(no);
    expect(heading().textContent).toBe("You’re unsubscribed");
  });

  // somebody who taps three times because nothing seemed to happen
  it("never by accident: a tap that was meant for Stop lands on nothing else", async () => {
    alone(); await open(); await ready();
    const stop = button("Stop these emails");
    fireEvent.click(stop); fireEvent.click(stop); fireEvent.click(stop); press(button("Stop everything"));
    const again = await screen.findByRole("button", { name: "Get these emails again" });
    fireEvent.click(again); fireEvent.click(button("Stop everything"));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(calls().map(([f]) => f).filter((f) => f !== "mkt_svc_who")).toEqual(["mkt_svc_unsubscribe"]);
    expect(heading().textContent).toBe("You’re unsubscribed");
  });
});

describe("a test email's link", () => {
  it("says it's a test, shows every step, and changes nothing", async () => {
    await open(0); await ready();
    expect(screen.getByText("This link is from a test email. Everything works, and nothing changes.")).toBeTruthy();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    press(theirs("Northwind Clay"));
    await waitFor(() => expect(is("Northwind Clay")).toBe(true));
    expect(is("Northwind Kids")).toBe(false);
    expect(new Set(calls().map(([f]) => f))).toEqual(new Set(["mkt_svc_who"]));
  });
});

describe("somebody's own link, from the team", () => {
  it("is a list of what they get", async () => {
    await open(ADA, 0); await ready();
    expect(heading().textContent).toBe("Choose what you get");
    expect(screen.queryByRole("button", { name: /these emails/ })).toBeNull();
    expect(screen.queryByText("This email came from them")).toBeNull();
    for (const b of BRANDS) press(theirs(b.name));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    await waitFor(() => expect(db.who!.brands.some((b) => b.on)).toBe(false));
    expect(calls("unsubscribe").map(([, a]) => [a.p_campaign, a.p_brand])).toEqual([[0, 1], [0, 2], [0, 3]]);
  });

  it("with one brand it's the same question, about that brand", async () => {
    alone(); await open(ADA, 0); await ready();
    expect(heading().textContent).toBe("Stop these emails?");
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(calls("unsubscribe")[0][1]).toMatchObject({ p_campaign: 0, p_brand: 1 });
  });
});

describe("when it doesn't go through", () => {
  it("never says it did: it says what to do, and the same button tries again", async () => {
    await open(); await ready();
    db.away = true;
    fireEvent.click(button("Stop these emails"));
    expect((await screen.findByRole("alert")).textContent).toContain("you’ll still get them for now");
    expect(heading().textContent).toBe("Stop these emails?");
    db.away = false;
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a switch goes back to how things are", async () => {
    await open(); await ready();
    db.away = true;
    press(theirs("Northwind Kids"));
    expect(is("Northwind Kids")).toBe(false);
    expect((await screen.findByRole("alert")).textContent).toBe("That didn’t save. Try again in a moment.");
    expect(is("Northwind Kids")).toBe(true);
    expect(screen.queryByText(/^Saved/)).toBeNull();
  });

  it("offline, it says so", async () => {
    await open(); await ready();
    connect(async () => { throw new TypeError("Failed to fetch"); });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent.click(button("Stop these emails"));
    expect((await screen.findByRole("alert")).textContent).toContain("You’re offline");
    expect(heading().textContent).toBe("Stop these emails?");
  });

  it("the details come by themselves once they can", async () => {
    const real = window.setTimeout, brand = () => document.querySelector(".kunsub-brand")!;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // signatures are worked out for real, and take as long as they take
    const until = async (is: () => boolean) => { for (let i = 0; i < 2000 && !is(); i++) await act(async () => { await new Promise((r) => real(r, 1)); }); expect(is()).toBe(true); };
    db.away = true;
    render(<EmailChoices token={await linkToken(KEY, CAMPAIGN, ADA)} />);
    await until(() => !!brand().querySelector("svg"));            // Kanbo's own mark: we've stopped waiting for theirs
    expect(button("Stop these emails")).toBeTruthy();
    expect(screen.queryByText(/Northwind/)).toBeNull();
    db.away = false;
    act(() => { vi.advanceTimersByTime(3000); });
    await until(() => brand().textContent === "Northwind Kids");
  });

  it("somebody's own link says when it can't show their choices, and tries when they ask", async () => {
    db.away = true; await open(ADA, 0);
    expect((await screen.findByRole("alert")).textContent).toContain("can’t be shown just now");
    db.away = false;
    fireEvent.click(button("Try again"));
    await ready();
    expect(screen.getAllByRole("switch")).toHaveLength(3);
  });
});

describe("where it asks", () => {
  const HTML = () => new Response("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html" } });
  it("the app's own address, with nothing that needs leave from another site; the function's own when something else answers there", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://db.test/");
    const door = connect(), at: string[] = [];
    connect(async (url, init) => { at.push(url); return url.startsWith("/") ? HTML() : door(new Request(url, init)); });
    const token = await open(); await ready();
    expect(at).toEqual(["/e/who", "https://db.test/functions/v1/campaign-events/who"]);
    const init = network.mock.calls[0][1] as RequestInit;
    expect(init.headers).toBeUndefined();
    expect([init.method, init.credentials, JSON.parse(String(init.body))]).toEqual(["POST", "omit", { m: token }]);
    connect(); studio();
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
    expect(network.mock.calls.map(([u]) => u)).toEqual(["/e/choose"]);         // it answered, so nobody else is asked
  });

  it("a real page that nothing of ours answers never shows the demo's example", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://db.test");
    connect(async () => HTML());
    await open(ADA, 0);
    expect((await screen.findByRole("alert")).textContent).toContain("can’t be shown just now");
    expect(document.body.textContent).not.toContain("Northwind");
  });

  it("the demo has nobody to unsubscribe, so it shows an example", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    connect(async () => new Response("", { status: 404 }));
    await open(); await ready();
    expect(screen.getAllByRole("switch")).toHaveLength(2);
    fireEvent.click(button("Stop these emails"));
    await waitFor(() => expect(heading().textContent).toBe("You’re unsubscribed"));
  });

  it("but a real page never pretends: something else answering isn't a yes", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    await open(); await ready();
    for (const other of [async () => HTML(), async () => Response.json({ message: "ok" }), async () => new Response("", { status: 404 }), async () => { throw new TypeError("Failed to fetch"); }]) {
      connect(other);
      fireEvent.click(button("Stop these emails"));
      await screen.findByRole("alert");
      expect(heading().textContent).toBe("Stop these emails?");
    }
    vi.stubEnv("VITE_SUPABASE_URL", "https://db.test");
    connect(async () => HTML());
    fireEvent.click(button("Stop these emails"));
    await screen.findByRole("alert");
    expect(heading().textContent).toBe("Stop these emails?");
  });
});

describe("/unsubscribe picks the page of whichever link they pressed", () => {
  const at = (search: string) => { window.history.replaceState(null, "", `/unsubscribe${search}`); return render(<Unsubscribe />); };
  afterEach(() => { window.history.replaceState(null, "", "/"); });
  it("a campaign's is this one; the CRM's own is as it was, whatever else is in the address", async () => {
    at(`?m=${await linkToken(KEY, CAMPAIGN, ADA)}`); await ready(); cleanup();
    network.mockClear();
    for (const search of ["?t=abc.def", "?t=abc.def&m=1-2-3"]) { at(search); expect(button("Unsubscribe")).toBeTruthy(); cleanup(); }
    for (const search of ["", "?m=", "?m=nope"]) { at(search); expect(heading().textContent).toMatch(/^This link doesn['’]t work$/); cleanup(); }
    expect(network).not.toHaveBeenCalled();
  });
});

describe("their link", () => {
  it("opens their choices for anybody who has it, so no error report carries it", async () => {
    const token = await linkToken(KEY, CAMPAIGN, ADA);
    for (const text of [`https://www.kanbo.co.uk/unsubscribe?m=${token}`, JSON.stringify({ request: { url: `/unsubscribe?m=${token}&utm_source=x` } })]) expect(scrubText(text)).not.toContain(token);
  });
});

describe("on anybody's phone", () => {
  // (nothing lays a page out here, so these read its stylesheet)
  const read = async (p: string) => { const fs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync: (p: string, enc: string) => string }; return readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, ""); };
  it("it scrolls by itself: the page under it never does, so on a small one Stop everything couldn't be reached", async () => {
    expect(await read("src/styles/kanbo.css")).toMatch(/\nbody \{[^}]*overflow: hidden/);
    expect((await read("src/public/unsubscribe.css")).match(/\.kunsub \{[^}]*\}/)![0]).toMatch(/height: 100%; overflow-y: auto;/);
  });
  it("an old one's browser can't read the app's colours, so every one the page uses is there in a form it can, light and dark", async () => {
    const app = await read("src/styles/kanbo.css"), [page, old] = (await read("src/public/unsubscribe.css")).split("@supports not (color: oklch(0 0 0))");
    const rules = [page, ...app.match(/[^{}]*(\.kbtn\[data-variant="(primary|secondary)"\]|\.ktoggle)[^{}]*\{[^}]*\}/g)!].join("\n"), [light, dark] = old!.split('[data-theme="dark"] .kunsub {');
    // (a shadow it can't draw is only a shadow; the darker accent is for a colour the owner chose, and nobody chose one here)
    const used = [...new Set([...rules.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!))].filter((v) => !/^--(e\d|font|accent-strong$)/.test(v) && new RegExp(`\\n\\s*(--[^\\n]*; *)?${v}: [^;]*(oklch\\(|color-mix\\(|var\\(--)`).test(app));
    expect(used).toEqual(expect.arrayContaining(["--accent-fill", "--on-accent", "--control-border", "--ink", "--surface"]));
    expect(used.filter((v) => !light!.includes(` ${v}: `))).toEqual([]);
    expect(used.filter((v) => !dark!.includes(` ${v}: `))).toEqual(["--on-accent"]);   // the same in both
    expect(page).not.toMatch(/oklch|color-mix/); expect(old).not.toMatch(/: (oklch|color-mix)/);
  });
});

describe("how things stand after a choice", () => {
  const w: Who = { test: false, email: null, company: "Northwind", brand: { id: 2, name: "Kids", logoUrl: null }, brands: BRANDS, oneCompany: true, stopped: false };
  const on = (x: Who) => x.brands.map((b) => b.on);
  it("agrees with the database about one company, separate brands, everything and coming back", () => {
    expect(on(after(w, { do: "brand" }))).toEqual([false, false, false]);
    expect(on(after({ ...w, oneCompany: false }, { do: "brand" }))).toEqual([true, false, true]);
    expect(on(after(w, { do: "brand", brand: 3 }))).toEqual([true, true, false]);
    const none = after(w, { do: "all" });
    expect([on(none), none.stopped]).toEqual([[false, false, false], true]);
    // (a yes to one brand is that; the team's own emails stay off)
    expect([on(after(none, { do: "back", brand: 1 })), after(none, { do: "back", brand: 1 }).stopped]).toEqual([[true, false, false], true]);
  });
});
