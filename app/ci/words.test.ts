// An iPad has the iPhone's app, and nobody who holds one should read "your phone". Whatever is said to them goes by inHand (src/lib/native.ts; Device.swift
// for the iPhone's own code): this reads everything Kanbo says, and finds the places that don't. (A website read on a computer isn't what it's about.)
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const files = (dir: string, kind: RegExp): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => kind.test(f) && !/\.test\.|(^|\/)(build|Pods|node_modules)\//.test(f)).map((f) => `${dir}/${f}`);
const HELD = /\b(this|your|the) phone\b|\bphone contacts\b/i;
/** The ones that do mean a phone: somebody else's, or one beside the computer. */
const MEANT = [
  "Landing.tsx: Capture, plan, and check things off from your phone, tablet, or laptop.",
  "TestEmail.tsx: Look at it on your phone, and press the links.",
  "packPoster.ts: Point your phone's camera at the code",
  "brought.ts: The phone couldn't read it",                                           // (for Kanbo's own log)
  "demoCanva.ts: What to say on the phone",
  "campaignsSendingSuite.ts: for whoever has them on the phone",                      // (the name of a test)
];

/** Every string and every piece of a page in a file, without what's only said about it. */
function said(file: string): string[] {
  const all: string[] = [], page = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const look = (n: ts.Node): void => { if (ts.isStringLiteralLike(n) || ts.isJsxText(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) all.push(n.text); ts.forEachChild(n, look); };
  look(page);
  return all.map((t) => t.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\s+/g, " ").trim());   // (nor what a style sheet says of itself)
}

describe("what Kanbo says to somebody with an iPad in their hands", () => {
  it("the page", () => {
    const named = (f: string) => f.slice(f.lastIndexOf("/") + 1);
    const wrong = files("src", /\.tsx?$/).flatMap((f) => said(f).filter((t) => HELD.test(t) && !MEANT.some((m) => m.startsWith(`${named(f)}: `) && t.includes(m.slice(named(f).length + 2)))).map((t) => `${named(f)}: ${t.slice(0, 160)}`));
    expect(wrong).toEqual([]);
  }, 60_000);
  it("the iPhone's own code", () => {
    const wrong = files("app/ios/App", /\.swift$/).flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).flatMap((l) => l.replace(/\s\/\/.*$/, "").match(/"(?:[^"\\]|\\.)*"/g) ?? []).filter((t) => HELD.test(t) || /\biPhone\b/.test(t)).map((t) => `${f}: ${t}`));
    expect(wrong).toEqual([]);
  });
});
