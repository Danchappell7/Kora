// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { svixSignature, verifySvix } from "./svix.ts";
import { bareAddress, hidePrivateAddresses, ourAddresses, parseFrom, parseLocal, safeName, validAddress, validMessageId } from "./addresses.ts";
import { senderTrust, dkimSigners } from "./trust.ts";
import { automatedKind, headerMap } from "./loops.ts";
import { decide, type DecideInput } from "./decide.ts";
import { capText, CUT_NOTE, cleanSubject, htmlToText, stripQuotedHtml, stripReply } from "./clean.ts";
import { contentTypeFor, isBlocked, pickAttachments, safeFileName } from "./attachments.ts";

const SECRET = "whsec_" + Buffer.from("a-test-key-for-svix-0123456789ab").toString("base64");
const NOW = 1_760_000_000_000;
const TS = String(NOW / 1000);
const nodeSig = (id: string, ts: string, body: string) =>
  createHmac("sha256", Buffer.from(SECRET.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64");

describe("svix signatures", () => {
  const body = '{"type":"email.received","data":{"email_id":"e1"}}';
  const h = (sig: string, ts = TS, id = "msg_1") => ({ "svix-id": id, "svix-timestamp": ts, "svix-signature": sig });
  it("matches Svix's own signing (node crypto)", async () => {
    expect(await svixSignature(SECRET, "msg_1", TS, body)).toBe(nodeSig("msg_1", TS, body));
  });
  it("accepts a valid one, and any of several (rotation)", async () => {
    expect(await verifySvix(body, h(`v1,${nodeSig("msg_1", TS, body)}`), SECRET, NOW)).toEqual({ ok: true });
    expect(await verifySvix(body, h(`v1,AAAA v1,${nodeSig("msg_1", TS, body)}`), SECRET, NOW)).toEqual({ ok: true });
    expect(await verifySvix(body, new Headers(h(`v1,${nodeSig("msg_1", TS, body)}`)), SECRET, NOW)).toEqual({ ok: true });
  });
  it("refuses the wrong secret, a tampered body, another id, old or future timestamps, missing headers, no secret", async () => {
    const good = `v1,${nodeSig("msg_1", TS, body)}`;
    expect(await verifySvix(body, h(good), "whsec_" + Buffer.from("other").toString("base64"), NOW)).toMatchObject({ reason: "bad_signature" });
    expect(await verifySvix(body + " ", h(good), SECRET, NOW)).toMatchObject({ reason: "bad_signature" });
    expect(await verifySvix(body, h(good, TS, "msg_2"), SECRET, NOW)).toMatchObject({ reason: "bad_signature" });
    expect(await verifySvix(body, h(good), SECRET, NOW + 301_000)).toMatchObject({ reason: "stale" });
    expect(await verifySvix(body, h(good), SECRET, NOW - 301_000)).toMatchObject({ reason: "stale" });
    expect(await verifySvix(body, { "svix-id": "msg_1" }, SECRET, NOW)).toMatchObject({ reason: "missing" });
    expect(await verifySvix(body, h(good), "", NOW)).toMatchObject({ reason: "no_secret" });
    expect(await verifySvix(body, h(`v2,${nodeSig("msg_1", TS, body)}`), SECRET, NOW)).toMatchObject({ reason: "bad_signature" });
  });
});

describe("addresses", () => {
  const D = "reply.kanbo.co.uk";
  it("ours: lower case, +suffix dropped, our domain only, To/Cc/Bcc before received_for, at most 3", () => {
    expect(ourAddresses({ to: ["Kanbo <TASK-" + "a".repeat(32) + "+x@Reply.Kanbo.co.uk>", "ann@example.com"], cc: [], received_for: [`re-${"b".repeat(32)}@${D}`] }, D))
      .toEqual([`task-${"a".repeat(32)}@${D}`, `re-${"b".repeat(32)}@${D}`]);
    expect(ourAddresses({ received_for: [`a@${D}`], bcc: [`b@${D}`], to: [`c@${D}`], cc: [`d@${D}`, `e@${D}`] }, D)).toEqual([`c@${D}`, `d@${D}`, `e@${D}`]);
    expect(ourAddresses({ to: `x@evil${D}, y@${D}.evil.com` }, D)).toEqual([]);
    expect(ourAddresses(null, D)).toEqual([]);
  });
  it("parseLocal: the three kinds and hello; nothing else", () => {
    expect(parseLocal(`task-${"0".repeat(32)}`)).toEqual({ kind: "task", token: "0".repeat(32) });
    expect(parseLocal(`RE-${"a".repeat(32)}+abc`)).toEqual({ kind: "re", token: "a".repeat(32) });
    expect(parseLocal(`conv-${"f".repeat(32)}`)).toEqual({ kind: "conv", token: "f".repeat(32) });
    expect(parseLocal("hello")).toEqual({ kind: "hello" });
    for (const bad of ["task-123", `task-${"g".repeat(32)}`, `taskx-${"a".repeat(32)}`, "postmaster", ""]) expect(parseLocal(bad)).toBeNull();
  });
  it("parseFrom: exactly one mailbox; the address from the angle-addr, never the name", () => {
    expect(parseFrom("Ann Smith <Ann@Example.com>")).toEqual({ address: "ann@example.com", name: "Ann Smith" });
    expect(parseFrom("ann@example.com")).toEqual({ address: "ann@example.com", name: null });
    expect(parseFrom('"ceo@bank.com" <evil@x.com>')).toEqual({ address: "evil@x.com", name: "ceo bank.com" });
    expect(parseFrom('"Smith, Ann" <ann@example.com>')).toEqual({ address: "ann@example.com", name: "Smith Ann" });
    for (const bad of ["a@x.com, b@y.com", "Ann <a@x.com>, Bob <b@y.com>", "Team: a@x.com, b@y.com;", "<a@x.com> <b@y.com>", "Ann <not an address>", "", "Ann <a@x.com> trailing"]) {
      expect(parseFrom(bad), bad).toBeNull();
    }
  });
  it("validAddress and validMessageId", () => {
    for (const ok of ["a@b.co", "first.last+tag@sub.example.co.uk", "o'neil@example.ie"]) expect(validAddress(ok), ok).toBe(true);
    for (const bad of ["A@b.co", "a@b", "a@x.com,b", '"x"@y.com', "a<b@c.com", "a;b@c.com", "a..b@c.com", ".a@c.com", `${"a".repeat(65)}@c.com`, "a@-c.com"]) expect(validAddress(bad), bad).toBe(false);
    expect(validMessageId("<abc.123@mail.example.com>")).toBe(true);
    for (const bad of ["abc@x", "<a b@x>", "<a<b@x>", "<>", `<${"a".repeat(251)}>`, "<a@x>\r\nBcc: y"]) expect(validMessageId(bad), bad).toBe(false);
    expect(bareAddress("Ann <ANN@x.com>")).toBe("ann@x.com");
  });
  it("safeName: the same cleaning as 0060's email_safe_name", () => {
    expect(safeName("Meg‮ <x@evil.com> via www.evil.com", "A Kanbo user")).toBe("Meg x evil.com evil.com");
    expect(safeName("​⁦", "A Kanbo user")).toBe("A Kanbo user");
    expect(safeName("x".repeat(60), "f").length).toBe(40);
    expect(safeName("Go to https://bad.example", "f")).toBe("Go to https bad.example");
  });
  it("safeName: look-alikes of @, :// and brackets, and invisible format characters, go too", () => {
    expect(safeName("Ｍｅｇ＠ｅｖｉｌ．ｃｏｍ", "f")).toBe("Meg evil.com");
    expect(safeName("https：／／bad.example", "f")).toBe("https bad.example");
    expect(safeName("Ann﹫evil.com", "f")).toBe("Ann evil.com");
    expect(safeName("Bo‹b›〈x〉 x∕∕y", "f")).toBe("Bo b x x y");
    expect(safeName("a\u00adb\u2063c\u{E0041}d\u{1D173}e", "f")).toBe("abcde");
    expect(safeName("Zoë Ångström", "f")).toBe("Zoë Ångström");
  });
  it("hidePrivateAddresses: task- and re- addresses at our domain (or under it), not conv- ones or anyone else's", () => {
    const t = `To: task-${"a".repeat(32)}@reply.kanbo.co.uk, RE-${"B".repeat(32)}+x@Reply.Kanbo.co.uk; x@sub.reply.kanbo.co.uk re-${"c".repeat(32)}@a.reply.kanbo.co.uk conv-${"d".repeat(32)}@reply.kanbo.co.uk task-${"e".repeat(32)}@other.com`;
    expect(hidePrivateAddresses(t, "reply.kanbo.co.uk")).toBe(
      `To: [a Kanbo address], [a Kanbo address]; x@sub.reply.kanbo.co.uk [a Kanbo address] conv-${"d".repeat(32)}@reply.kanbo.co.uk task-${"e".repeat(32)}@other.com`);
  });
});

describe("sender trust [O3]", () => {
  const SIG = (d: string) => ({ name: "DKIM-Signature", value: `v=1; a=rsa-sha256; c=relaxed/relaxed; d=${d}; s=20230601; h=from:to:subject; bh=x; b=y` });
  it("DMARC fail fails first, whatever DKIM says (a forger signs with their own domain)", () => {
    expect(senderTrust({ dkim: "pass", dmarc: "fail" }, "gmail.com")).toBe("failed");
    expect(senderTrust({ dkim: "pass", dmarc: "fail", spf: "fail" }, "gmail.com", [SIG("gmail.com")])).toBe("failed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "gmail.com" }], dmarc: "fail" }, "gmail.com")).toBe("failed");
    expect(senderTrust({ dkim: "fail", dmarc: "fail" }, "gmail.com")).toBe("failed");
    expect(senderTrust({ dkim: "fail", dmarc: "FAIL" })).toBe("failed");
  });
  it("DMARC pass confirms; gray, none and nothing never do", () => {
    expect(senderTrust({ dkim: "gray", dmarc: "pass" }, "gmail.com")).toBe("confirmed");
    expect(senderTrust({ dkim: "fail", dmarc: "pass" })).toBe("confirmed");
    expect(senderTrust({ dkim: "gray", dmarc: "gray", spf: "pass" }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: "none", dmarc: "none" }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: "processing_failed" }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust(null, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust(undefined)).toBe("unconfirmed");
  });
  it("a bare DKIM pass names no domain: it confirms nothing on its own", () => {
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "none" }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: { result: "PASS" } }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass" })).toBe("unconfirmed");
  });
  it("a bare DKIM pass confirms when the one DKIM-Signature is the From domain's, and the headers came as a full list", () => {
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [SIG("gmail.com"), { name: "Subject", value: "x" }])).toBe("confirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", { "DKIM-Signature": [SIG("gmail.com").value] })).toBe("confirmed");
    expect(senderTrust({ dkim: "pass" }, "mail.bank.com", [SIG("bank.com")])).toBe("confirmed");
    // the forger's own valid signature beside a fake one for the From domain
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [SIG("gmail.com"), SIG("evil.example")])).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [SIG("evil.example")])).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [{ name: "DKIM-Signature", value: "v=1; s=x; b=y" }])).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [])).toBe("unconfirmed");
    // one string under an object key may be the last of several collapsed into one: not enough
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", { "dkim-signature": SIG("gmail.com").value })).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", { "DKIM-Signature": [SIG("gmail.com").value, SIG("evil.example").value] })).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", null)).toBe("unconfirmed");
    expect(dkimSigners([SIG("Gmail.com"), SIG("x.org")])).toEqual(["gmail.com", "x.org"]);
    expect(dkimSigners({ "dkim-signature": "v=1; d=a.com" })).toBeNull();
  });
  it("a DKIM verdict that names its domain confirms only an aligned From", () => {
    expect(senderTrust({ dkim: [{ result: "pass", domain: "mailer.evil.com" }] }, "bank.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "bank.com" }] }, "mail.bank.com")).toBe("confirmed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "bank.com" }] }, null)).toBe("unconfirmed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "com" }] }, "bank.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "evilbank.com" }] }, "bank.com")).toBe("unconfirmed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "" }] }, "bank.com")).toBe("unconfirmed");
  });
  it("every d= tag counts: a signature with none or two is nobody's; several signatures need one verdict each", () => {
    const two = { name: "DKIM-Signature", value: "v=1; a=rsa-sha256; d=gmail.com; s=x; d=evil.example; bh=x; b=y" };
    expect(dkimSigners([two])).toEqual([""]);
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [two])).toBe("unconfirmed");
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [{ name: "DKIM-Signature", value: "v=1;\r\n\td=gmail.com;d=gmail.com; b=y" }])).toBe("unconfirmed");
    // two signatures for the From domain and one bare verdict: which one passed isn't known for sure
    expect(senderTrust({ dkim: "pass", dmarc: "gray" }, "gmail.com", [SIG("gmail.com"), SIG("gmail.com")])).toBe("unconfirmed");
    expect(senderTrust({ dkim: ["pass", "pass"], dmarc: "gray" }, "gmail.com", [SIG("gmail.com"), SIG("mail.gmail.com")])).toBe("confirmed");
    // a list with an entry we can't read may be hiding a signature
    expect(senderTrust({ dkim: "pass" }, "gmail.com", [SIG("gmail.com"), "DKIM-Signature: v=1; d=evil.example"])).toBe("unconfirmed");
  });
  it("a DMARC verdict that names a domain confirms only that From domain; two From headers never confirm", () => {
    expect(senderTrust({ dmarc: [{ result: "pass", domain: "evil.example" }] }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dmarc: [{ result: "pass", domain: "mail.gmail.com" }] }, "gmail.com")).toBe("unconfirmed");
    expect(senderTrust({ dmarc: [{ result: "pass", domain: "evil.example" }] }, null)).toBe("unconfirmed");
    expect(senderTrust({ dmarc: [{ result: "PASS", domain: "Gmail.COM" }] }, "gmail.com")).toBe("confirmed");
    expect(senderTrust({ dmarc: [{ result: "pass", domain: "gmail.com" }, { result: "pass", domain: "evil.example" }] }, "gmail.com")).toBe("unconfirmed");
    const froms = [{ name: "From", value: "Ann <ann@gmail.com>" }, { name: "from", value: "boss@bank.com" }];
    expect(senderTrust({ dkim: "pass", dmarc: "pass" }, "gmail.com", froms)).toBe("unconfirmed");
    expect(senderTrust({ dkim: [{ result: "pass", domain: "gmail.com" }] }, "gmail.com", { From: ["ann@gmail.com", "boss@bank.com"] })).toBe("unconfirmed");
    expect(senderTrust({ dmarc: "fail" }, "gmail.com", froms)).toBe("failed");
    expect(senderTrust({ dmarc: "pass" }, "gmail.com", [froms[0]])).toBe("confirmed");
  });
});

