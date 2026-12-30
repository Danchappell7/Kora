/* The demo's Campaigns: the promises it shares with the real thing (campaignsSuite.ts), its example, and a sending that's acted out. */
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewEmail } from "../../../supabase/functions/_shared/campaigns/email";
import { pictureKind, shown } from "./campaignPicture";
import { describeSending } from "./campaignsSendingSuite";
import { describeCampaigns, type CampaignSubject } from "./campaignsSuite";
import { createDemoBackend, type DemoBackend, type DemoOptions } from "./demoBackend";
import { campaignsState, demoRecords, freeze, happens, workCampaigns, type Act } from "./demoCampaigns";
import { servePictures } from "./demoPictures.testkit";
import { wave3State } from "./demoWave3";
import { remoteCampaigns, SENDING_NOT_READY } from "./remoteCampaigns";

const WS = "ws-foundrise";
const subject = (o: DemoOptions): CampaignSubject => {
  const opts: DemoOptions = { quiet: true, ...o }, backend = createDemoBackend(opts);
  backend.bootSync(WS);
  const s = backend.space, st = campaignsState(s);
  return {
    backend, workspaceId: WS, mate: s.members.find((m) => m.id !== s.me.id && m.role === "member")!.id,
    seenBy: async (user, read) => { const me = s.me; s.me = s.members.find((m) => m.id === user)!; try { return await read(backend); } finally { s.me = me; } },
    campaigns: {
      on: async () => { delete opts.campaigns; }, off: async () => { opts.campaigns = false; },
      domain: async (domain) => { const id = Math.max(0, ...st.domains.keys()) + 1; st.ids.domain = id; st.domains.set(id, { id, domain, state: "ready", records: demoRecords(domain, () => "found"), checkedAt: null, createdAt: new Date().toISOString(), perDay: 100_000 }); return id; },
      schedule: async (id, sendAt, expected) => { const k = st.campaigns.get(id)!; freeze(st, k); Object.assign(k.c, { status: "scheduled", sendAt, stopAt: new Date(Date.parse(sendAt) + 86_400_000).toISOString(), expected, scheduledBy: s.me.id }); k.links = ["https://northwind.example/a", "https://northwind.example/b"].map((url) => ({ url, offAt: null })); st.log.push({ at: new Date().toISOString(), what: "scheduled", by: s.me.id, contactId: null, brandId: null, campaignId: id }); },
      leaves: async (id, most) => { const k = st.campaigns.get(id)!, now = new Date(); k.c.sendAt = now.toISOString(); workCampaigns(s, now, most); for (const x of k.sends.values()) x.next = []; },
      did: async (id, contact, what, link) => { const k = st.campaigns.get(id)!, act: Record<typeof what, Act["what"]> = { opened: "open", clicked: "click", dead: "dead", refused: "refused", no: "no", complaint: "complaint" }; happens(s, st, k, k.sends.get(contact)!, { at: Date.now(), what: act[what], n: link }); },
      bounced: async (email) => { s.unsubscribes.add(email); wave3State(s).optOuts.set(email, { email, at: new Date().toISOString(), reason: "bounce", by: null }); },
      // (a moment of its own: which came first is what's asked about)
      yes: async (contact, brand) => { const tick = () => new Promise((r) => setTimeout(r, 2)); await tick(); const c = st.contacts.get(contact)!, at = new Date().toISOString(), out = wave3State(s).optOuts; c.consents.set(brand, { status: "subscribed", how: "page", agreedAt: at, at, sourceId: null }); if (c.state !== "blocked") c.state = "ok"; if (out.get(c.email)?.reason === "bounce") { out.delete(c.email); s.unsubscribes.delete(c.email); } await tick(); },
      log: async () => st.log.map(({ what, by }) => ({ what, by })),
      seen: async (contact, x) => { const c = st.contacts.get(contact)!; if (x.opened) c.lastOpenAt = x.opened; if (x.clicked) c.lastClickAt = x.clicked; if (x.added) c.createdAt = x.added; },
    },
  };
};
describeCampaigns("demo, a new workspace", () => subject({ data: "empty" }));
afterEach(() => { vi.unstubAllGlobals(); });
describeSending("demo, a new workspace", async () => {
  await servePictures(); let t = Date.now(); const { seenBy, campaigns, mate, ...at } = subject({ data: "empty", now: () => new Date(t) }), backend = at.backend as DemoBackend, domainId = await campaigns.domain("news.northwind.example"), nobody = backend.space.members.find((m) => m.role === "member" && m.id !== mate)!.id;
  await backend.mktSaveBrand(null, { name: "Northwind Studio", fromName: "Northwind Studio", domainId, fromEmail: "hello@news.northwind.example", company: "Northwind Studio Ltd", companyNo: "01234567", registeredOffice: "1 Mill Lane, Leeds", postalAddress: "1 Mill Lane, Leeds", noneSaidNo: true });
  await backend.mktSavePeople({ writers: [mate], senders: [], oneCompany: true });
  const dead = new Set<string>(), st = campaignsState(backend.space), back = () => { for (const k of st.campaigns.values()) for (const x of k.sends.values()) if (x.status === "sent" && dead.has(st.contacts.get(x.contactId)!.email)) happens(backend.space, st, k, x, { at: t, what: "dead" }); };
  return { backend, workspaceId: WS, seenBy, writer: mate, nobody, now: () => t, pass: async (ms) => { t += ms; await backend.tick(); back(); }, published: () => { /* the demo's web person is quick */ }, dies: (email) => { dead.add(email); }, saysYes: () => { throw new Error("The demo sends nobody anywhere."); } };
});


