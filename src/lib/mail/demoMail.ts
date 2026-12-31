/* ============================================================
   KANBO — Mail in the demo: two example mailboxes, in memory for
   the page session (like the rest of demo mode). Fictional people.
   ============================================================ */
import type { MailAccount, MailDraft, MailMessage, MailOp, MailThreadRow } from "./mailApi";

type DemoThread = MailThreadRow & { account: string; category: "primary" | "promotions" | "updates"; sent?: boolean; spam?: boolean; trash?: boolean; messages: MailMessage[] };

const HOUR = 3_600_000;
const ACCOUNTS: MailAccount[] = [
  { id: "demo-mail-work", provider: "google", accountEmail: "you@northwind.example" },
  { id: "demo-mail-home", provider: "google", accountEmail: "you.personal@gmail.com" },
];

function msg(id: string, fromName: string, from: string, to: string, hoursAgo: number, subject: string, text: string, html = ""): MailMessage {
  return {
    id, from: { name: fromName, email: from }, to: [{ name: "", email: to }], cc: [], date: Date.now() - hoursAgo * HOUR,
    subject, snippet: text.replace(/\s+/g, " ").slice(0, 140), html, text, attachments: [], unread: false,
  };
}

function seed(): DemoThread[] {
  const me = ACCOUNTS[0].accountEmail;
  const t = (id: string, category: DemoThread["category"], messages: MailMessage[], extra: Partial<DemoThread> = {}): DemoThread => {
    const last = messages[messages.length - 1];
    return {
      id, account: ACCOUNTS[0].id, category, messages, subject: messages[0].subject, snippet: last.snippet, date: last.date,
      count: messages.length, participants: [...new Map(messages.map((m) => [m.from!.email, m.from!])).values()].filter((p) => p.email !== me).slice(0, 5),
      unread: false, starred: false, attachment: false, inInbox: true, draft: false, ...extra,
    };
  };
  return [
    t("d1a2b3c4d5e6", "primary", [
      msg("m11", "You", me, "maya@harbourlane.example", 30, "Kick-off next week", "Hi Maya, great to meet you. Shall we do Wednesday at 10?"),
      msg("m12", "Maya Okafor", "maya@harbourlane.example", me, 2, "Re: Kick-off next week", "Wednesday at 10 works. I'll bring the brief and the budget so we can agree the first milestones.",
        "<p>Wednesday at 10 works.</p><p>I'll bring the <b>brief</b> and the <b>budget</b> so we can agree the first milestones.</p><p>Maya</p>"),
    ], { unread: true }),
    t("e1f2a3b4c5d6", "primary", [
      msg("m21", "Leo Brandt", "leo@finchcapital.vc", me, 5, "Quarterly update — draft numbers", "Here are the draft numbers for the quarter. Revenue is up 18% and churn is down. Could you check the pipeline slide before Friday?"),
    ], { attachment: true, unread: true, starred: true }),
    t("f1a2b3c4d5e7", "primary", [
      msg("m31", "Priya Shah", "priya@studio-ap.example", me, 26, "Website copy", "I've left comments on the homepage copy. Mostly small things; the pricing section needs a rethink."),
    ]),
    t("a9b8c7d6e5f4", "promotions", [
      msg("m41", "The Weekly Brief", "news@weeklybrief.example", me, 8, "Five ideas for calmer Mondays", "This week: how teams plan less and finish more, plus a reading list."),
    ], { unread: true }),
    t("b9a8c7d6e5f4", "updates", [
      msg("m51", "Ledgerly", "no-reply@ledgerly.example", me, 3, "Invoice INV-2041 was paid", "Harbour Lane paid invoice INV-2041 (£4,200.00)."),
    ], { unread: true }),
    t("c9b8a7d6e5f4", "updates", [
      msg("m61", "Calendar", "calendar@northwind.example", me, 50, "Accepted: Design review @ Thu 14:00", "Priya Shah has accepted this invitation."),
    ]),
    t("d9c8b7a6e5f4", "primary", [
      msg("m71", "You", me, "sam@makers.example", 70, "Proposal for the spring launch", "Hi Sam, attached is the proposal we discussed. Happy to talk it through this week."),
    ], { sent: true, inInbox: false }),
  ];
}

