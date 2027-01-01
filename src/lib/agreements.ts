/* ============================================================
   KANBO — what a person agreed to, kept with their account and
   nobody else's to read (database update 0064, agree_to).

   The Terms, once (components/TermsAsk): asleep while TERMS_VERSION
   is null, and without 0064.

   Kanbo's AI, in the phone app only: the answer given on a phone
   (components/AiAsk, Settings › Appearance) is the person's, not the
   phone's. It's told to the server, whose AI refuses the app without
   it (supabase/functions/_shared/aiYes.ts), and another phone of
   theirs takes it over. The website's switch stays the browser's own.
   ============================================================ */
import { aiUnasked, answerAi, loadAppearance } from "./appearance";
import { fromPhone, isNative } from "./native";
import { supabase } from "./supabase";
import { TERMS_VERSION } from "./termsVersion";

/** The date of the words in AiAsk: what a yes was said to. */
export const AI_VERSION = "2026-12-31";

interface Agreed { terms: string | null; ai: string | null }
const MISSING = ["42P01", "42883", "PGRST202", "PGRST205"];
const within = <T>(ms: number, p: PromiseLike<T>): Promise<T | null> => Promise.race([Promise.resolve(p).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
const offline = (): boolean => navigator.onLine === false;

/** "none": the database has no place for it (before 0064). null: no answer. */
async function ask(uid: string): Promise<Agreed | "none" | null> {
  if (!supabase || offline()) return null;
  try {
    const a = await supabase.from("user_agreements").select("what,version").eq("user_id", uid);
    if (a.error) return MISSING.includes(a.error.code ?? "") ? "none" : null;
    const of = (what: string) => ((a.data ?? []) as { what: string; version: string }[]).find((r) => r.what === what)?.version ?? null;
    return { terms: of("terms"), ai: of("ai") };
  } catch { return null; }
}
/** (the Terms and the AI ask at the same moment, as Kanbo opens: once is enough) */
let asking: { uid: string; answer: Promise<Agreed | "none" | null> } | null = null;
function agreed(uid: string): Promise<Agreed | "none" | null> {
  if (asking?.uid === uid) return asking.answer;
  const mine = asking = { uid, answer: ask(uid) };
  void mine.answer.finally(() => { if (asking === mine) asking = null; });
  return mine.answer;
}

/* ---------------- the Terms ---------------- */

const KEY = "kanbo-agreed";        // (auth/localData drops it as they sign out)
const ASK_MS = 4000;
const keep = (uid: string, version: string): void => { try { localStorage.setItem(KEY, JSON.stringify({ uid, version })); } catch { /* asked of the server the next time too */ } };

/** Nothing to ask, as far as this device knows: they've agreed here, or nobody is asked. */
export function termsDone(uid: string): boolean {
  if (!TERMS_VERSION || !supabase) return true;
  try { const k = JSON.parse(localStorage.getItem(KEY) || "null") as { uid?: unknown; version?: unknown } | null; return k?.uid === uid && typeof k.version === "string" && k.version >= TERMS_VERSION; } catch { return false; }
}
/** Do they still have to agree? No answer in time is a no: Kanbo opens, and asks the next time. */
export async function termsWanted(uid: string): Promise<boolean> {
  if (termsDone(uid)) return false;
  const a = await within(ASK_MS, agreed(uid));
  if (!a || a === "none") return false;
  // (an app that's older than what they agreed to on the website has nothing to add)
  if (a.terms && a.terms >= TERMS_VERSION!) { keep(uid, a.terms); return false; }
  return askedNow = true;
}
let askedNow = false;
/** Were they asked as Kanbo opened this time? Then the AI's question waits for the next. */
export const termsAsked = (): boolean => askedNow;
/** "gone": it can't be kept at all, which isn't theirs to solve. "failed": worth another go. */
export async function agreeTerms(uid: string): Promise<"done" | "gone" | "failed"> {
  if (!supabase || !TERMS_VERSION) return "gone";
  const a = await within(10_000, supabase.rpc("agree_to", { p_what: "terms", p_version: TERMS_VERSION }));
  if (!a) return "failed";
  if (a.error) return MISSING.includes(a.error.code ?? "") ? "gone" : "failed";
  keep(uid, TERMS_VERSION);
  return "done";
}

/* ---------------- the AI's yes, in the app ---------------- */

/** What was last said about the AI on this phone, and whether the server has it. */
interface Said { uid: string; yes: boolean; sent: boolean }
/** Under each person's own id, and it stays when somebody else signs in here (auth/localData drops the answer itself): an "off" that was said without a
 *  connection is told as soon as they're back, before the account's older yes can count again. */
const SAID = "kanbo-ai-said:";
const AGAIN_MS = 5 * 60_000, REST_MS = 60_000;
const said = (uid: string): Said | null => { try { const s = JSON.parse(localStorage.getItem(SAID + uid) || "null") as Partial<Said> | null; return s?.uid === uid && typeof s.yes === "boolean" ? { uid, yes: s.yes, sent: s.sent === true } : null; } catch { return null; } };
const note = (s: Said): void => { try { localStorage.setItem(SAID + s.uid, JSON.stringify(s)); } catch { /* blocked: it's said again the next time */ } };

let owner: string | null = null, failedAt = 0, line: Promise<unknown> = Promise.resolve(), first: Promise<boolean> = Promise.resolve(true);
/** one after the other, so that the last thing said is the last to arrive */
const inLine = <T>(go: () => Promise<T>): Promise<T> => { const next = line.then(go, go); line = next.catch(() => {}); return next; };
const listeners = new Set<(ai: boolean) => void>();

/** Tell the server what it hasn't heard. False: it still hasn't. */
async function tell(uid: string): Promise<boolean> {
  for (let s = said(uid); s && !s.sent; s = said(uid)) {
    if (owner !== uid || offline()) return false;
    const a = await within(10_000, supabase!.rpc("agree_to", { p_what: "ai", p_version: s.yes ? AI_VERSION : null }));
    if (!a || a.error) { failedAt = Date.now(); return false; }
    if (said(uid)?.yes === s.yes) { note({ ...s, sent: true }); return true; }   // (changed again meanwhile: once more)
  }
  return true;
}
/** What's said on this phone goes up first; then what the account says counts here too. True: both are known to agree. */
async function look(uid: string): Promise<boolean> {
  const here = (): boolean | null => (aiUnasked() ? null : loadAppearance().ai !== false);
  if (here() && !said(uid)) note({ uid, yes: true, sent: false });
  // (an answer that was asked for before this had arrived wouldn't know of it)
  const news = said(uid)?.sent === false;
  if (!(await tell(uid))) return false;
  const a = await (news ? ask(uid) : agreed(uid)), s = said(uid);
  if (!a || a === "none" || owner !== uid || (s && !s.sent)) return false;
  const yes = a.ai !== null;
  if (yes !== (here() ?? false)) { answerAi(yes); note({ uid, yes, sent: true }); listeners.forEach((f) => f(yes)); }
  // (they said no on this phone before, and somebody else has been here since: they aren't asked again)
  else if (!yes && here() === null && s?.yes === false) { answerAi(false); listeners.forEach((f) => f(false)); }
  return true;
}
/** While somebody is signed in, in the app. Returns the end of it. */
export function keepAgreements(uid: string | null): () => void {
  owner = uid; failedAt = 0;
  if (!uid || !supabase || !isNative()) { first = Promise.resolve(true); return () => { if (owner === uid) owner = null; }; }
  let at = 0;
  const go = () => { at = Date.now(); return inLine(() => look(uid)).catch(() => false); };
  const again = () => { void go(); }, seen = () => { if (document.visibilityState === "visible" && Date.now() - at > AGAIN_MS) void go(); };
  first = go();
  window.addEventListener("online", again); document.addEventListener("visibilitychange", seen);
  return () => { window.removeEventListener("online", again); document.removeEventListener("visibilitychange", seen); if (owner === uid) owner = null; };
}
/** They've answered on this phone, or moved the switch in Settings. */
export function keepAiAnswer(yes: boolean): void {
  const uid = owner;
  if (!uid || !supabase || !isNative() || said(uid)?.yes === yes) return;
  note({ uid, yes, sent: false });
  void inLine(() => tell(uid));
}
/** The answer came from another phone of theirs. Returns the end of listening. */
export function onAiAnswer(f: (ai: boolean) => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }
/** May they be asked on this phone? Only once it's known that they haven't said yes on another. */
export const aiMayAsk = (): Promise<boolean> => first;

/** What the app puts beside everything it asks the AI, so the server can look for their yes. Nothing on the website.
 *  A yes that's still on its way gets there first. */
export async function fromPhoneAi(): Promise<{ from?: "phone" }> {
  const uid = owner;
  if (!isNative()) return {};
  if (uid && supabase && said(uid)?.sent === false && Date.now() - failedAt > REST_MS) await within(5000, inLine(() => tell(uid)));
  return fromPhone();
}

/** The AI wasn't asked: the server finds no yes on their account (taken back on another phone). Then the switch here is wrong, and is put right. */
export function aiRefused(): void { const uid = owner; if (uid && supabase && isNative()) void inLine(() => look(uid)).catch(() => {}); }

/** For tests: as at the start. */
export function __resetAgreementsForTests(): void { owner = null; failedAt = 0; asking = null; askedNow = false; line = Promise.resolve(); first = Promise.resolve(true); listeners.clear(); }