describe("mail no person wrote [C11][C22]", () => {
  const D = "reply.kanbo.co.uk";
  const k = (h: Record<string, string>, from = "ann@example.com", subject = "Hello", opts = {}) => automatedKind(headerMap(h), from, subject, D, opts);
  it("bounces", () => {
    expect(k({ "Content-Type": "multipart/report; report-type=delivery-status" })).toBe("dsn");
    expect(k({}, "MAILER-DAEMON@x.com")).toBe("dsn");
    expect(k({}, "postmaster@x.com")).toBe("dsn");
    expect(k({ "Return-Path": "<>" })).toBe("dsn");
    expect(k({}, `conv-x@${D}`)).toBe("dsn");
    expect(k({}, "notices@kanbo.co.uk", "x", { ourSenders: ["notices@kanbo.co.uk"] })).toBe("dsn");
  });
  it("auto-replies: headers and subjects", () => {
    expect(k({ "Auto-Submitted": "auto-replied" })).toBe("auto_reply");
    expect(k({ "Auto-Submitted": "no" })).toBe(null);
    for (const h of ["X-Autoreply", "X-Autorespond", "X-MS-Exchange-Generated-Message-Source", "X-Auto-Response-Suppress", "X-Loop"]) expect(k({ [h]: "yes" }), h).toBe("auto_reply");
    expect(k({ Precedence: "auto_reply" })).toBe("auto_reply");
    for (const s of ["Automatic reply: Quote", "Out of Office: back Monday", "AUTO: away", "Abwesenheit", "Réponse automatique : absent"]) expect(k({}, "a@b.com", s), s).toBe("auto_reply");
    expect(k({ "Feedback-ID": "1:2" }, "a@b.com", "x", { bodyEmpty: true })).toBe("auto_reply");
  });
  it("bulk", () => {
    expect(k({ "List-Id": "<news.example.com>" })).toBe("bulk");
    expect(k({ "List-Unsubscribe": "<mailto:x@y>" })).toBe("bulk");
    expect(k({ Precedence: "bulk" })).toBe("bulk");
    expect(k([{ name: "Precedence", value: "list" }] as unknown as Record<string, string>)).toBe("bulk");
    expect(k({ Subject: "Out of the office party" })).toBe(null);
  });
});

