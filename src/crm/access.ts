/* ============================================================
   KANBO CRM — who may come in, and to which workspace. The same
   questions the app asks at its own gates (App.tsx: approved, not
   suspended, a subscription that has access), answered from the same
   store and the same rule (lib/billing), then the workspaces this
   person is in. Everything here is read with a handful of small
   queries: the CRM never loads Kanbo's tasks to open.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { store } from "../data/store";
import type { Profile, Role, Subscription } from "../data/types";
import { isCrmPath } from "../entryChunks";
import { BILLING_ENABLED, hasAccess } from "../lib/billing";
import { askCrmPlan, crmOpenIn, firstOpen, planNow, useCrmPlan, type CrmPlan } from "../lib/crmPlan";
import { reportError } from "../lib/monitoring";
import { isNative } from "../lib/native";
import { supabase } from "../lib/supabase";
import { lastWorkspaceKey } from "../lib/taskOps";
import { thePhone, tidyCopies } from "./data/copyShelf";

export interface CrmWorkspace {
  id: string; name: string; logoUrl: string | null; role: Role;
  /** 0069: it hasn't got the CRM, which is the paid part of Kanbo. (No `closed`: it has.) */
  closed?: { until: string | null; asked: string | null };
  /** 0069: the last day of its trial */
  trial?: string;
}

export interface Access {
  /** loading · waiting (not approved yet) · suspended · unpaid · none (no workspace of their own team) · guest (only guest places) · ready · failed */
  state: "loading" | "waiting" | "suspended" | "unpaid" | "none" | "guest" | "ready" | "failed";
  uid: string;
  email: string | null;
  /** every workspace of theirs that they're no guest in: the ones whose CRM opens first */
  workspaces: CrmWorkspace[];
  /** the ones they're a guest in, by name, for the page that says so */
  guestOf: string[];
  workspace: CrmWorkspace | null;
  subscription: Subscription | null;
  seats: number;
  offline: boolean;
  /** 0069's switch is on: only some teams have the CRM */
  paid?: boolean;
  retry(): void;
  choose(id: string): void;
  /** its CRM, or the page that says it hasn't got one, is on the screen */
  landed?(id: string): void;
}

interface Loaded { profile: Profile | null; workspaces: CrmWorkspace[]; guestOf: string[]; subscription: Subscription | null; seats: number; admin: boolean }

const readLast = (uid: string): string | null => { try { return localStorage.getItem(lastWorkspaceKey(uid)); } catch { return null; } };
const writeLast = (uid: string, id: string) => { try { localStorage.setItem(lastWorkspaceKey(uid), id); } catch { /* private mode */ } };
export const isOfflineNow = (): boolean => typeof navigator !== "undefined" && navigator.onLine === false;

let named: string | null = null;
/** The workspace a link is about (?ws=, on the links in CRM emails and notifications). Read once and taken off the address,
 *  and kept until it's been used: it's asked for before anyone knows which workspaces are theirs. */
