/* ============================================================
   KANBO — people who make an account by themselves (0068). Is the door
   open (one public yes or no), come in if it is, and what the database
   says about what stays closed until the account is approved. Until 0068
   has run, and whenever there's no answer, everything is as it was: you
   ask for access and wait.
   ============================================================ */
import { useEffect, useState } from "react";
import { supabase } from "./supabase";

const HEARD = "kanbo-door", WAIT_MS = 4000;
/** What this browser heard last, so the page doesn't change under somebody who comes back. */
export const doorHeard = (): boolean | null => { try { const v = localStorage.getItem(HEARD); return v === "open" ? true : v === "shut" ? false : null; } catch { return null; } };
const note = (open: boolean) => { try { localStorage.setItem(HEARD, open ? "open" : "shut"); } catch { /* storage blocked */ } return open; };

/** One of the door's questions; null when there's no answer in time. */
async function ask(fn: string): Promise<unknown> {
  if (!supabase) return null;
  let timer = 0;
  try {
    const late = new Promise<null>((ok) => { timer = window.setTimeout(() => ok(null), WAIT_MS); });
    const out = await Promise.race([supabase.rpc(fn), late]);
    return out && !out.error ? out.data : null;
  } catch { return null; } finally { window.clearTimeout(timer); }
}

/** Does a new account start at once today? */
export function useDoorOpen(): boolean {
  const [open, setOpen] = useState(() => !!supabase && doorHeard() === true);
  useEffect(() => {
    let alive = true;
    void ask("door_open").then((a) => { if (alive) setOpen(note(a === true)); });
    return () => { alive = false; };
  }, []);
  return open;
}

/** Somebody signed in whose account waits: in, if the door is open to them. */
export const knock = async (): Promise<boolean> => (await ask("door_knock")) === true;

export interface MyDoor { new: boolean; asked: boolean }
/** Did I come by myself and nobody has approved me yet, and have I asked? */
export async function myDoor(): Promise<MyDoor> {
  const a = (await ask("my_door")) as Partial<MyDoor> | null;
  return { new: a?.new === true, asked: a?.asked === true };
}

/** The database's own sentence for something that isn't open to a new account yet; null for any other error. */
export function notYet(e: unknown): string | null {
  const err = e as { code?: unknown; message?: unknown } | null;
  return err?.code === "KB068" && typeof err.message === "string" ? err.message : null;
}

export const FILES_FULL = "A new account can keep 200 MB of files. Delete some, or ask for your account to be approved in Settings, under Account.";
/** A file the store wouldn't take: when that's because a new account's space is full, say so. */
export async function fileError<E>(e: E): Promise<E | Error> {
  return /row-level security|unauthorized/i.test(String((e as { message?: unknown } | null)?.message ?? "")) && (await myDoor()).new ? new Error(FILES_FULL) : e;
}