describe("the decision table (§3.3), every row", () => {
  const base: DecideInput = { kind: "task", fromOk: true, isYours: true, ownerCanAct: true, revoked: false, trust: "confirmed", automated: null,
    canSee: true, canComment: true, threadTaskId: null, threadCanComment: false, isParticipant: false, kanboUser: null };
  const d = (o: Partial<DecideInput>) => { const r = decide({ ...base, ...o }); return `${r.action}:${r.reason}${r.note ? "+note" : ""}`; };
  it("task-", () => {
    expect(d({ fromOk: false })).toBe("drop:bad_from");
    expect(d({ automated: "dsn" })).toBe("drop:dsn");
    expect(d({ automated: "auto_reply" })).toBe("drop:auto_reply");
    expect(d({ ownerCanAct: false })).toBe("drop:owner_cant_act");
    expect(d({ revoked: true })).toBe("drop:old_address+note");
    expect(d({ automated: "bulk" })).toBe("drop:bulk");
    expect(d({ threadTaskId: "t", threadCanComment: true })).toBe("comment_thread:thread");
    expect(d({ threadTaskId: "t", threadCanComment: true, isYours: false })).toBe("drop:known_thread");
    expect(d({ threadTaskId: "t", threadCanComment: true, trust: "unconfirmed" })).toBe("drop:known_thread");
    expect(d({ threadTaskId: "t", threadCanComment: false })).toBe("drop:known_thread");
    expect(d({})).toBe("task:yours");
    expect(d({ trust: "unconfirmed" })).toBe("task_personal:unconfirmed");
    expect(d({ trust: "failed" })).toBe("drop:unconfirmed+note");
    expect(d({ isYours: false })).toBe("drop:not_your_address+note");
  });
  it("re-", () => {
    const r = (o: Partial<DecideInput>) => d({ kind: "re", ...o });
    expect(r({ ownerCanAct: false })).toBe("drop:owner_cant_act");
    expect(r({ automated: "bulk" })).toBe("drop:bulk");
    expect(r({ canSee: false })).toBe("drop:cant_see_task+note");
    expect(r({ canComment: false })).toBe("drop:cant_comment+note");
    expect(r({})).toBe("comment:yours");
    expect(r({ trust: "unconfirmed" })).toBe("hold_reply:unconfirmed");
    expect(r({ trust: "failed" })).toBe("drop:unconfirmed+note");
    expect(r({ isYours: false })).toBe("drop:not_yours");
  });
  it("conv-", () => {
    const c = (o: Partial<DecideInput>) => d({ kind: "conv", isYours: false, ownerCanAct: false, ...o });
    expect(c({ automated: "bulk", isParticipant: true })).toBe("hold:looks_automated");
    expect(c({ kanboUser: { id: "u", canSee: false } })).toBe("hold:no_access");
    expect(c({ kanboUser: { id: "u", canSee: true } })).toBe("show:kanbo_user");
    expect(c({ kanboUser: { id: "u", canSee: true }, trust: "unconfirmed" })).toBe("hold:unconfirmed");
    expect(c({ kanboUser: { id: "u", canSee: true }, trust: "failed" })).toBe("hold:failed_checks");
    expect(c({ isParticipant: true })).toBe("show:participant");
    expect(c({ isParticipant: true, trust: "unconfirmed" })).toBe("show_unconfirmed:participant");
    expect(c({ isParticipant: true, trust: "failed" })).toBe("hold:failed_checks");
    expect(c({})).toBe("hold:stranger");
    expect(c({ automated: "auto_reply", isParticipant: true })).toBe("drop:auto_reply");
  });
});

