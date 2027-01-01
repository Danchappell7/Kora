// @vitest-environment node
// The website's build writes the two files that let its links open the app (vite.config.ts; what's in them: src/lib/appLinks.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import vercel from "../../vercel.json";
import { linkFiles } from "../../src/lib/appLinks";
import { APP_IDS } from "../../supabase/functions/_shared/appIds";
import website from "../../vite.config";

describe("the two files that let links open the app", () => {
  /** What a build writes of its own accord. */
  const written = (): Record<string, string> => {
    const out: Record<string, string> = {}, plugin = (website as any)({ command: "build", mode: "production" }).plugins.flat().find((p: any) => p?.name === "kanbo-phone-links");
    plugin?.generateBundle.call({ emitFile: (f: any) => { out[f.fileName] = f.source; } }); return out;
  };
  const was = { ...APP_IDS };
  afterEach(() => { Object.assign(APP_IDS, was); vi.unstubAllEnvs(); });
  it("are written by the website's build once there's something to say, and never into the app", () => {
    expect(written()).toEqual({});
    Object.assign(APP_IDS, { team: "ABCDE12345", android: [Array(32).fill("AB").join(":")] });
    expect(Object.fromEntries(Object.entries(written()).map(([f, t]) => [f, JSON.parse(t)]))).toEqual(linkFiles(APP_IDS)); expect(Object.keys(written())).toHaveLength(2);
    vi.stubEnv("VITE_NATIVE", "1"); expect(written()).toEqual({});
  });
  it("Apple's has no ending, so the website says what it is", () => expect(vercel.headers.find((h) => h.source === "/.well-known/apple-app-site-association")?.headers).toEqual([{ key: "Content-Type", value: "application/json" }]));
});
