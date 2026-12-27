import { describe, expect, it } from "vitest";
import type { DocSpan } from "../../../data/types";
import { closedMark, plainFrom } from "./noteMarks";

const typed = (text: string, after = "") => closedMark([{ text: text + after }], text.length);
const plain = (text: string, after = "") => expect(typed(text, after), text).toBeNull();

describe("formatting typed in a line", () => {
  it("bold, italic both ways, and code, the moment the closing mark is typed", () => {
    expect(typed("Send **the price**")).toEqual({ spans: [{ text: "Send " }, { text: "the price", marks: ["b"] }], at: 14 });
    expect(typed("*soon*")).toEqual({ spans: [{ text: "soon", marks: ["i"] }], at: 4 });
    expect(typed("so _soon_")).toEqual({ spans: [{ text: "so " }, { text: "soon", marks: ["i"] }], at: 7 });
    expect(typed("run `a_b * c`")).toEqual({ spans: [{ text: "run " }, { text: "a_b * c", marks: ["code"] }], at: 11 });
    expect(typed("**a** b", " c")).toBeNull();
    expect(typed("say **it**", " now")).toEqual({ spans: [{ text: "say " }, { text: "it", marks: ["b"] }, { text: " now" }], at: 6 });
  });
  it("both at once, as each mark is typed", () => {
    plain("***both*");
    const b = typed("***both**")!;
    expect(b.spans).toEqual([{ text: "*" }, { text: "both", marks: ["b"] }]);
    expect(closedMark([...b.spans, { text: "*" }], 6)).toEqual({ spans: [{ text: "both", marks: ["b", "i"] }], at: 4 });
  });
  it("waits for the last star, and takes the nearest opening one", () => {
    for (const t of ["**bold*", "** bold**", "**bold **", "****", "**", "*", "``", "` `", "_ _", "* a*", "*a *"]) plain(t);
    expect(typed("a ** b **c**")!.spans).toEqual([{ text: "a ** b " }, { text: "c", marks: ["b"] }]);
  });
  it("leaves snake_case, sums and addresses alone", () => {
    for (const t of ["snake_case_", "my_snake_", "2*3*", "https://x.example/a_b_", "__init_", "__init__"]) plain(t);
    plain("_foo_", "bar");
  });
  it("not in code, and not across a name", () => {
    expect(closedMark([{ text: "a *b", marks: ["code"] }, { text: "*" }], 5)).toBeNull();
    const dana: DocSpan = { text: "@Dana", mention: "u-1" };
    expect(closedMark([{ text: "**Ask " }, dana, { text: "**" }], 13)).toBeNull();
    expect(closedMark([dana, { text: " **now**" }], 13)!.spans).toEqual([dana, { text: " " }, { text: "now", marks: ["b"] }]);
  });
  it("what's typed next is plain", () => {
    expect(plainFrom([{ text: "Send " }, { text: "it now", marks: ["b"] }, { text: "." }], 7, 11)).toEqual([{ text: "Send " }, { text: "it", marks: ["b"] }, { text: " now." }]);
  });
});