describe("an email's text", () => {
  it("subjects", () => {
    expect(cleanSubject("Re: RE: Fwd: FW: AW: WG: TR: RV: Enc: Quote for March", "", "Ann")).toBe("Quote for March");
    expect(cleanSubject("Re[2]: x", "", "Ann")).toBe("x");
    expect(cleanSubject("Fwd:", "\n\n  First line of the body that is quite long and goes on and on and on and on and on and on beyond eighty", "Ann").length).toBe(80);
    expect(cleanSubject("", "", "Ann")).toBe("Email from Ann");
    expect(cleanSubject("a\r\nBcc: x", "", "Ann")).toBe("a Bcc: x");
  });
  it("HTML to text: blocks, lists, links, entities; head, style and script gone", () => {
    const t = htmlToText(`<html><head><title>T</title><style>p{color:red}</style></head><body><p>Hi&nbsp;Ann,</p><div>See <a href="https://x.com/a?b=1&amp;c=2">the doc</a> and <a href="https://y.com">https://y.com</a>.</div><ul><li>one</li><li>two &amp; three</li></ul><script>alert(1)</script><a href="mailto:bo@x.com">bo@x.com</a> 3 &lt; 4 &#x263A; &#9731;</body></html>`);
    expect(t).toBe("Hi Ann,\n\nSee the doc (https://x.com/a?b=1&c=2) and https://y.com.\n\n• one\n• two & three\nbo@x.com 3 < 4 ☺ ☃");
    expect(htmlToText(`<a href="javascript:alert(1)">click</a>`)).toBe("click");
    expect(htmlToText("a < b and c > d")).toBe("a < b and c > d");
  });
  it("HTML: a 1 MB fixture and hostile shapes finish fast [C25]", () => {
    const big = "<div><p>Hello <b>there</b> <a href='https://x.com'>link</a></p></div>".repeat(16_000);
    for (const html of [big, "<".repeat(1_000_000), "<a href=" + "x".repeat(1_000_000), " href=a".repeat(150_000), "<style>".repeat(150_000), " ".repeat(1_000_000) + "x", "&".repeat(1_000_000)]) {
      const t0 = performance.now();
      htmlToText(html);
      stripReply(html);
      expect(performance.now() - t0).toBeLessThan(400);
    }
  });
  it("replies: Gmail, Outlook, Apple Mail, iOS, Android, FR/DE/ES/NL quote headers, signatures", () => {
    expect(stripReply("Sounds good.\n\nOn Mon, 1 Dec 2026 at 09:00, Ann Smith <ann@x.com> wrote:\n> old")).toBe("Sounds good.");
    expect(stripReply("Yes\n\nOn Mon, 1 Dec 2026 at 09:00, Ann Smith <ann@x.com>\nwrote:\n> old")).toBe("Yes");
    expect(stripReply("Done.\n\n________________________________\nFrom: Kanbo <re-x@reply.kanbo.co.uk>\nSent: Monday\nTo: Meg\nSubject: x\nold")).toBe("Done.");
    expect(stripReply("Ok\n-----Original Message-----\nFrom: x")).toBe("Ok");
    expect(stripReply("Merci\n\nLe lun. 1 déc. 2026 à 09:00, Ann <a@x.com> a écrit :\n> x")).toBe("Merci");
    expect(stripReply("Danke\n\nAm Mo., 1. Dez. 2026 um 09:00 Uhr schrieb Ann <a@x.com>:\n> x")).toBe("Danke");
    expect(stripReply("Gracias\n\nEl lun, 1 dic 2026 a las 9:00, Ann (<a@x.com>) escribió:\n> x")).toBe("Gracias");
    expect(stripReply("Bedankt\n\nOp ma 1 dec. 2026 om 09:00 schreef Ann <a@x.com>:\n> x")).toBe("Bedankt");
    expect(stripReply("On it\n\nSent from my iPhone")).toBe("On it");
    expect(stripReply("Fine\n\nGet Outlook for Android")).toBe("Fine");
    expect(stripReply("Thanks\n-- \nMeg\nCEO")).toBe("Thanks");
    expect(stripReply("> quoted only")).toBe("");
    expect(stripReply("Ok\n\nReply to this email to add a comment. Only your new text is added, as you.")).toBe("Ok");
    expect(htmlToText(stripQuotedHtml(`<div dir="ltr">New text</div><div class="gmail_quote"><div>On … wrote:</div><blockquote>old</blockquote></div>`))).toBe("New text");
    expect(htmlToText(stripQuotedHtml(`<p>Mine</p><div id="divRplyFwdMsg">From: x</div>old`))).toBe("Mine");
  });
  it("caps say they cut", () => {
    expect(capText("abc", 10)).toBe("abc");
    const c = capText("x".repeat(100), 50);
    expect(c.length).toBeLessThanOrEqual(50);
    expect(c.endsWith(CUT_NOTE)).toBe(true);
  });
});