/* ------------------------------ the example ------------------------------ */
const open = async (o: DemoOptions = {}) => { const b = createDemoBackend({ quiet: true, ...o }); await b.boot(WS); return b; };
const HOUR = 3_600_000, DAY = 24 * HOUR;

describe("the example", () => {
  it("has something of everything a screen has to draw", async () => {
    const b = await open(), s = await b.mktSetup(), all = await b.mktCampaigns(), shown = async (show: "can_get" | "said_no" | "never_said" | "cant_reach", brandId: number | null = null) => (await b.mktContacts({ show, brandId })).total!;
    expect(s.brands.map((x) => x.name)).toEqual(["Northwind Studio", "Northwind Clay"]);
    expect(s.brands.map((x) => x.noesIn)).toEqual([true, false]);
    expect(s.domains.map((d) => d.state)).toEqual(["ready", "waiting"]);
    expect(new Set(s.domains[1]!.records.map((r) => r.state))).toEqual(new Set(["found", "missing", "wrong"]));
    expect(s.domains[1]!.records.find((r) => r.state === "wrong")!.found).toBeTruthy();
    expect(s.fields.map((f) => [f.key, f.type])).toEqual([["city", "text"], ["joined", "date"], ["visits", "number"], ["member", "checkbox"]]);
    expect(s.audiences.map((a) => a.kind)).toEqual(["rules", "rules", "list"]);
    expect(new Set(s.sources.map((x) => x.kind))).toEqual(new Set(["file", "door", "hand"]));
    expect(new Set(s.sources.map((x) => x.means))).toEqual(new Set(["people", "said_no", "seen"]));
    expect(s.contacts).toBe(412);
    expect([s.writers.length, s.senders.length]).toEqual([1, 1]);
    expect(all.map((c) => c.status)).toEqual(["draft", "draft", "scheduled", "paused", "sent", "sent", "sent"]);
    expect(all.find((c) => c.status === "paused")!.pausedWhy).toBe("BOUNCES");
    expect(await b.mktCampaigns({ kind: "template" })).toHaveLength(1);
    expect((await b.mktCampaign(all[0]!.id)).design!.blocks.length).toBeGreaterThan(6);
    for (const show of ["can_get", "said_no", "never_said", "cant_reach"] as const) expect([show, (await shown(show)) > 5]).toEqual([show, true]);
    const states = new Set((await b.mktExportContacts("all", null)).map((c) => c.state));
    expect(states).toEqual(new Set(["ok", "bounced", "blocked"]));
    expect((await Promise.all(s.audiences.map((a) => b.mktContacts({ audience: a.id })))).every((x) => x.total! > 5)).toBe(true);
  });

  // built at an awkward moment, it still has to add up: just after midnight, the first of a month, the hour the clocks change, a leap day
  it.each(["2026-12-29T21:44:00Z", "2027-01-01T00:01:00Z", "2027-03-28T01:30:00Z", "2026-10-25T00:30:00Z", "2028-02-29T08:59:00Z", "2027-06-01T04:00:00Z"])("adds up, and nothing in it hasn’t happened yet: %s", async (when) => {
    const now = new Date(when), b = await open({ now: () => now }), s = await b.mktSetup(), rows = await b.mktExportContacts("all", null), st = campaignsState(b.space);
    const past = (at: string | null) => at === null || (Number.isFinite(Date.parse(at)) && Date.parse(at) <= now.getTime());
    for (const c of rows) expect([c.email, past(c.createdAt), past(c.lastSentAt), past(c.lastOpenAt), past(c.lastClickAt), c.createdAt <= (c.lastSentAt ?? "9"), String(c.attrs.joined) <= now.toISOString().slice(0, 10)]).toEqual([c.email, true, true, true, true, true, true]);
    expect(st.log.every((l) => past(l.at))).toBe(true);
    expect([...st.sources.values()].every((x) => past(x.createdAt) && past(x.lastAt))).toBe(true);
    for (const x of s.sources) if (x.kind === "file") expect([x.name, x.rowsDone, (x.counts.added ?? 0) + (x.counts.updated ?? 0) + (x.counts.notAnAddressOrTwice ?? 0)]).toEqual([x.name, x.rowsTotal, x.rowsTotal]);
    expect(s.sources.map((x) => x.createdAt)).toEqual([...s.sources.map((x) => x.createdAt)].sort().reverse());
    for (const c of await b.mktCampaigns()) {
      const r = await b.mktReport(c.id), t = r.totals; expect(c.audience).toEqual(r.campaign.audience);
      expect([c.name, past(c.createdAt), past(c.startedAt), past(c.finishedAt), c.createdAt <= (c.startedAt ?? "9")]).toEqual([c.name, true, true, true, true]);
      if (c.status === "scheduled") { expect(Date.parse(c.sendAt!)).toBeGreaterThan(now.getTime() + DAY); expect((await b.mktCount(c.brandId!, r.campaign.audience)).get).toBe(c.expected); }
      if (!c.totals) continue;
      expect([c.name, t.queued + t.sending + t.sent + t.skipped + t.failed + t.unsure]).toEqual([c.name, t.people]);
      expect([c.name, t.opened <= t.sent, t.clicked <= t.opened, t.opens >= t.opened, t.clicks >= t.clicked]).toEqual([c.name, true, true, true, true]);
      expect([c.name, r.links.reduce((n, l) => n + l.clicks, 0)]).toEqual([c.name, t.clicks]);
      const { ok, ...left } = (await b.mktCampaign(c.id)).counts, all = (x: object) => Object.values(x).reduce((n: number, y: number) => n + y, 0);
      expect([c.name, ok, all(r.out)]).toEqual([c.name, t.people, all(left) + t.skipped]);
      const inHours = r.hours.reduce((n, h) => n + h.opened, 0);
      expect([c.name, inHours <= t.opened, inHours > t.opened * 0.75]).toEqual([c.name, true, true]);
    }
    expect(s.month.waiting).toBe((await b.mktCampaigns()).reduce((n, c) => n + (c.status === "scheduled" ? c.expected! : c.totals?.queued ?? 0), 0));
  });

  it("shares nothing with another that's open, nor one of its campaigns with the next", async () => {
    const designs = (x: DemoBackend) => [...campaignsState(x.space).campaigns.values()].flatMap((k) => (k.c.design ? [k.c.design] : [])), one = designs(await open()), other = designs(await open());
    expect(one).toEqual(other); expect(one.length).toBeGreaterThan(5); expect(new Set([...one, ...other, ...[...one, ...other].flatMap((d) => d.blocks)]).size).toBe(2 * (one.length + one.reduce((n, d) => n + d.blocks.length, 0)));
  });
  it("is the same every time it's opened, and names nobody real: every address, link and domain is an example’s", async () => {
    const now = () => new Date("2026-12-29T12:00:00Z"), read = async () => { const b = await open({ now }), ids = (await b.mktCampaigns()).map((c) => c.id); return JSON.stringify([await b.mktSetup(), await b.mktExportContacts("all", null), await Promise.all(ids.map((id) => b.mktReport(id))), await b.mktCampaign(3), await Promise.all(ids.map((id) => b.mktCampaign(id)))]); };
    const one = await read(); expect(await read()).toBe(one);
    const text = decodeURIComponent(one.replace(/%(?![0-9a-f]{2})/gi, "")), hosts = [...text.matchAll(/(?:@|https?:\/\/)([a-z0-9.-]+\.[a-z]{2,})/gi)].map((m) => m[1]!.toLowerCase());
    expect(hosts.length).toBeGreaterThan(400);
    // (demo.localhost: this computer, where the pictures are)
    expect([...new Set(hosts)].filter((h) => !/(^|\.)example$/.test(h) && h !== "demo.localhost")).toEqual([]);
  });
});

