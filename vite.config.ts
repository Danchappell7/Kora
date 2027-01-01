/// <reference types="vitest/config" />
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { linkFiles } from "./src/lib/appLinks";
import { buildInfoFromEnv } from "./src/lib/buildInfo";
import { vendorChunk } from "./src/lib/vendorChunks";
import { APP_IDS } from "./supabase/functions/_shared/appIds";

/** The page inside the iPhone and Android app (VITE_NATIVE=1, app/): drawn from edge to edge, with the typeface that's packed in
 *  (app/ci/pack.mjs), and with the website's own rules about what it may load written on it, since there's no server here to send them. */
function nativePage(): Plugin {
  type Rule = { source: string; headers: { key: string; value: string }[] };
  const everywhere = (JSON.parse(readFileSync("vercel.json", "utf8")) as { headers: Rule[] }).headers.find((h) => h.source === "/(.*)")!;
  const rules = everywhere.headers.find((h) => h.key === "Content-Security-Policy")!.value.split(/;\s*/)
    .filter((r) => r && !r.startsWith("frame-ancestors")).join("; ").replace(/ https:\/\/fonts\.\w+\.com/g, ""); // (frame-ancestors only works as a header)
  const swaps: [from: string | RegExp, to: string][] = [
    ['<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${rules}" />`],
    ["initial-scale=1.0", "initial-scale=1.0, viewport-fit=cover"],
    [/\s*<link rel="(manifest|preconnect|canonical|apple-touch-icon)"[^>]*>/g, ""],
    [/\s*<meta (property="og:|name="twitter:|name="(apple-)?mobile-web-app-)[^>]*>/g, ""],
    ["</title>", '</title>\n    <link rel="stylesheet" href="/fonts/inter.css" />'],
  ];
  return { name: "kanbo-native-page", transformIndexHtml: { order: "post", handler: (page) => swaps.reduce((html, [from, to]) => {
    const out = html.replace(from, to);
    if (out === html) throw new Error(`index.html has no ${from} any more`);
    return out;
  }, page) } };
}

/** What tells iPhones and Android phones which of our links open the app (src/lib/appLinks.ts). Written into the website only, each once its
 *  phone's company knows us: until then there's no such file, and every link opens in the browser. */
function phoneLinks(): Plugin {
  return { name: "kanbo-phone-links", apply: "build", generateBundle() { for (const [fileName, what] of Object.entries(linkFiles(APP_IDS))) this.emitFile({ type: "asset", fileName, source: JSON.stringify(what, null, 1) }); } };
}

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
  plugins: [react(), process.env.VITE_NATIVE === "1" ? nativePage() : phoneLinks()],
  // the running build (commit, build time, Vercel environment): Sentry's release
  // tag and /admin › System status. Read through src/lib/buildInfo.ts BUILD_INFO.
  define: {
    __KANBO_BUILD__: JSON.stringify(buildInfoFromEnv(process.env, { isBuild: command === "build" })),
  },
  build: {
    rollupOptions: {
      output: {
        // third-party code in long-lived chunks of its own (src/lib/vendorChunks.ts);
        // the app itself is split by screen with import() (entryChunks.ts, lazyViews.ts)
        manualChunks: vendorChunk,
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    // run tests in demo mode (no Supabase) regardless of a local .env;
    // billing on so the trial/paywall math is exercised by Billing.test.ts
    env: { VITE_SUPABASE_URL: "", VITE_SUPABASE_ANON_KEY: "", VITE_BILLING_ENABLED: "true" },
    coverage: { provider: "v8", reporter: ["text", "html"] },
    // lets `--maxWorkers=N` cap a busy machine on its own (with the default minimum,
    // a small cap fails: "minThreads and maxThreads must not conflict")
    minWorkers: 1,
  },
}));