let threads: DemoThread[] | null = null;
/** tests: back to the example mailboxes as seeded */
export const resetDemoMail = () => { threads = null; };
const all = () => (threads ??= seed());
const VIEW: Record<string, (t: DemoThread) => boolean> = {
  important: (t) => t.inInbox && t.category === "primary",
  news: (t) => t.inInbox && t.category === "promotions",
  notifications: (t) => t.inInbox && t.category === "updates",
  all: (t) => t.inInbox,
  starred: (t) => t.starred,
  sent: (t) => !!t.sent || t.messages.some((m) => m.from?.email === ACCOUNTS[0].accountEmail),
  drafts: () => false,
  spam: (t) => !!t.spam,
  bin: (t) => !!t.trash,
};
const row = ({ account: _a, category: _c, sent: _s, spam: _sp, trash: _t, messages: _m, ...r }: DemoThread): MailThreadRow => ({ ...r });

export const demoMail = {
  accounts: async (): Promise<MailAccount[]> => ACCOUNTS.slice(),
  disconnect: (_id: string) => { /* the demo keeps its example mailboxes */ },
  async threads(accountId: string, view: string, q: string) {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const custom = view.startsWith("q:") ? view.slice(2).toLowerCase().split(/\s+/).filter(Boolean) : null;
    const pick = custom ? () => true : VIEW[view] ?? VIEW.all;
    const list = all().filter((t) => t.account === accountId && !(t.trash && view !== "bin") && !(t.spam && view !== "spam"))
      .filter((t) => (q && view === "all" ? true : pick(t)))
      .filter((t) => [...(custom ?? []), ...words].every((w) => `${t.subject} ${t.snippet} ${t.participants.map((p) => `${p.name} ${p.email}`).join(" ")}`.toLowerCase().includes(w.replace(/^from:|^subject:/, ""))))
      .sort((a, b) => b.date - a.date);
    return { threads: list.map(row), nextPage: null };
  },
  async counts(accountId: string): Promise<Record<string, number>> {
    const mine = all().filter((t) => t.account === accountId && !t.trash && !t.spam);
    const unread = (v: string) => mine.filter((t) => t.unread && VIEW[v](t)).length;
    return { important: unread("important"), news: unread("news"), notifications: unread("notifications"), all: unread("all"), spam: 0, drafts: 0 };
  },
  async thread(accountId: string, id: string): Promise<MailMessage[]> {
    const t = all().find((x) => x.id === id && x.account === accountId);
    return t ? t.messages.map((m) => ({ ...m })) : [];
  },
  modify(accountId: string, ids: string[], op: MailOp) {
    for (const t of all()) {
      if (t.account !== accountId || !ids.includes(t.id)) continue;
      if (op === "archive") t.inInbox = false;
      if (op === "inbox") t.inInbox = true;
      if (op === "read") t.unread = false;
      if (op === "unread") t.unread = true;
      if (op === "star") t.starred = true;
      if (op === "unstar") t.starred = false;
      if (op === "spam") { t.spam = true; t.inInbox = false; }
      if (op === "notspam") { t.spam = false; t.inInbox = true; }
      if (op === "trash") t.trash = true;
      if (op === "untrash") t.trash = false;
    }
  },
  send(accountId: string, d: MailDraft) {
    const me = ACCOUNTS.find((a) => a.id === accountId)?.accountEmail ?? ACCOUNTS[0].accountEmail;
    const m = msg(`m${all().length}${Date.now() % 1000}`, "You", me, d.to, 0, d.subject, d.text);
    const t = d.threadId ? all().find((x) => x.id === d.threadId) : undefined;
    if (t) { t.messages.push(m); t.count = t.messages.length; t.snippet = m.snippet; t.date = m.date; return; }
    all().push({ id: `dd${Date.now().toString(16)}`, account: accountId, category: "primary", sent: true, messages: [m], subject: d.subject, snippet: m.snippet,
      date: m.date, count: 1, participants: [{ name: "", email: d.to }], unread: false, starred: false, attachment: false, inInbox: false, draft: false });
  },
};