/* ------------------------------ switched off, and who you are ------------------------------ */
describe("who the demo says you are", () => {
  it("is on for an admin, off when it’s told to be, and otherwise what it's told", async () => {
    expect((await (await open()).boot(WS)).campaigns).toBe(true);
    const off = await open({ campaigns: false });
    expect((await off.boot(WS)).campaigns).toBe(false);
    for (const call of [() => off.mktSetup(), () => off.mktCampaigns(), () => off.mktSaveCampaign(null, { name: "x" }, null)]) await expect(call()).rejects.toMatchObject({ code: "CRM_FORBIDDEN", message: "Campaigns isn’t switched on here." });
    await off.mktPump(); expect(campaignsState(off.space).campaigns.size).toBe(8);
    for (const can of ["write", "send"] as const) expect((await (await open({ campaigns: can })).mktSetup()).can).toBe(can);
    await expect((await open({ campaigns: "write" })).mktStop(6, "draft")).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });
    await expect((await open({ campaigns: "send" })).mktStop(5, "go")).rejects.toMatchObject({ code: "CRM_FORBIDDEN" });     // (it stopped by itself)
    expect(await (await open({ campaigns: "send" })).mktStop(6, "draft")).toBe("draft");
  });
  it("without the edge functions everything but sending still works, and sending says what’s wrong", async () => {
    const b = await open({ functions: false });
    await b.mktSaveCampaign(8, { subject: "Changed" }, null);
    for (const call of [() => b.mktCheck(8), () => b.mktTest(8, ["ada@acme.example"], null), () => b.mktSchedule({ id: 8, basedOn: "", sendAt: null, stopAt: null, expected: 1 }), () => b.mktAddDomain("news.acme.example"), () => b.mktPreferencesLink(1), () => b.mktCanva(), () => b.mktCanvaStart(), () => b.mktCanvaDesigns({}), () => b.mktCanvaLeave()]) await expect(call()).rejects.toMatchObject({ code: "NOT_READY", message: SENDING_NOT_READY });
  });
});