export function namedWorkspace(): string | null {
  try {
    const url = new URL(window.location.href), ws = url.searchParams.get("ws");
    if (ws !== null && isCrmPath(url.pathname)) {
      named = ws || null;
      url.searchParams.delete("ws");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
  } catch { /* not a browser */ }
  return named;
}

/** Kanbo's last workspace, if its CRM is theirs to open; else the first one that is. */
export function pickCrmWorkspace(list: CrmWorkspace[], last: string | null): CrmWorkspace | null {
  return list.find((w) => w.id === last) ?? list[0] ?? null;
}
/** With what the database says of each team's CRM. */
export function withPlan(list: CrmWorkspace[], plan: CrmPlan): CrmWorkspace[] {
  if (!plan.paid) return list;
  const closed = list.filter((w) => !crmOpenIn(plan, w.id)).map((w) => ({ ...w, closed: { until: plan.teams[w.id]?.until ?? null, asked: plan.teams[w.id]?.asked ?? null } }));
  const open = list.filter((w) => crmOpenIn(plan, w.id)).map((w) => { const until = plan.teams[w.id]?.until; return until ? { ...w, trial: until } : w; });
  return [...open, ...closed];
}

/** App's own test (App.tsx "gated"): known to be waiting or suspended. Not knowing never stops anyone. */
export const isGated = (p: Profile | null): boolean => !!p && (p.suspended === true || p.approved === false);

/** Their places, oldest first, split into the ones with a CRM for them and the ones they're only a guest in. */
async function loadPlaces(uid: string): Promise<{ workspaces: CrmWorkspace[]; guestOf: string[]; seats: number }> {
  let ws: { id: string; name: string; logoUrl: string | null; ownerId?: string | null; at: string }[];
  let members: { workspaceId: string | null; userId: string | null; role: Role; status: string }[];
  if (!supabase) {
    const b = await store.bootstrap(null);
    ws = b.workspaces.filter((w) => !!w.id).map((w) => ({ id: w.id as string, name: w.name, logoUrl: w.logoUrl ?? null, ownerId: w.ownerId, at: "" }));
    members = b.members.map((m) => ({ workspaceId: m.workspaceId ?? null, userId: m.userId ?? null, role: m.role, status: m.status }));
  } else {
    // (a sign-in that had run out and couldn't be renewed just now: asked without one, the database says "none", as if they had no workspace)
    const { data: signedIn, error } = await supabase.auth.getSession();
    if (!signedIn.session) throw error ?? new Error("There's no sign-in to ask with");
    const [w, m] = await Promise.all([
      supabase.from("workspaces").select("id,name,logo_url,owner_id,created_at"),
      supabase.from("workspace_members").select("workspace_id,user_id,role,status").eq("user_id", uid).eq("status", "active"),
    ]);
    if (w.error) throw w.error;
    if (m.error) throw m.error;
    type W = { id: string; name: string; logo_url: string | null; owner_id: string | null; created_at: string | null };
    type M = { workspace_id: string; user_id: string | null; role: Role; status: string };
    ws = ((w.data ?? []) as W[]).map((x) => ({ id: x.id, name: x.name, logoUrl: x.logo_url, ownerId: x.owner_id, at: x.created_at ?? "" })).sort((a, b) => a.at.localeCompare(b.at));
    members = ((m.data ?? []) as M[]).map((x) => ({ workspaceId: x.workspace_id, userId: x.user_id, role: x.role, status: x.status }));
  }
  const active = members.filter((m) => m.status === "active");
  const mine = new Map(active.filter((m) => m.userId === uid).map((m) => [m.workspaceId, m.role]));
  const out: CrmWorkspace[] = [];
  const guestOf: string[] = [];
  for (const w of ws) {
    const role = mine.get(w.id) ?? (w.ownerId === uid ? "owner" : undefined);
    if (role === "guest") guestOf.push(w.name);
    else if (role) out.push({ id: w.id, name: w.name, logoUrl: w.logoUrl, role });
  }
  return { workspaces: out, guestOf, seats: BILLING_ENABLED ? await countSeats(active.length) : 1 };
}

/** What a plan would be priced at (the paywall's cards), only asked where billing is on. */
async function countSeats(known: number): Promise<number> {
  if (!supabase) return Math.max(1, known);
  const { count } = await supabase.from("workspace_members").select("id", { count: "exact", head: true }).eq("status", "active").then((r) => r, () => ({ count: null }));
  return Math.max(1, count ?? known);
}

async function loadAll(uid: string): Promise<Loaded> {
  // (a profile that can't be read this time never locks anyone out, as in the app)
  const profileNow = () => store.getProfile(uid).catch((e) => { reportError(e, { op: "crmProfile" }); return null; });
  const paid = BILLING_ENABLED ? store.getSubscription().catch(() => null) : Promise.resolve(null);
  // (which teams have the CRM: nobody waits for it. What was known last opens, and the answer comes behind: useCrmPlan has it)
  let plan = askCrmPlan(uid);
  let [profile, places] = await Promise.all([profileNow(), loadPlaces(uid)]);
  // Someone invited who came straight here: their invite is claimed the first time Kanbo opens, and
  // that's what approves the account and puts them in the workspace. Claim it, then look once more.
  if (supabase && (isGated(profile) || places.workspaces.length === 0)) {
    const { error } = await supabase.rpc("claim_invites").then((r) => r, (e: unknown) => ({ error: e }));
    if (!error) {
      plan = plan.then(() => askCrmPlan(uid));      // (the team they've just joined wasn't in that answer)
      [profile, places] = await Promise.all([profileNow(), loadPlaces(uid)]);
    }
  }
  // a platform admin is always let through, by the profile's flag or by asking the server (as App does)
  let admin = !!profile?.isAdmin && profile.suspended !== true;
  if (isGated(profile) && !admin) {
    admin = await Promise.race([store.amIAdmin().catch(() => false), new Promise<boolean>((r) => setTimeout(() => r(false), 6000))]);
  }
  // (with no team of their own there's no CRM to hold up, and what's said then goes by it)
  if (!places.workspaces.length && planNow(uid).plan.paid) await plan;
  return { profile, ...places, subscription: await paid, admin };
}

/** What's left to say before the CRM opens. In the app's order: approval, then paying, then the workspace. */
export function accessState(l: Pick<Loaded, "profile" | "admin" | "subscription" | "workspaces" | "guestOf">): Exclude<Access["state"], "loading" | "failed"> {
  if (isGated(l.profile) && !l.admin) return l.profile!.suspended === true ? "suspended" : "waiting";
  if (l.subscription && !hasAccess(l.subscription)) return "unpaid";
  if (l.workspaces.length === 0) return l.guestOf.length ? "guest" : "none";
  return "ready";
}

/** The last answer, kept while the page is open: coming back from Kanbo opens at once and checks again behind.
 *  (It only decides what's drawn. What anyone may read or change is the database's to say, every time.) */
let known: { uid: string; loaded: Loaded } | null = null;
export const __forgetAccess = () => { known = null; };
/** In the app it's kept on the phone as well, so that the CRM opens without a signal, and at once with one. (Signing out clears it: lib/crmLocal.ts.) */
const KEPT = "kanbo-crm-access";
function kept(uid: string): Loaded | null {
  if (known?.uid === uid) return known.loaded;
  if (!isNative()) return null;
  try { const k = JSON.parse(localStorage.getItem(KEPT) ?? "null") as { uid: string; loaded: Loaded } | null; return k?.uid === uid && Array.isArray(k.loaded?.workspaces) ? k.loaded : null; } catch { return null; }
}
function keep(uid: string, loaded: Loaded): void {
  known = { uid, loaded };
  if (!isNative()) return;
  const p = loaded.profile;
  try { localStorage.setItem(KEPT, JSON.stringify({ uid, loaded: { ...loaded, profile: p && { approved: p.approved, suspended: p.suspended } } })); } catch { /* storage full or blocked */ }
  const shelf = thePhone(), theirs = accessState(loaded);
  if (shelf) void tidyCopies(shelf, uid, theirs === "ready" || theirs === "unpaid" ? loaded.workspaces.map((w) => w.id) : []).catch(() => { /* next time */ });
}
/** Kanbo's own admin, who sets up its Google connection: not a workspace's. */
export const isKanboAdmin = (): boolean => !!known?.loaded.admin;

export function useCrmAccess(): Access {
  const { user } = useAuth();
  const uid = user?.id ?? "";
  // (with no CRM to open last time, there's nothing to open at once: they may be back from making a workspace)
  const [loaded, setLoaded] = useState<Loaded | null>(() => { const l = kept(uid); return l?.workspaces.length ? l : null; });
  const plan = useCrmPlan(uid);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(namedWorkspace);
  const [tries, setTries] = useState(0);
  const alive = useRef(0);

  useEffect(() => {
    if (!uid) return;
    const run = ++alive.current;
    setFailed(false);
    loadAll(uid).then(
      (l) => { keep(uid, l); if (alive.current === run) setLoaded(l); },
      (e: unknown) => { if (alive.current !== run) return; if (!isOfflineNow()) reportError(e, { op: "crmAccess" }); setFailed(true); },
    );
    return () => { alive.current++; };
  }, [uid, tries]);

  // they came by a link to one workspace's CRM: from now on that's the one they're in, here and in Kanbo
  useEffect(() => {
    if (!loaded || !named) return;
    const ws = named; named = null;
    if (loaded.workspaces.some((w) => w.id === ws)) writeLast(uid, ws);
  }, [loaded, uid]);

  const retry = useCallback(() => { setLoaded(null); setTries((n) => n + 1); }, []);
  // offline when it failed: try again by itself the moment the connection is back (behind what's open, if it is)
  const open = !!loaded;
  useEffect(() => {
    if (!failed) return;
    const again = () => { if (open) setTries((n) => n + 1); else retry(); };
    window.addEventListener("online", again);
    return () => window.removeEventListener("online", again);
  }, [failed, open, retry]);

  // (asked for before anyone knows which are theirs, by a notice that opened the app: remembered once that's known, as for a link)
  const choose = useCallback((id: string) => { if (loaded) writeLast(uid, id); else named = id; setPicked(id); }, [uid, loaded]);

  // where they are: when its trial ends under them they stay, on its page, and aren't moved into another team's CRM. (Not while that
  // is still on its way: the answer may be that another team's is the one that opens)
  const here = useRef<string | null>(null), landed = useCallback((id: string) => { here.current = id; }, []);
  return useMemo<Access>(() => {
    const base = { uid, email: user?.email ?? null, retry, choose, landed };
    if (!loaded) return { ...base, state: failed ? "failed" : "loading", workspaces: [], guestOf: [], workspace: null, subscription: null, seats: 1, offline: failed && isOfflineNow() };
    const workspaces = withPlan(loaded.workspaces, plan), last = readLast(uid);
    return {
      ...base, state: accessState(loaded), workspaces, guestOf: loaded.guestOf, paid: plan.paid,
      // (one they chose, or came by a link to, shows its page even when it's closed)
      workspace: workspaces.find((w) => w.id === picked) ?? (plan.paid ? workspaces.find((w) => w.id === here.current) : undefined) ?? pickCrmWorkspace(workspaces, firstOpen(plan, workspaces.map((w) => w.id), last) ?? last),
      subscription: loaded.subscription, seats: loaded.seats, offline: false,
    };
  }, [uid, user?.email, loaded, failed, picked, plan, retry, choose, landed]);
}
