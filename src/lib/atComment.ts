/* KANBO: a task opened for one comment on it (a notice, the Inbox, an email's link, a search): /?task=<id>&comment=<which>. */

/** Which one: by its id, or by when it was written. An Inbox item has no id for the comment it's about, but the database writes both in the
 *  same breath, so their times are the same. Undefined: it isn't here (yet), or it's been deleted. */
export function commentFor<T extends { id: string; createdAt: string; waiting?: boolean }>(thread: readonly T[], which: string): T | undefined {
  const byId = thread.find((c) => c.id === which);
  if (byId || !/^\d{4}-\d\d-\d\dT/.test(which)) return byId;
  const at = Date.parse(which);
  return thread.find((c) => !c.waiting && Date.parse(c.createdAt) === at);
}

const STAY_MS = 2500, LOOK_MS = 100, ROOM = 16;
/** `el` in the middle of `box` (a long one from its first line), and kept there while what's above it is still coming in: files, a cover,
 *  an approval. Until somebody touches the page: then it's theirs. Returns the end of it. */
export function stayAt(el: HTMLElement, box: HTMLElement): () => void {
  const go = () => {
    const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
    const off = a.top - b.top - Math.max(ROOM, (box.clientHeight - a.height) / 2);
    if (Math.abs(off) > 1) box.scrollTop += off;
  };
  const theirs = ["pointerdown", "touchstart", "wheel", "keydown"], from = Date.now();
  const end = () => { clearInterval(again); for (const t of theirs) box.removeEventListener(t, end, true); };
  const again = setInterval(() => { if (!el.isConnected || Date.now() - from > STAY_MS) end(); else go(); }, LOOK_MS);
  for (const t of theirs) box.addEventListener(t, end, { capture: true, passive: true });
  go();
  return end;
}
