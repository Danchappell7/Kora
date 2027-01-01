import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { tidyPhoto, useTakePhoto } from "./TakePhoto";

const w = window as { Capacitor?: unknown };
const inApp = (on: "ios" | "android") => { w.Capacitor = { isNativePlatform: () => true, getPlatform: () => on, nativePromise: async () => ({}) }; };
const got = vi.fn();
function Page({ self }: { self?: boolean }) { const p = useTakePhoto(got, self); return <>{p.take && <button onClick={p.take}>Take a photo</button>}{p.input}</>; }
const raw = () => new File([new Uint8Array(9)], "JPEG_20270101_185012_88.jpg", { type: "image/jpeg" });
beforeEach(() => got.mockReset());
afterEach(() => { delete w.Capacitor; vi.unstubAllGlobals(); });

describe("Take a photo", () => {
  it("is there in the Android app, and opens the camera: an iPhone's picker and a browser's offer it by themselves", () => {
    const { rerender, container } = render(<Page />); expect(container).toBeEmptyDOMElement();
    inApp("ios"); rerender(<Page />); expect(container).toBeEmptyDOMElement();
    inApp("android"); rerender(<Page />);
    const input = screen.getByLabelText("Take a photo", { selector: "input" }), click = vi.spyOn(input as HTMLInputElement, "click").mockImplementation(() => {});
    expect(input).toHaveAttribute("capture", "environment"); expect(input).toHaveAttribute("accept", "image/*");
    fireEvent.click(screen.getByRole("button", { name: "Take a photo" })); expect(click).toHaveBeenCalledTimes(1);
    rerender(<Page self />); expect(input).toHaveAttribute("capture", "user");
  });
  it("hands it over under a name that says when", async () => {
    inApp("android"); render(<Page />);
    await act(async () => { fireEvent.change(screen.getByLabelText("Take a photo", { selector: "input" }), { target: { files: [raw()] } }); });
    await vi.waitFor(() => expect(got).toHaveBeenCalledTimes(1)); expect(got.mock.calls[0][0][0].name).toMatch(/^Photo \d+ \w{3,4} \d{4}, \d\d\.\d\d\.jpg$/);
    await act(async () => { fireEvent.change(screen.getByLabelText("Take a photo", { selector: "input" }), { target: { files: [] } }); }); expect(got).toHaveBeenCalledTimes(1);     // (the camera was closed)
  });
  it("draws it again, smaller, which leaves out where it was taken; one the phone can't draw goes as it is", async () => {
    const sizes: number[][] = [];
    vi.stubGlobal("createImageBitmap", async () => ({ width: 4000, height: 3000, close: () => {} }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: (_: unknown, ...at: number[]) => { sizes.push(at); } } as unknown as CanvasRenderingContext2D);
    const out = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["small"], { type: "image/jpeg" })));
    const day = new Date(2027, 0, 1, 18, 50), small = await tidyPhoto(raw(), day);
    expect([small.name, small.size, sizes]).toEqual(["Photo 1 Jan 2027, 18.50.jpg", 5, [[0, 0, 2560, 1920]]]);
    vi.stubGlobal("createImageBitmap", async () => { throw new Error("too big"); });
    expect((await tidyPhoto(raw(), day)).size).toBe(9); out.mockRestore();
  });
});
