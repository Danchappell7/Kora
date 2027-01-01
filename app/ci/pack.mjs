// Puts the last things beside the built web app in app/www, before Capacitor copies it into the two phone projects:
// the typeface (on the website it comes from Google's font host; a phone may be offline, and nobody's phone needs to ask Google),
// and the page for a phone whose web view is too old. Takes away what only a website has.   node ci/pack.mjs [another folder than www]
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const www = process.argv[2] ?? "www", at = (p) => new URL("../" + p.replace(/^www/, www), import.meta.url), inter = "node_modules/@fontsource-variable/inter/";
if (!existsSync(at("www/index.html"))) throw new Error("app/www is empty: build Kanbo into it first (VITE_NATIVE=1 npx vite build --outDir app/www)");

mkdirSync(at("www/fonts"), { recursive: true });
const css = readFileSync(at(inter + "opsz.css"), "utf8"), files = [...css.matchAll(/url\(\.\/files\/([\w-]+\.woff2)\)/g)].map((m) => m[1]);
if (!files.length || !css.includes("'Inter Variable'")) throw new Error("the typeface's package looks different now: check " + inter);
for (const f of files) cpSync(at(inter + "files/" + f), at("www/fonts/" + f));
writeFileSync(at("www/fonts/inter.css"), css.replaceAll("'Inter Variable'", "'Inter'").replaceAll("./files/", "./"));
cpSync(at(inter + "LICENSE"), at("www/fonts/LICENSE.txt"));

cpSync(at("old-phone.html"), at("www/old-phone.html"));
for (const f of ["sw.js", "manifest.webmanifest", "og.jpg", "apple-touch-icon.png", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "shortcut-inbox.png", "shortcut-new.png", "shortcut-today.png", "oauth-metadata", "app-version.json", "404.html"]) rmSync(at("www/" + f), { recursive: true, force: true });
console.log(`packed: ${files.length} pieces of the typeface`);
