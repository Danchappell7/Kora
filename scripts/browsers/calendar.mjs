// A day at the Calendar with a mouse and keys. Each part begins with the page opened anew.
const count = (p, sel) => p.evaluate((s) => document.querySelectorAll(s).length, sel);
export const parts = {
  async "draw, name, carry, stretch, copy, delete"({ p, ok, labels, boxOf, at, drag, text, key, shot, nap }) {
    const mine = (re = "") => labels(`^Paint samples${re}`), all = async () => JSON.stringify(await labels("Paint"));
    await shot("cal-1-open");
    await drag(await at("Tuesday 5", 16 * 60 + 2), await at("Tuesday 5", 16 * 60 + 55), "cal-2-drawing"); ok("drawn: the form is open", await p.$(".kcp-title")); await p.keyboard.type("Paint samples"); await shot("cal-3-form"); await key("Enter"); await nap(500);
    ok("added, 16:00 to 17:00", (await mine(", event, 16:00 to 17:00, Tuesday 5")).length === 1, await all()); ok("the form is closed", !(await text("Add event"))); await key("Escape");
    let q = await boxOf("^Paint samples"); await drag({ x: q.x + q.w / 2, y: q.y + 20 }, { x: (await at("Wednesday 6", 0)).x, y: q.y + 20 + 48 }, "cal-4-carried"); ok("carried a day and an hour", (await mine(", event, 17:00 to 18:00, Wednesday 6")).length === 1, await all());
    q = await boxOf("^Paint samples"); await drag({ x: q.x + q.w / 2, y: q.y + q.h - 2 }, { x: q.x + q.w / 2, y: q.y + q.h - 2 + 24 }, "cal-5-stretched"); ok("stretched to 18:30", (await mine(", event, 17:00 to 18:30")).length === 1, await all());
    await key("Meta+z"); await nap(400); ok("taken back: 18:00 again", (await mine(", event, 17:00 to 18:00, Wed")).length === 1, await all());
    await key("Meta+z"); await nap(400); ok("taken back: Tuesday 16:00 again", (await mine(", event, 16:00 to 17:00, Tue")).length === 1, await all());
    q = await boxOf("^Paint samples"); await p.dragHeld("Alt", { x: q.x + q.w / 2, y: q.y + 20 }, { x: (await at("Thursday 7", 0)).x, y: q.y + 20 + 24 }); await nap(900); ok("with Alt: a copy, the first stays", (await mine()).length === 2, await all());
    await p.evaluate(() => document.activeElement?.blur?.()); await key("Backspace"); ok("Backspace: the copy goes", (await mine()).length === 1, await all()); await key("Meta+z"); ok("…and comes back", (await mine()).length === 2, await all()); await shot("cal-6-after");
  },
  async "an invitation, and one of a series"({ p, ok, labels, boxOf, drag, text, key, press, shot, nap }) {
    let q = await boxOf("^Northwind Studio"); await p.mouse.click(q.x + 20, q.y + 10); await nap(500); await shot("cal-7-invitation"); await press("Yes", ".kcp-answers"); ok("answered yes", await p.$eval(".kcp-answers [aria-pressed=true]", (e) => e.textContent === "Yes").catch(() => false)); await key("Escape");
    q = await boxOf("^Design review, event, 13:00 to 14:00, Wednesday"); await drag({ x: q.x + q.w / 2, y: q.y + 12 }, { x: q.x + q.w / 2, y: q.y + 12 - 48 }); ok("a series asks", await text("This one is part of a series.")); await shot("cal-8-series"); await press("Move", "[role=dialog]"); await nap(500);
    ok("only this one moved", (await labels("^Design review, event, 12:00 to 13:00, Wednesday")).length === 1, JSON.stringify(await labels("Design review")));
  },
  async "a task from the list on the left"({ p, ok, labels, at, drag, shot, nap }) {
    const t = await p.evaluate(() => { const e = document.querySelector(".kcp-task .kcp-taskname"); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.x + 40, y: r.y + 8, name: e.querySelector("span").textContent }; });
    await drag(t, await at("Friday 8", 14 * 60 + 5), "cal-9-task"); ok("the task is at 14:00 on Friday", (await labels(`^${t.name}, task, 14:00`)).length === 1, JSON.stringify(await labels(t.name)));
    const tick = await p.evaluate((n) => { const e = document.querySelector(`.kcal-body [aria-label="Done: ${n}"]`)?.getBoundingClientRect(); return e && { x: e.x + e.width / 2, y: e.y + e.height / 2 }; }, t.name); if (tick) { await p.mouse.click(tick.x, tick.y); await nap(700); }
    ok("ticked", await p.evaluate((n) => !!document.querySelector(`.kcal-body [aria-label="Not done: ${n}"], .kcal-body .kcb[data-done]`), t.name), String(!!tick));
  },
  async "the views, and keys"({ p, ok, labels, text, key, press, shot, nap }) {
    const view = () => p.$eval(".kcal", (e) => e.dataset.view), n = async () => (await p.$eval(".kcg", (e) => getComputedStyle(e).getPropertyValue("--n"))).trim(), hour = () => p.$eval(".kcg", (e) => getComputedStyle(e).getPropertyValue("--hour"));
    const first = () => p.evaluate(() => { const g = document.querySelector(".kcg-head").getBoundingClientRect(); return [...document.querySelectorAll(".kcg-day")].map((e) => [e.getBoundingClientRect().x, e.getAttribute("aria-label")]).filter((x) => x[0] >= g.x - 2).sort((a, b) => a[0] - b[0])[0]?.[1]; });
    await key("m"); ok("M: a month", await view() === "month"); await shot("cal-10-month"); await key("l"); ok("L: a list", await view() === "list"); await shot("cal-11-list"); await key("3"); ok("3: three days", await view() === "days" && await n() === "3"); await key("d"); ok("D: a day", await n() === "1"); await shot("cal-12-day"); await key("w"); ok("W: a week", await n() === "7");
    const f0 = await first(); await key("j"); await nap(400); ok("J: on", (await first()) !== f0); await key("ArrowRight"); await nap(400); const f2 = await first(); await key("k"); await nap(400); ok("K: back", (await first()) !== f2); await key("t"); await nap(400); ok("T: today", (await first()) === f0, `${await first()}, not ${f0}`);
    const h0 = await hour(); await key("="); ok("=: taller hours", parseFloat(await hour()) > parseFloat(h0)); await key("-"); ok("-: as before", await hour() === h0);
    await key("["); ok("[: the left panel goes", !(await p.$(".kcal-side")) || !(await p.$eval(".kcal-side", (e) => e.getBoundingClientRect().width))); await key("["); ok("[: and comes", await p.$(".kcal-side")); await key("]"); await shot("cal-13-next"); await key("]");
    await p.keyboard.type("?"); await nap(450); ok("?: the keys", await text("Taller, shorter hours")); await shot("cal-14-keys"); await key("Escape"); ok("Escape closes them", !(await text("Taller, shorter hours")));
    const n0 = (await labels("^Team standup")).length; await press("Work", ".kcal-side"); ok("a calendar hidden", (await labels("^Team standup")).length === 0, `${n0}`); await press("Work", ".kcal-side"); ok("and shown again", (await labels("^Team standup")).length === n0);
    await key("Meta+k"); await nap(400); ok("the command menu opens over it", await p.$("[role=dialog] input")); await p.keyboard.type("budget"); await nap(700); await shot("cal-15-find"); await key("Escape"); await key("Escape"); ok("and closes", !(await p.$("[role=dialog] input")));
  },
  async "times to share, and a booking link"({ p, ok, at, drag, text, key, press, shot, nap }) {
    const offers = () => count(p, ".kcal-body .kcb[data-kind=offer]"), down = () => p.evaluate(() => { document.querySelector(".kcp-side").scrollTop = 9999; });
    await down(); await press("Share times", ".kcal-side"); await nap(300); await drag(await at("Tuesday 5", 15 * 60 + 2), await at("Tuesday 5", 16 * 60 + 25)); await drag(await at("Wednesday 6", 15 * 60 + 2), await at("Wednesday 6", 16 * 60 + 25)); ok("two times drawn", await offers() === 2, String(await offers())); await shot("cal-16-offers");
    const x = await p.$eval(".kcal-body .kcb-away", (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }); await p.mouse.move(x.x - 10, x.y + 10); await nap(100); await p.mouse.click(x.x, x.y); await nap(400); ok("× takes one away", await offers() === 1);
    await press("Make the link", ".kdesk"); await nap(600); ok("the link is made", await text("/book/")); await shot("cal-17-link"); await key("Escape"); await nap(300); if (await p.$(".kdesk")) await press("Done", ".kdesk"); ok("the desk closes", !(await p.$(".kdesk"))); ok("nothing left on the days", await offers() === 0);
    await down(); await press("Booking link", ".kdesk-make, .kdesk-side"); await nap(300); ok("the form for a booking link", await p.$(".kdesk")); await shot("cal-18-weekly");
  },
  async "written in one line, changed and saved"({ p, ok, labels, boxOf, key, shot, nap }) {
    const all = async () => JSON.stringify(await labels("Order"));
    await key("c"); ok("C: something new", await p.$("textarea.kcp-title")); await p.keyboard.type("Order signs fri 2pm for 45 min"); await nap(250); await shot("cal-19-words"); await key("Meta+Enter"); await nap(500); ok("added as it was said", (await labels("^Order signs, event, 14:00 to 14:45, Friday 8")).length === 1, await all());
    if (!(await p.$("textarea.kcp-title"))) { const q = await boxOf("^Order signs"); await p.mouse.click(q.x + 20, q.y + 8); await nap(500); }
    await p.click("textarea.kcp-title"); await key("End"); await p.keyboard.type(" and lamps"); await key("Meta+Enter"); await nap(500); ok("saved with the keys", (await labels("^Order signs and lamps")).length === 1, await all());
  },
  // every menu in an event's details: opened, its second choice pressed, what it says then. Compared between the browsers, not judged here
  async "every menu of an event"({ p, ok, say, at, drag, key, shot, focus, watchFocus, told, nap }) {
    await watchFocus();
    await drag(await at("Friday 8", 15 * 60 + 2), await at("Friday 8", 15 * 60 + 55)); await p.keyboard.type("Menus"); await nap(200);
    const many = await count(p, ".kcal-detail [aria-haspopup]"); say(`     ${many} things that open something`);
    for (let i = 0; i < many; i++) {
      const b = await p.evaluate((i) => { const e = [...document.querySelectorAll(".kcal-detail [aria-haspopup]")][i]; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { words: (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 50), x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, i);
      if (!b) { say(`     ${i}: gone`); continue; }
      await told(); await p.mouse.click(b.x, b.y); await nap(450); const moved = await told();
      const inside = await p.evaluate(() => { const pops = [...document.querySelectorAll("[role=menu], [role=listbox], [role=dialog]")].filter((e) => e.getBoundingClientRect().width && !e.closest(".kcal-detail")); const e = pops.at(-1); if (!e) return null; const r = e.getBoundingClientRect(), l = [...e.querySelectorAll("[role=menuitem], [role=menuitemradio], [role=option], button")].filter((x) => x.getBoundingClientRect().width), o = l[1] ?? l[0], s = o?.getBoundingClientRect(); return { n: l.length, fits: r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, pick: o && { words: o.textContent.trim().slice(0, 40), x: s.x + s.width / 2, y: s.y + s.height / 2 } }; });
      if (!inside) { say(`     “${b.words}” opened nothing`); continue; }
      ok(`“${b.words}”: ${inside.n} choices, inside the window`, inside.fits); if (i < 3) await shot(`cal-20-menu-${i}`);
      if (i < 3) say(`     ${moved}`);
      const f = await focus(); if (inside.pick) { await p.mouse.click(inside.pick.x, inside.pick.y); await nap(450); }
      const left = await p.evaluate(() => [...document.querySelectorAll("[role=menu], [role=listbox], [role=dialog]")].filter((e) => e.getBoundingClientRect().width && !e.closest(".kcal-detail")).length);
      const now = await p.evaluate((i) => { const e = [...document.querySelectorAll(".kcal-detail [aria-haspopup]")][i]; return e && (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 50); }, i);
      say(`     focus in it: ${f}; “${inside.pick?.words}” pressed: now “${now}”, ${left} still open, focus: ${await focus()}`); if (left) await key("Escape");
    }
    await shot("cal-21-filled");
  },
  async "times and people typed"({ p, ok, say, at, drag, key, press, shot, text, labels, nap }) {
    await drag(await at("Friday 8", 15 * 60 + 2), await at("Friday 8", 15 * 60 + 55)); await p.keyboard.type("Typed"); await nap(200);
    const fields = await p.evaluate(() => [...document.querySelectorAll(".kcal-detail input, .kcal-detail textarea")].map((e) => `${e.type}:${e.getAttribute("aria-label") ?? e.placeholder}`)); say(`     fields: ${fields.join(" | ").slice(0, 400)}`);
    // (found by its name each time: a guest who's added brings a field of their own)
    const into = async (name, words) => { const at = await p.evaluate((name) => { const e = [...document.querySelectorAll(".kcal-detail input, .kcal-detail textarea")].find((x) => new RegExp(name, "i").test(x.getAttribute("aria-label") ?? x.placeholder)); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return [r.x + Math.min(r.width / 2, 60), r.y + r.height / 2]; }, name); if (!at) { say(`     no field ${name}`); return; } await p.mouse.click(...at); await nap(250); await key("Meta+a"); await p.keyboard.type(words); await nap(350); };
    await into("start|begin", "9:15"); await key("Enter"); await shot("cal-22-time");
    { await into("ask|people", "may"); await shot("cal-23-people"); say(`     people found: ${await p.evaluate(() => [...document.querySelectorAll(".kcp-found [role=option], .kcp-found button")].map((e) => e.textContent.trim().slice(0, 40)).join(" | "))}`); await key("Enter"); await nap(300); ok("somebody is asked", await p.evaluate(() => /Maya/.test(document.querySelector(".kcal-detail").innerText))); }
    await into("place", "Room 2");
    await shot("cal-24-typed"); await press("Add event", ".kcal-detail"); await nap(600); await shot("cal-25-question"); say(`     then: ${(await p.evaluate(() => document.querySelector("[role=dialog]")?.innerText ?? "no question")).replace(/\s+/g, " ").slice(0, 200)}`);
    if (await p.$("[role=dialog]")) { await key("Enter"); await nap(600); } say(`     on the days: ${JSON.stringify(await labels("Typed"))}`); ok("it's on the days", (await labels("^Typed")).length === 1);
  },
  async "the right mouse button, and “more”"({ p, ok, say, boxOf, press, key, shot, nap }) {
    const q = await boxOf("^Budget check-in"); await p.mouse.click(q.x + 20, q.y + 10, { button: 2 }); await nap(450); const menu = await p.evaluate(() => [...document.querySelectorAll("[role=menu] [role^=menuitem]")].map((e) => e.textContent.trim().slice(0, 30))); ok("a menu of its own", menu.length > 1, JSON.stringify(menu)); say(`     ${menu.join(" | ")}`); await shot("cal-26-menu"); await key("Escape");
    await key("m"); await nap(500); const more = await p.evaluate(() => { const e = document.querySelector(".kcg-more")?.getBoundingClientRect(); return e && [e.x + e.width / 2, e.y + e.height / 2]; }); if (more) { await p.mouse.click(...more); await nap(450); ok("a full day opens", await p.$(".kmg-pop, [role=dialog]")); await shot("cal-27-more"); await key("Escape"); }
  },
  // do the days' names stand above their days, and does everything stay where it belongs while the hours are scrolled?
  async "how it lies"({ p, ok, say, shot, nap }) {
    const look = () => p.evaluate(() => { const r = (e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.right, b.bottom].map((n) => Math.round(n * 10) / 10); }; const names = [...document.querySelectorAll(".kcg-names .kcg-track > *")].map(r), days = [...document.querySelectorAll(".kcg-day")].map(r), s = document.querySelector(".kcg-scroll"); return { names, days, bar: s.offsetWidth - s.clientWidth, wide: document.documentElement.scrollWidth - innerWidth, tall: document.documentElement.scrollHeight - innerHeight, top: s.scrollTop }; });
    const a = await look(); say(`     scroll bar ${a.bar} px; the page is ${a.wide} px too wide, ${a.tall} px too high; ${a.names.length} names, ${a.days.length} days`); ok("nothing makes the page itself scroll", a.wide <= 0 && a.tall <= 0);
    const off = a.days.map((d) => Math.min(...a.names.map((n) => Math.abs(n[0] - d[0]) + Math.abs(n[2] - d[2])))); ok("each day's name stands above its day", Math.max(...off) <= 1.5, JSON.stringify({ off, names: a.names, days: a.days }).slice(0, 600));
    await p.evaluate(() => { document.querySelector(".kcg-scroll").scrollTop = 99999; }); await nap(400); const z = await look(); ok("the names stay while the hours go", z.names[0]?.[1] === a.names[0]?.[1]); await shot("cal-28-evening");
    const g = await p.evaluate(() => { const s = document.querySelector(".kcg-scroll").getBoundingClientRect(); return [s.x + s.width / 2, s.y + s.height / 2]; }); try { await p.mouse.wheel(...g, -400); await nap(700); ok("the wheel scrolls the hours", (await look()).top < z.top); } catch (e) { say(`     no wheel here: ${e.message.slice(0, 120)}`); }
  },
};
