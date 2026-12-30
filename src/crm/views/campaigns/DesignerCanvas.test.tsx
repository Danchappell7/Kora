/* The email in the middle of the designer: a tall picture is all there, and an empty one says where it can come from. */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Block, ImageBlock } from "../../../../supabase/functions/_shared/campaigns/types";
import { lookOf } from "./blocks";
import { Blocks, type CanvasApi, type CanvasProps } from "./DesignerCanvas";

afterEach(cleanup);
const api = (o: Partial<CanvasApi> = {}): CanvasApi => ({ press: vi.fn(), tap: vi.fn(), change: vi.fn(), grab: vi.fn(), add: vi.fn(), tool: vi.fn(), file: vi.fn(), again: vi.fn(), drop: vi.fn(), ...o });
const open = (block: Block, o: Partial<CanvasProps> = {}) => render(<Blocks blocks={[block]} look={lookOf(null)} tokens={[]} width={600} api={api()} sel={null} writing={null} problems={new Map()} uploads={{}} drop={null} adding={null} lifted={null} {...o} />);
const EMPTY: ImageBlock = { id: "p", type: "image", url: "", alt: "" }, AT = "https://pictures.kanbo.example/";
/** What's drawn, in its own corner of the page. */
const inside = (el: Element): ParentNode => [...el.querySelectorAll("*")].find((x) => x.shadowRoot)?.shadowRoot ?? el;

describe("a tall picture", () => {
  it("shows all of its pieces, one under the other", () => {
    const { container } = open({ ...EMPTY, url: `${AT}1.jpg`, alt: "January at Northwind", w: 1200, h: 1700, more: [{ url: `${AT}2.jpg`, w: 1200, h: 1650 }, { url: `${AT}3.jpg`, w: 1200, h: 400 }] });
    const all = [...inside(container).querySelectorAll("img")];
    expect(all.map((x) => [x.getAttribute("src"), x.alt])).toEqual([[`${AT}1.jpg`, "January at Northwind"], [`${AT}2.jpg`, ""], [`${AT}3.jpg`, ""]]);
    expect(new Set(all.map((x) => x.closest("tr"))).size).toBe(3);
  });
});

describe("an empty picture", () => {
  it("can be chosen from Canva, where the page offers that, without its block being pressed as well", () => {
    const canva = vi.fn(), a = api({ canva });
    open(EMPTY, { api: a });
    const button = screen.getByRole("button", { name: "Choose from Canva" });
    fireEvent.pointerDown(button); fireEvent.click(button);
    expect(canva.mock.calls).toEqual([["p"]]); expect(a.press).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByText("Drop a picture here")); expect(a.press).toHaveBeenCalledTimes(1);
  });
  it("says nothing of it anywhere else, nor in an email that can only be read", () => {
    open(EMPTY); expect(screen.getByText("Choose one")).toBeInTheDocument(); expect(screen.queryByText("Choose from Canva")).toBeNull(); cleanup();
    open(EMPTY, { api: api({ canva: vi.fn() }), readOnly: true }); expect(screen.queryByText("Choose from Canva")).toBeNull();
  });
});
