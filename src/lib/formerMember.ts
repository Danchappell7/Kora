/* ============================================================
   KANBO — "Former member": what stays with a team when somebody has
   deleted their account says this in place of their name (database
   update 0067). It's nobody's name: it has no first word to call them
   by, and there's nobody behind it to open, mention or block.
   ============================================================ */
export const FORMER_MEMBER = "Former member";

export const isFormer = (name: string | null | undefined): boolean => name?.trim() === FORMER_MEMBER;

/** "Maya" for Maya Lin; "Former member" stays whole. */
export const firstNameOf = (name: string): string => (isFormer(name) ? FORMER_MEMBER : name.trim().split(/\s+/)[0] || name);