/* ------------------------------ a sending ------------------------------ */
describe("a sending, acted out", () => {
  /** a clock that only moves when it's told to */
  const start = async (o: DemoOptions = {}) => { let t = Date.parse("2026-12-29T12:00:00Z"); const b = await open({ now: () => new Date(t), ...o }), go = async (ms: number) => { t += ms; await b.tick(); }; return { b, go, now: () => t, st: campaignsState(b.space) }; };
  const everyone = { include: [{ everyone: true as const }], exclude: [] };
  const send = async (b: DemoBackend, id = 8) => { const c = await b.mktCampaign(id), { get } = await b.mktCount(c.brandId!, c.audience); return b.mktSchedule({ id, basedOn: c.updatedAt, sendAt: null, stopAt: null, expected: get }); };

  it("“now” leaves in two minutes, can be stopped until then, goes out, and is opened and pressed for days after", async () => {
    const { b, go, now, st } = await start(), { get } = await b.mktCount(1, everyone);
    expect(Date.parse((await send(b)).sendAt) - now()).toBe(120_000); expect(st.log[st.log.length - 1]).toMatchObject({ what: "scheduled", campaignId: 8, by: b.space.me.id });
    await go(100_000); expect((await b.mktCampaign(8)).status).toBe("scheduled");
    expect(await b.mktStop(8, "draft")).toBe("draft");
    await go(HOUR); expect((await b.mktCampaign(8)).status).toBe("draft");
    await send(b); await go(121_000);
    const c = await b.mktCampaign(8);
    expect(c).toMatchObject({ status: "sent", expected: get, totals: { people: get, sent: get, queued: 0, opened: 0 } });
    await go(6 * HOUR); const early = (await b.mktReport(8)).totals;
    await go(3 * DAY); const late = (await b.mktReport(8)).totals;
    expect(early.opened).toBeGreaterThan(20); expect(late.opened).toBeGreaterThan(early.opened); expect(late.clicked).toBeGreaterThan(5); expect(late.opened).toBeLessThan(late.sent * 0.7);
    expect((await b.mktContacts({ rules: { join: "and", items: [{ field: "$campaign", op: "clicked", value: "8" }] } })).total).toBe(late.clicked);
  });
  it("the scheduled one goes at its own time, to the people it was for, and not to whoever said no meanwhile", async () => {
    const { b, go } = await start(), c = await b.mktCampaign(6), before = (await b.mktContacts({ show: "can_get", brandId: 1 })).rows.filter((x) => !b.space.unsubscribes.has(x.email));
    const guests = new Set((await b.mktContacts({ audience: 3 })).rows.map((x) => x.id)), no = before.find((x) => !guests.has(x.id))!;
    await go(DAY); expect((await b.mktCampaign(6)).status).toBe("scheduled");
    await go(Date.parse(c.sendAt!) - Date.parse("2026-12-30T12:00:00Z") - 60_000); const { get } = await b.mktCount(1, c.audience);
    await b.mktSayNo([no.email], 1); await go(61_000);
    const r = await b.mktReport(6), sent = new Set((await b.mktReportPeople(6, "sent", null)).map((p) => p.contactId));
    expect(r.campaign.status).toBe("sent"); expect(r.totals.sent).toBe(get - 1); expect(get).toBeGreaterThan(c.expected! - 10); expect(sent.has(no.id)).toBe(false);
    expect((await b.mktReportPeople(6, "sent", null, 1000)).some((p) => guests.has(p.contactId))).toBe(false);
  });
  it("whoever says no while it’s going out is left out, and the report says why", async () => {
    const { b, st, now } = await start(); await send(b); await b.tick(121_000);
    const k = st.campaigns.get(8)!; for (const x of k.sends.values()) Object.assign(x, { status: "queued", next: [], sentAt: null }); k.c.status = "sending"; k.c.finishedAt = null;       // (as it was before any had gone)
    const [a, z, gone] = [...k.sends.keys()].slice(-3).map((id) => st.contacts.get(id)!);
    await b.mktSayNo([a!.email], 1); await b.mktSayNo([z!.email], null); await b.mktForget(gone!.id);
    workCampaigns(b.space, new Date(now() + 200_000));
    const r = await b.mktReport(8);
    expect(r.totals.skipped).toBe(3); expect([k.sends.get(a!.id)!.error, k.sends.get(z!.id)!.error, k.sends.get(gone!.id)!.error]).toEqual(["unsubscribed", "unsubscribed", "gone"]);
    expect(await b.mktReportPeople(8, "skipped", null)).toHaveLength(3);
  });
  it("whoever the CRM forgets, or stops and lets back, while it waits to go isn’t written to", async () => {
    const { b, st, go } = await start(), { objects, attributes } = await b.boot(b.space.ws), people = objects.find((o) => o.slug === "people")!, attr = (slug: string) => attributes.find((a) => a.objectId === people.id && a.slug === slug)!.id;
    await send(b); const [gone, back, kept] = (await b.mktContacts({ show: "can_get", brandId: 1 })).rows;
    const { saved: [p] } = await b.saveRecords(people.id, [{ values: { [attr("name")]: { first: "Gone", last: "Soon", full: "Gone Soon" }, [attr("email_addresses")]: [gone!.email] } }]);
    await b.addOptOuts([back!.email]); await go(1000); await b.removeOptOut(back!.email); await b.forgetPerson(p!.id, p!.name);
    await go(121_000);
    const k = st.campaigns.get(8)!; expect(k.c.status).toBe("sent"); expect([gone, back, kept].map((c) => k.sends.has(c!.id))).toEqual([false, false, true]);
  });
  it("stops at the month’s most, and at the day’s until tomorrow", async () => {
    const { b, go, st, now } = await start(), { sent: had, waiting } = (await b.mktSetup()).month; st.domains.get(1)!.perDay = 200;
    expect(waiting).toBeGreaterThan(100);                                          // (the scheduled one and the paused one come first)
    st.stopsAt = had + waiting + 92; await expect(send(b)).rejects.toMatchObject({ code: "CRM_INVALID", message: expect.stringContaining("92") });
    st.stopsAt = 60_000; await send(b); st.stopsAt = had + 92; await go(121_000);  // (something else of theirs used it up in those two minutes)
    expect(await b.mktCampaign(8)).toMatchObject({ status: "paused", pausedWhy: "MONTHLY_CAP" }); expect((await b.mktSetup()).month.sent).toBe(had + 92);
    expect((await b.mktReport(8)).totals.sent).toBe(92);
    await expect(b.mktStop(8, "go")).rejects.toMatchObject({ code: "CRM_LIMIT", message: expect.stringContaining("Ask Kanbo to raise the limit") });
    st.stopsAt = 60_000; await b.mktStop(8, "go"); await go(60_000);
    const c = await b.mktCampaign(8); expect(c.status).toBe("sending"); expect(Date.parse(c.waitUntil!)).toBeGreaterThan(now());
    const sent = c.totals!.sent; await go(HOUR); expect((await b.mktCampaign(8)).totals!.sent).toBe(sent);
    await go(DAY); expect((await b.mktCampaign(8)).totals!.sent).toBeGreaterThan(sent);
  });
  it("whoever dropped out on their turn hasn’t had it: it can be a draft again, and when that’s everybody it’s over once its time is up", async () => {
    const { b, go, st, now } = await start(), k = st.campaigns.get(8)!, begin = async () => { await send(b); await go(100_000); workCampaigns(b.space, new Date(now() + 30_000), 0); expect(k.c.status).toBe("sending"); await b.mktStop(8, "pause"); };
    await begin(); [...k.sends.values()].forEach((x, i) => { if (i) Object.assign(x, { status: "skipped", error: "unsubscribed" }); }); expect(await b.mktStop(8, "draft")).toBe("draft");
    await begin(); for (const x of k.sends.values()) Object.assign(x, { status: "skipped", error: "unsubscribed" }); await go(HOUR); expect(k.c.status).toBe("paused"); await go(2 * DAY); expect(k.c).toMatchObject({ status: "sent", pausedWhy: null });
  });
  it("goes on the next day at the hour it began, and one that began late at night at midnight: by its hour that day would be used up too", async () => {
    const late = async (began: string, at: string) => { const { b, st, now } = await start(), k = st.campaigns.get(8)!, before = Date.parse(at) - now(); await send(b); Object.assign(k.c, { status: "sending", startedAt: began, stopAt: "2027-02-01T00:00:00Z" }); for (const c of [...st.contacts.values()].slice(0, 5)) k.sends.set(c.id, { contactId: c.id, turn: 1, status: "queued", error: null, bounce: null, opens: 0, clicks: 0, sentAt: null, openedAt: null, clickedAt: null, unsubscribedAt: null, bouncedAt: null, complainedAt: null, next: [] }); st.domains.get(1)!.perDay = 0; workCampaigns(b.space, new Date(now() + before)); return k.c.waitUntil; };
    expect(await late("2026-12-29T14:00:00.000Z", "2026-12-29T14:20:00.000Z")).toBe("2026-12-30T14:00:00.000Z");
    expect(await late("2026-12-29T23:50:00.000Z", "2026-12-30T00:10:00.000Z")).toBe("2026-12-31T00:00:00.000Z");
  });
  it("doesn’t go when it’s two hours late, when nobody’s left, when many more people than expected would get it, or when a list has gone", async () => {
    const paused = async (change: (x: Awaited<ReturnType<typeof start>>) => void | Promise<void>, wait = 121_000) => { const x = await start(); await send(x.b); await change(x); await x.go(wait); const c = await x.b.mktCampaign(8); expect(c.totals?.sent ?? 0).toBe(0); return [c.status, c.pausedWhy]; };
    expect(await paused(() => {}, 3 * HOUR)).toEqual(["paused", "LATE"]);
    expect(await paused(async ({ b, st }) => { await b.mktSayNo([...st.contacts.values()].map((c) => c.email), 1); })).toEqual(["paused", "NOBODY"]);
    expect(await paused(({ st }) => { const k = st.campaigns.get(8)!; k.c.expected = 10; const src = [...st.contacts.values()][0]!; for (let i = 0; i < 700; i++) { const id = 5000 + i, email = `new${i}@acme.example`; st.contacts.set(id, { ...src, id, email, state: "ok", consents: new Map([[1, { status: "subscribed", how: "import", agreedAt: null, at: src.createdAt, sourceId: 1 }]]) }); st.byEmail.set(email, id); } })).toEqual(["paused", "MORE_PEOPLE"]);
    expect(await paused(({ st }) => { const k = st.campaigns.get(8)!; k.c.audience = { include: [{ audience: 99 }], exclude: [] }; if (k.frozen) k.frozen.audience = k.c.audience; })).toEqual(["paused", "AUDIENCE"]);
  });
  it("what hasn’t gone by the time given never goes", async () => {
    // (what has gone today is by the day in UTC, and "yesterday at three" in New Zealand is today there)
    const { b, go, st } = await start(); st.domains.get(1)!.perDay = 50 + (st.sent.get("1:2026-12-29") ?? 0); const c = await b.mktCampaign(8);
    await b.mktSchedule({ id: 8, basedOn: c.updatedAt, sendAt: null, stopAt: "2026-12-29T20:00:00Z", expected: 1000 }); await go(121_000);
    expect((await b.mktCampaign(8)).totals).toMatchObject({ sent: 50 });
    await go(9 * HOUR);
    const r = await b.mktReport(8); expect(r.campaign.status).toBe("sent"); expect(r.totals).toMatchObject({ sent: 50, queued: 0 }); expect(r.out.too_late).toBe(r.totals.people - 50);
  });
  it("won’t be scheduled twice, on an old look at it, or for a time that’s gone", async () => {
    const { b } = await start(), c = await b.mktCampaign(8), ask = { id: 8, basedOn: c.updatedAt, sendAt: null, stopAt: null, expected: 5 };
    await expect(b.mktSchedule({ ...ask, basedOn: "2026-01-01T00:00:00.000Z" })).rejects.toMatchObject({ code: "CRM_CONFLICT" });
    for (const sendAt of ["2026-12-29T11:00:00Z", "2026-12-29T12:01:00Z", "soon"]) await expect(b.mktSchedule({ ...ask, sendAt })).rejects.toMatchObject({ code: "CRM_INVALID", message: "Pick a time that’s still to come." });
    await expect(b.mktSchedule({ ...ask, sendAt: "2028-02-01T09:00:00Z" })).rejects.toMatchObject({ code: "CRM_INVALID", message: "Pick a day within a year from now." });
    for (const stopAt of ["2026-12-30T09:00:00Z", "2026-12-30T08:00:00Z", "never"]) await expect(b.mktSchedule({ ...ask, sendAt: "2026-12-30T09:00:00Z", stopAt })).rejects.toMatchObject({ code: "CRM_INVALID", message: "When it has to stop comes before it starts. Pick a later time for that." });
    await b.mktSchedule(ask);
    await expect(b.mktSchedule({ ...ask, basedOn: (await b.mktCampaign(8)).updatedAt })).rejects.toMatchObject({ code: "CRM_INVALID", message: "It’s already on its way." });
    await expect(b.mktSchedule({ ...ask, id: 3 })).rejects.toMatchObject({ code: "CRM_INVALID" });         // a template isn't sent
    await expect(b.mktSchedule({ ...ask, id: 7, basedOn: (await b.mktCampaign(7)).updatedAt })).rejects.toMatchObject({ code: "CRM_INVALID" });       // its domain isn't ready, and it's empty
  });
  it("waits for a file that hasn’t finished coming in: the people who said no may be further down it", async () => {
    const { b } = await start(), src = await b.mktNewSource({ kind: "file", means: "people", brandId: 1, name: "Winter.csv", basis: "consent", told: "", dated: null, rowsTotal: 2 });
    await b.mktImport(src, 0, [{ email: "ada@acme.example" }]);
    expect((await b.mktCheck(8)).problems).toContainEqual(expect.objectContaining({ level: "stop", message: expect.stringContaining("“Winter.csv”") }));
    await expect(send(b)).rejects.toMatchObject({ code: "CRM_INVALID" });
    await b.mktImport(src, 1, [{ email: "bo@acme.example" }]);
    // the other brand's holds nobody up, unless it's of people who've said no: one company's count everywhere
    const file = { kind: "file" as const, basis: null, told: "", dated: null, rowsTotal: 2 }, other = await b.mktNewSource({ ...file, means: "people", brandId: 2, name: "Clay.csv", basis: "consent" });
    expect((await b.mktCheck(8)).problems.filter((p) => p.level === "stop")).toEqual([]);
    const noes = await b.mktNewSource({ ...file, means: "said_no", brandId: 2, name: "Clay, unsubscribed.csv" }); await expect(send(b)).rejects.toMatchObject({ code: "CRM_INVALID", message: "“Clay, unsubscribed.csv” hasn’t finished importing. Go on with it, or take it back, under Contacts first." });
    await b.mktUndoSource(noes); await send(b); expect(other).toBeGreaterThan(src);
  });
  it("isn’t scheduled for many more people than they were shown", async () => {
    const { b } = await start(), c = await b.mktCampaign(8), src = await b.mktNewSource({ kind: "file", means: "people", brandId: 1, name: "More.csv", basis: "consent", told: "", dated: null, rowsTotal: 900 }), { get } = await b.mktCount(1, c.audience);
    await b.mktImport(src, 0, Array.from({ length: 900 }, (_, i) => ({ email: `new${i}@acme.example` }))); await b.mktSaveCampaign(8, { audience: { include: [{ everyone: true }], exclude: [] } }, c.updatedAt);
    const now = await b.mktCampaign(8), many = (await b.mktCount(1, now.audience)).get; expect(many).toBeGreaterThan(get * 1.2 + 500);
    await expect(b.mktSchedule({ id: 8, basedOn: now.updatedAt, sendAt: null, stopAt: null, expected: get })).rejects.toMatchObject({ code: "CRM_CONFLICT", message: `It’s ${many.toLocaleString("en-GB")} people now, and you were shown ${get}. Look at who it’s for again.` });
    expect((await b.mktCampaign(8)).status).toBe("draft"); await b.mktSchedule({ id: 8, basedOn: now.updatedAt, sendAt: null, stopAt: null, expected: many });
  });
  it("a template can’t be sent, nor one that’s on its way", async () => {
    const { b } = await start(), when = async (id: number) => (await b.mktCheck(id)).problems.filter((p) => p.part === "when").map((p) => [p.level, p.message]);
    expect([await when(8), await when(3), await when(6), await when(1)]).toEqual([[], [["stop", "This is a template. Make a campaign from it, and send that."]], [["stop", "It’s already on its way."]], [["stop", "It’s already on its way."]]]);
  });
  it("says so when the same subject has just gone out from this brand", async () => {
    const { b, go } = await start(), twin = async (id: number) => (await b.mktCheck(id)).problems.filter((p) => /same subject/.test(p.message)), id = await b.mktCopyCampaign(8, "once"); expect(await twin(id)).toEqual([]);
    await send(b); expect((await twin(id)).map((p) => [p.level, p.part])).toEqual([["warn", "subject"]]); expect((await twin(id))[0]!.message).toMatch(/^“.+”, with the same subject, goes out on Tuesday 29 December\. If this is the same newsletter, people get it twice\.$/);
    await go(8 * DAY); expect(await twin(id)).toEqual([]);
  });
  it("a copy of a big one starts from nothing", async () => {
    const { b } = await start(), id = await b.mktCopyCampaign(2, "once");
    expect((await b.mktCampaign(2)).totals!.sent).toBeGreaterThan(10_000); expect((await b.mktCampaign(id)).totals).toBeNull(); expect((await b.mktReport(id)).totals.sent).toBe(0);
  });
  it("its pictures are real ones, at addresses an email can use", async () => {
    const { b } = await start(), c = await b.mktCampaign(8), look = (await b.mktSetup()).brands[0]!, { html } = previewEmail({ content: c, look, fields: [] }, null);
    const shown = [...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]!);
    expect(shown.map((x) => x.replace(/^.*\//, ""))).toEqual(["logo.png", "morning.png"]);
    const fs = "node:fs", { readFileSync } = (await import(/* @vite-ignore */ fs)) as { readFileSync: (p: string) => BlobPart };
    for (const x of [...shown, ...(await b.mktCampaign(2)).design!.blocks.flatMap((k) => (k.type === "image" ? [k.url] : []))]) expect((await pictureKind(new Blob([readFileSync(`public${new URL(x).pathname}`)]))).ext).toBe("png");
  });
  it("moves by itself where somebody can watch, a few at a time", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-29T12:00:00Z") });
    try {
      const b = createDemoBackend({ latency: 0 }); await b.boot(WS); const stop = b.subscribe(WS, () => {}); await send(b);
      await vi.advanceTimersByTimeAsync(123_000);
      const part = (await b.mktCampaign(8)).totals!; expect(part.sent).toBeGreaterThan(0); expect(part.queued).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await b.mktCampaign(8)).toMatchObject({ status: "sent", totals: { queued: 0 } });
      stop();
    } finally { vi.useRealTimers(); }
  });
  it("a test email: ten at most, a hundred a day, never to somebody who’s stopped everything, and it counts", async () => {
    const { b, go, st } = await start(), month = async () => (await b.mktSetup()).month.sent, had = await month(), stopped = (await b.mktExportContacts("said_no", null)).find((c) => c.stopped)!;
    const dead = (await b.mktContacts({ show: "cant_reach" })).rows.find((c) => c.state === "bounced")!;
    expect(await b.mktTest(8, ["ada@acme.example", " ADA@acme.example", "nope", stopped.email, dead.email], null)).toEqual({ sent: ["ada@acme.example"], refused: [{ to: "nope", why: "That isn’t an email address." }, { to: stopped.email, why: "They’ve unsubscribed from every email." }, { to: dead.email, why: "An earlier email to this address came back, so nothing is sent to it." }] });
    expect(await month()).toBe(had + 1);
    await expect(b.mktTest(8, ["", "  "], null)).rejects.toMatchObject({ code: "CRM_INVALID", message: "Say who gets the test." }); expect(await b.mktTest(8, ["nope"], null)).toMatchObject({ sent: [] }); expect(await month()).toBe(had + 1);
    await expect(b.mktTest(8, Array.from({ length: 11 }, (_, i) => `t${i}@acme.example`), null)).rejects.toMatchObject({ code: "CRM_LIMIT" });
    const ten = Array.from({ length: 10 }, (_, i) => `t${i}@acme.example`); for (let i = 0; i < 9; i++) await b.mktTest(8, ten, null);
    await expect(b.mktTest(8, ten, null)).rejects.toMatchObject({ code: "CRM_LIMIT" });
    await go(DAY); await b.mktTest(8, ten, null);
    st.stopsAt = await month() + 3; await expect(b.mktTest(8, ten, null)).rejects.toMatchObject({ code: "CRM_LIMIT", message: "This month’s emails are used up, and tests are counted too. Ask Kanbo to raise the limit." }); await b.mktTest(8, ten.slice(0, 3), null);
    await expect(b.mktTest(7, ["ada@acme.example"], null)).rejects.toMatchObject({ code: "CRM_INVALID" });          // the clay studio's domain isn't ready
  });
  it("a domain: three records and three more, found a few at a time, and no brand left without one", async () => {
    const { b } = await start(), d = await b.mktAddDomain(" https://News.Acme.example/ ");
    expect(d).toMatchObject({ domain: "news.acme.example", state: "waiting" }); expect(d.records.map((r) => r.type)).toEqual(["CNAME", "CNAME", "CNAME", "MX", "TXT", "TXT"]);
    await expect(b.mktAddDomain("news.acme.example")).rejects.toMatchObject({ code: "CRM_UNIQUE" }); for (const bad of ["", "acme", "a b.example", "co.uk", "news_1.acme.example", "1.2.3.4"]) await expect(b.mktAddDomain(bad)).rejects.toMatchObject({ code: "CRM_INVALID", message: "That isn’t a domain. It looks like news.northwind.example." });
    await expect(b.mktAddDomain("ada@GMail.com")).rejects.toMatchObject({ code: "CRM_INVALID", message: "Nobody can send newsletters from gmail.com. Use your own website’s domain." });
    expect((await b.mktCheckDomain(d.id)).state).toBe("waiting"); expect((await b.mktCheckDomain(d.id)).state).toBe("ready");
    await expect(b.mktRemoveDomain(1)).rejects.toMatchObject({ code: "CRM_INVALID" }); await b.mktRemoveDomain(d.id);
    expect((await b.mktSetup()).domains.map((x) => x.id)).toEqual([1, 2]);
  });
  it("a picture in an email’s code gets a short address that stands in for it, until somebody looks", async () => {
    const { b } = await start(), png = (n: number) => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n])]), code = (at: string) => `<table background="${at}"><td style="background-image:url('${at}')"><img src="${at}"><!--[if mso]><v:fill src="${at}"/><![endif]--></td></table>`;
    const [at, other] = [await b.mktUploadPicture(png(1), "a.png", true), await b.mktUploadPicture(png(2), "a.png", true)], [itself, its] = [await b.mktUploadPicture(png(1), "a.png"), await b.mktUploadPicture(png(2), "a.png")];
    expect(at).toMatch(/^https:\/\/pictures\.kanbo\.example\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/); expect(other).not.toBe(at); expect(await b.mktUploadPicture(png(1), "b.png", true)).toBe(at);
    expect(shown(at)).toBe(itself); expect(shown(code(at) + code(other))).toBe(code(itself) + code(its)); expect(itself).toMatch(/^data:image\/png;base64,/); const lost = at.replace(/[^/]{36}(?=\.png$)/, "0".repeat(36)); expect(lost).not.toBe(at); expect(shown(code(lost))).toBe(code(lost));
    // the checks have nothing against one, and it's as short as a real one
    const id = await b.mktCopyCampaign(8, "once"); await b.mktSaveCampaign(id, { design: null, html: `<p>${"Come and try a class with us in the new year. ".repeat(4)}</p><a href="https://northwind.example/book"><img src="${at}" alt="A mat by the window"></a>` }, null);
    expect((await b.mktCheck(id)).problems.filter((p) => p.part === "design")).toEqual([]);
  });
  it("a picture is judged by what’s in it, whatever it’s called", async () => {
    const { b } = await start(), png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>");
    expect(await b.mktUploadPicture(new Blob([png], { type: "text/html" }), "x.html")).toMatch(/^data:image\/png;base64,/);
    await expect(b.mktUploadPicture(new Blob([svg], { type: "image/png" }), "x.png")).rejects.toMatchObject({ code: "CRM_INVALID" });
    // the real thing keeps it as what it is, too: storage goes by what the file calls itself, whatever it's told beside it
    const kept: string[] = [], db = createClient("https://ref.supabase.test", "anon", { auth: { persistSession: false }, global: { fetch: async (_, init) => { kept.push(((init!.body as FormData).get("") as File).type); return new Response('{"Key": "x", "Id": "1"}'); } } });
    for (const type of ["image/png", "image/jpeg", ""]) expect(await remoteCampaigns({ db, here: () => WS } as never).mktUploadPicture(new Blob([png], { type }), "x")).toMatch(/\/campaign-images\/ws-foundrise\/[-0-9a-f]+\.png$/);
    expect(kept).toEqual(["image/png", "image/png", "image/png"]);
  });
});