describe("attachments [C2][C5][C6]", () => {
  it("blocked extensions, double extensions and case", () => {
    for (const bad of ["a.exe", "invoice.PDF.exe", "x.pdf.js", "report.html", "file.ZIP", "img.svg", "mac.app.tar", "doc.docm", "x.one"]) expect(isBlocked(bad), bad).toBe(true);
    for (const ok of ["a.pdf", "Q3 report.xlsx", "photo.JPG", "notes.txt", "noext"]) expect(isBlocked(ok), ok).toBe(false);
  });
  it("content types from our own list only", () => {
    expect(contentTypeFor("a.PDF")).toBe("application/pdf");
    expect(contentTypeFor("a.jpeg")).toBe("image/jpeg");
    expect(contentTypeFor("a.docx")).toMatch(/wordprocessingml/);
    expect(contentTypeFor("a.heic")).toBe("application/octet-stream");
    expect(contentTypeFor("noext")).toBe("application/octet-stream");
    expect(safeFileName("../..//my report (final).pdf")).toBe("_.._my_report_final_.pdf");
    expect(safeFileName("...hidden")).toBe("hidden");
  });
  it("limits, logos, budget, unconfirmed", () => {
    const MB = 1024 * 1024;
    const f = (name: string, size: number, inline = false) => ({ id: name, filename: name, size, content_disposition: inline ? "inline" : "attachment", download_url: `https://x/${name}` });
    const r = pickAttachments([f("logo.png", 2000, true), f("big.pdf", 11 * MB), f("a.pdf", 9 * MB), f("b.pdf", 9 * MB), f("c.pdf", 9 * MB), f("x.exe", 10), f("d.txt", 100)],
      { trust: "confirmed", budgetLeft: 50 * MB });
    expect(r.keep.map((k) => k.name)).toEqual(["a.pdf", "b.pdf", "d.txt"]);
    expect(r.skipped.map((s) => `${s.name}:${s.reason}`)).toEqual(["logo.png:logo", "big.pdf:too_big", "c.pdf:too_big", "x.exe:blocked"]);
    expect(pickAttachments([f("a.pdf", 10)], { trust: "unconfirmed", budgetLeft: 50 * MB }).skipped[0].reason).toBe("unconfirmed");
    expect(pickAttachments([f("a.pdf", 10 * MB)], { trust: "confirmed", budgetLeft: MB }).skipped[0].reason).toBe("budget");
    expect(pickAttachments(Array.from({ length: 12 }, (_, i) => f(`${i}.txt`, 1)), { trust: "confirmed", budgetLeft: MB }).skipped.map((s) => s.reason)).toEqual(["too_many", "too_many"]);
    expect(pickAttachments([f("a.pdf", 1)], { trust: "confirmed", budgetLeft: MB, skipAll: "unconfirmed" }).keep).toEqual([]);
  });
});
