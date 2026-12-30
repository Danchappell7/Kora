/* Tests only: a Canva that's connected and quick, and files like the ones people bring in. */
import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import type { TestCrm } from "../../data/testkit";
import { zip } from "../../lib/xlsx";

type Ask = Parameters<TestCrm["backend"]["mktCanvaExport"]>[0];
/** Theirs, connected. `quick`: what's asked for is made by the time the answer comes. */
export function connected(t: TestCrm, quick = true): void {
  void t.backend.mktCanvaStart();
  const ask = t.backend.mktCanvaExport.bind(t.backend);
  vi.spyOn(t.backend, "mktCanvaExport").mockImplementation(async (a) => { let j = await ask(a); while (quick && !j.ready) j = await ask({ job: j.job }); return j; });
}
/** The same, but for what `first` has to say about a question. */
export function but(t: TestCrm, first: (a: Ask) => void): void {
  const ask = vi.mocked(t.backend.mktCanvaExport), real = ask.getMockImplementation()!;
  ask.mockImplementation(async (a) => { first(a); return real(a); });
}
/** Whole designs that were asked for (their small pictures, to choose by, aren't). */
export const asked = (t: TestCrm): Ask[] => vi.mocked(t.backend.mktCanvaExport).mock.calls.map(([a]) => a).filter((a) => "design" in a && !a.small);

/** A picture, as far as anybody looks here: its first bytes say so. */
export const png = (words: string): Uint8Array => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new TextEncoder().encode(words)]);
export const file = (name: string, data: string | Uint8Array = png(name), type = ""): File => new File([data as BlobPart], name, { type });
export const zipped = async (files: Record<string, string | Uint8Array>, name = "Spring news.zip"): Promise<File> => file(name, await zip(Object.entries(files).map(([name, data]) => ({ name, data }))), "application/zip");
/** As Canva packs one: a page with two pictures nobody has said anything about, and a button that goes nowhere. */
export const PAGE = '<title>x</title><img src="images/a.png"><p>Spring is here</p><a href="#">Book a place</a><img src="images/b.png">', WHOLE = { "email.html": PAGE, "images/a.png": png("a"), "images/b.png": png("b") };
/** These are chosen in the sheet. */
export function choose(...files: File[]): void { const el = document.querySelector<HTMLInputElement>("[data-kcm-cv=file]")!; Object.defineProperty(el, "files", { value: files, configurable: true }); fireEvent.change(el); }
