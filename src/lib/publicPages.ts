/** The website's own pages for anybody, signed in or not (components/Legal.tsx). Their addresses are in the app stores,
 *  at Google and in emails: they stay as they are, and nothing in the app takes one of them for itself. */
export const PUBLIC_PAGES = ["/privacy", "/terms", "/support", "/delete-account"] as const;
export type PublicPage = (typeof PUBLIC_PAGES)[number];
export const publicPageOf = (path: string): PublicPage | null => PUBLIC_PAGES.find((p) => p === path.replace(/\/+$/, "")) ?? null;
