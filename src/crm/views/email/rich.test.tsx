import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ThreadMessage } from "../../data/backend";
import { refuseFile } from "./files";
import { forwardSubject, quoteOf } from "./quote";
import { addWords, fillHtml, isFormatted, RichView, withWords } from "./rich";
import type { TokenScope } from "./tokens";

const scope = (vars: Record<string, string>): TokenScope => ({ ctx: { attrs: () => [], attrBySlug: () => undefined } as never, row: null, vars: vars as never });
const message = (p: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: "m1", from: { name: "Ann Lee", email: "ann@acme.test" }, to: [{ name: "Ben", email: "ben@us.test" }], cc: [], at: "2026-12-03T10:00:00.000Z", subject: "Terms", text: "One\n\nTwo", html: null, attachments: [], ...p });

describe("formatted words", () => {
  it("are drawn as our own elements: nothing that runs, no pictures, no odd links", () => {
    const { container } = render(<RichView html={'<p>Hi <b>Ann</b> <img src="https://t.test/x.png"><script>window.hacked=1</script><a href="javascript:alert(1)">no</a> <a href="https://acme.test/x">yes</a></p>'} />);
    expect(container.querySelector("img, script")).toBeNull();
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://acme.test/x"]);
    expect(container.querySelector("strong")).toHaveTextContent("Ann");
  });
  it("only count as formatted when the plain text can't say it", () => {
    expect(isFormatted("<p>Just words</p><p>And more</p>")).toBe(false);
    expect(isFormatted("<p>Just <b>words</b></p>")).toBe(true);
  });
  it("keep a value's own characters as words", () => {
    expect(fillHtml("<p>From <b>{{sender.name}}</b></p>", scope({ "sender.name": "<i>Ann</i> & Co" }))).not.toContain("<i>");
  });
  it("change in step with the plain text", () => {
    expect(withWords({ body: "Hi {{first_name}}", html: "<p>Hi <b>{{first_name}}</b></p>" }, "first_name", "there")).toEqual({ body: "Hi {{first_name|there}}", html: "<p>Hi <b>{{first_name|there}}</b></p>" });
    expect(addWords({ body: "Mine", html: null }, { body: "Bold", html: "<p><b>Bold</b></p>" })).toEqual({ body: "Mine\n\nBold", html: "<p>Mine</p><p><b>Bold</b></p>" });
  });
});

describe("the earlier email", () => {
  it("goes under a reply with who wrote it and when, and under a forward with what it was and who had it", () => {
    expect(quoteOf(message(), "reply").text).toBe("On 3 Dec 2026, Ann Lee wrote:\n> One\n>\n> Two");
    expect(quoteOf(message(), "forward").lines).toEqual(["Subject: Terms", "To: Ben <ben@us.test>"]);
  });
  it("never carries anything that could run", () => {
    expect(quoteOf(message({ html: "<p>Hi</p><script>x()</script><p onclick='x()'>There</p>" }), "forward").html).not.toMatch(/script|onclick/);
  });
  it("is Fwd: once, whatever came before it", () => {
    expect([forwardSubject("Re: Terms"), forwardSubject("Fwd: Terms"), forwardSubject("")]).toEqual(["Fwd: Terms", "Fwd: Terms", "Fwd:"]);
  });
});

describe("files", () => {
  it("say why one can't go", () => {
    expect(refuseFile({ name: "run.EXE", size: 10 }, [])).toMatch(/turn away/);
    expect(refuseFile({ name: "a.pdf", size: 6 * 1024 * 1024 }, [], true)).toMatch(/5 MB/);
    expect(refuseFile({ name: "a.pdf", size: 6 * 1024 * 1024 }, [])).toBeNull();
    expect(refuseFile({ name: "a.pdf", size: 5 }, Array.from({ length: 20 }, () => ({ size: 1 })))).toMatch(/up to 20/);
    expect(refuseFile({ name: "a.pdf", size: 5 * 1024 * 1024 }, [{ size: 18 * 1024 * 1024 }])).toMatch(/over 20 MB/);
  });
});
