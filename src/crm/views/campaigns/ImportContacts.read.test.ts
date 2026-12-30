/* Opening a file of people: what's refused, and why, before anybody in it is lost without a word. */
import { describe, expect, it } from "vitest";
import { sortRows } from "../../../../supabase/functions/_shared/campaigns/columns";
import { xlsx } from "../../lib/xlsx";
import { MOST_BYTES, MOST_ROWS, headersOf, lookThrough, openSheet, sortThrough, typedIn } from "./ImportContacts.read";
import { TYPED } from "./importJob";
import { hiding, line } from "./Contacts.testkit";

const file = (text: string | Uint8Array, name = "people.csv") => new File([text as BlobPart], name);
const open = (text: string | Uint8Array, name?: string, sheet: number | null = null) => openSheet(file(text, name), sheet);
const col = (title: string) => ({ title, kind: "text" as const });
const book = (sheets: [string, string[], string[][]][]) => xlsx(sheets.map(([name, heads, rows]) => ({ name, columns: heads.map(col), rows })));

describe("a file that can be read", () => {
  it("counts its lines as a spreadsheet does, past a title, blank ones and a name over two lines", async () => {
    const s = await open('Members of the studio\n\nEmail,Name\nada@acme.example,"Ada\nLovelace"\n\nben@acme.example,Ben\n');
    expect([s.head, headersOf(s), s.rows.slice(s.head + 1), s.nums.slice(s.head + 1)]).toEqual([1, ["Email", "Name"], [["ada@acme.example", "Ada\nLovelace"], ["ben@acme.example", "Ben"]], [4, 6]]);
  });
  it("whatever parts its columns, and however its letters are written down", async () => {
    for (const text of ["Email;Name\nzoe@acme.example;Zoë", "\ufeffEmail,Name\nzoe@acme.example,Zoë", "Email\tName\nzoe@acme.example\tZoë"]) expect((await open(text)).rows[1]).toEqual(["zoe@acme.example", "Zoë"]);
    const wide = "\ufeffEmail\tName\nzoe@acme.example\tZoë", bytes = new Uint8Array(wide.length * 2);
    [...wide].forEach((c, i) => { bytes[i * 2] = c.charCodeAt(0) & 255; bytes[i * 2 + 1] = c.charCodeAt(0) >> 8; });
    expect((await open(bytes)).rows[1]).toEqual(["zoe@acme.example", "Zoë"]);
    expect((await open(new Uint8Array([...new TextEncoder().encode("Email,Name\nzoe@acme.example,Zo"), 0xeb])) ).rows[1]).toEqual(["zoe@acme.example", "Zoë"]);          // as an old Excel saves it
  });
  it("takes the mark off that keeps a spreadsheet from doing sums, where every cell has it and nowhere else", async () => {
    const s = await open("Email,Phone,Nickname\n'ada@acme.example,'+44 7700 900123,'Tis\n'ben@acme.example,,Ben\n");
    expect(s.rows.slice(1)).toEqual([["ada@acme.example", "+44 7700 900123", "'Tis"], ["ben@acme.example", "", "Ben"]]);
  });
  it("a zero character or two in it goes, or the database would refuse everybody beside them", async () => {
    expect((await open("Email,Name\nada@acme.example,A\0da\n")).rows[1]).toEqual(["ada@acme.example", "Ada"]);
  });
  it("a workbook: the first sheet with anything on it, and the others by number", async () => {
    const bytes = await book([["Notes", [], []], ["Members", ["Email"], [["ada@acme.example"]]], ["Unsubscribed", ["Email"], [["ben@acme.example"]]]]);
    const s = await open(bytes, "studio.xlsx"), other = await open(bytes, "studio.xlsx", 2);
    expect([s.sheet, s.name, s.sheets, s.rows[1]]).toEqual([1, "studio.xlsx, Members", ["Notes", "Members", "Unsubscribed"], ["ada@acme.example"]]);
    expect([other.name, other.rows[1]]).toEqual(["studio.xlsx, Unsubscribed", ["ben@acme.example"]]);
    // the sheet's own name is a clue, as the file's is
    expect((await lookThrough(other, [])).guess?.means).toBe("said_no");
    await expect(open(bytes, "studio.xlsx", 0)).rejects.toThrow("There’s nothing in it");
  });
  it("says what Excel keeps out of sight: a hidden sheet that isn't read, and the lines a filter hides, which are", async () => {
    const s = await open(await hiding(line(1, "Email", ' hidden="0"') + line(2, "ada@acme.example", ' spans="1:3" hidden="1"') + line(3, "ben@acme.example", ' hidden="false"') + line(4, "kim@acme.example", ' ht="12.8" hidden="true" outlineLevel="0"') + '<row r="5" hidden="1"/>'), "studio.xlsx");
    expect([s.unseen, s.hidden, s.rows.map((r) => r[0])]).toEqual([["Old & gone"], 2, ["Email", "ada@acme.example", "ben@acme.example", "kim@acme.example"]]);
    expect((await open(await hiding(line(1, "Email") + line(2, "ada@acme.example"), 'state="veryHidden"'), "studio.xlsx")).unseen).toEqual(["Old & gone"]);
    // said once, with the first of its sheets, and never for a file that hides nothing
    expect((await open(await hiding(line(1, "Email") + line(2, "ada@acme.example")), "studio.xlsx", 0))).toMatchObject({ unseen: [], hidden: 0 });
    expect(await open("Email\nada@acme.example")).toMatchObject({ unseen: [], hidden: 0 });
  });
  it("counts them in a big one too, wherever it's cut into pieces", async () => {
    const s = await open(await hiding(line(1, "Email") + Array.from({ length: 20_000 }, (_, i) => line(i + 2, `p${i}@acme.example`, i % 4 ? "" : ' spans="1:1" hidden="1" x14ac:dyDescent="0.2"')).join("")), "studio.xlsx");
    expect([s.rows.length, s.hidden]).toEqual([20_001, 5000]);
  });
  it("without a line of names: everybody in it is a person", async () => {
    const s = await open("ada@acme.example,Ada\nben@acme.example,Ben,extra\n"), l = await lookThrough(s, []);
    expect([s.head, l.rows, l.columns.map((c) => c.means)]).toEqual([-1, 2, ["email", "out", "out"]]);
  });
});

describe("a file that can't", () => {
  it.each([
    ["old.xls", "x", /In Excel choose File, Save As/], ["people.numbers", "x", /In Numbers choose File, Export To/],
    ["people.csv", "", /There’s nothing in it/], ["people.csv", "\n\n \n", /There’s nothing in it/],
  ])("%s says what to do instead", async (name, text, why) => { await expect(open(text, name)).rejects.toThrow(why); });
  it("a picture that's called a CSV", async () => {
    let n = 7;
    await expect(open(Uint8Array.from({ length: 4000 }, () => (n = (n * 48271) % 2147483647) & 255))).rejects.toThrow("That isn’t a CSV or an Excel file.");
  });
  it("a folder of them that's still zipped", async () => {
    await expect(open(await book([["A", ["Email"], [["ada@acme.example"]]]]).then((b) => b.slice(0, 60)), "export.zip")).rejects.toThrow("That’s a zip folder. Open it first");
  });
  it("too big, or too long: refused whole, never cut short", async () => {
    const big = file("Email\nada@acme.example"); Object.defineProperty(big, "size", { value: MOST_BYTES + 1 });
    await expect(openSheet(big, null)).rejects.toThrow("over 80 MB");
    const line = "a@b.example\n";
    expect((await open(`Email\n${line.repeat(MOST_ROWS)}`)).rows).toHaveLength(MOST_ROWS + 1);
    await expect(open(`Email\n${line.repeat(MOST_ROWS + 1)}`)).rejects.toThrow("more than 250,000 lines");
    await expect(open(`Email\n${line.repeat(MOST_ROWS + 60)}`)).rejects.toThrow("more than 250,000 lines");
  }, 30_000);
  it("a quotation mark that's never closed: the people after it would be gone, and their noes", async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `p${i}@acme.example,Person ${i},${i % 3 ? "yes" : "no"}`);
    lines[3] = 'p3@acme.example,"Person 3,no';
    await expect(open(`Email,Name,Newsletter\n${lines.join("\n")}\n`)).rejects.toThrow("There’s a quotation mark near line 5 that’s never closed");
    // what somebody wrote over several lines, addresses and all, is only what they wrote
    await expect(open('Email,Note,Newsletter\nada@acme.example,"Ask ada@acme.example\nor ben@acme.example\nor kim@acme.example",yes\n')).resolves.toMatchObject({ rows: { length: 2 } });
  });
  it("stops at once when somebody leaves it out", async () => {
    const stop = new AbortController(); stop.abort();
    await expect(openSheet(file(`Email\n${"a@b.example\n".repeat(240_000)}`), null, { signal: stop.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("going through everybody", () => {
  it("names a line as the file does, and says how far it is", async () => {
    const s = await open(`Everybody\n\nEmail,Name\n${"ada@acme.example,Ada\n".repeat(4)}not an address,Ben\n`), look = await lookThrough(s, []), far: number[] = [];
    const got = await sortThrough(s, { means: "people", columns: look.columns }, { onProgress: (n) => far.push(n) });
    expect([got.rows, got.twice, got.badCount, got.bad[0]]).toEqual([5, 3, 1, { line: 8, value: "not an address", why: "It isn’t an address." }]);
    expect(far[far.length - 1]).toBe(1);
  });
});

describe("a list somebody types or pastes", () => {
  const sorted = async (text: string) => {
    const f = typedIn(text, "29 Dec 2026"), s = await openSheet(f, null), look = await lookThrough(s, []), to = sortRows({ means: "people", columns: look.columns });
    s.rows.slice(s.head + 1).forEach((r, i) => to.row(r, i));
    const got = to.done(), all = [...got.agreed, ...got.neither, ...got.saidNo, ...got.roles];
    return { name: f.name, look, people: all.map((r) => [r.email, r.first ?? "", r.last ?? ""]), bad: got.bad.map((b) => b.value) };
  };
  it("a name beside an address, whichever way round and with whatever between them", async () => {
    const r = await sorted("Ada Lovelace, ada@acme.example\nben@acme.example\n\"Osei, Kim\" <kim@acme.example>\nlee@acme.example - Lee\n\n  mailto:Mo@Acme.example Mo Farah ");
    expect(r.name).toBe(`${TYPED}29 Dec 2026`);
    expect(r.people.map(([e]) => e)).toEqual(["ada@acme.example", "ben@acme.example", "kim@acme.example", "lee@acme.example", "mo@acme.example"]);
    expect(r.people[0]).toEqual(["ada@acme.example", "Ada", "Lovelace"]); expect(r.people[1]).toEqual(["ben@acme.example", "", ""]); expect(r.people[3]).toEqual(["lee@acme.example", "Lee", ""]); expect(r.people[4]).toEqual(["mo@acme.example", "Mo", "Farah"]);
  });
  it("one line copied out of an email, with everybody it went to", async () => {
    expect((await sorted('Ada Lovelace <ada@acme.example>, ben@acme.example; "Kim Osei" <kim@acme.example>')).people).toEqual([["ada@acme.example", "Ada", "Lovelace"], ["ben@acme.example", "", ""], ["kim@acme.example", "Kim", "Osei"]]);
  });
  it("an apostrophe is part of an address: cut there, it would be a stranger's", async () => {
    expect(await sorted("Ann O'Neill <ann.o'neill@acme.example>\no'brien@acme.example, Pat O'Brien\n'ada@acme.example'")).toMatchObject({ people: [["ann.o'neill@acme.example", "Ann", "O'Neill"], ["o'brien@acme.example", "Pat", "O'Brien"], ["ada@acme.example", "", ""]], bad: [] });
  });
  it("a piece with an @ that isn't an address is shown as well, and is nobody's name", async () => {
    expect(await sorted("ada@acme.example ben@, josé@acme.example\nKim kim @ acme.example")).toMatchObject({ people: [["ada@acme.example", "", ""]], bad: ["ben@", "josé@acme.example", "Kim kim @ acme.example"] });
  });
  it("a line without an address is shown as one that can't come in, not dropped", async () => {
    expect(await sorted("ada@acme.example\nBen from the front desk")).toMatchObject({ people: [["ada@acme.example", "", ""]], bad: ["Ben from the front desk"] });
  });
  it("lines from a spreadsheet stay as they are, with the column that says who said no", async () => {
    const r = await sorted("Email\tFirst name\tUnsubscribed\nada@acme.example\tAda\t\nben@acme.example\tBen\tyes");
    expect(r.look.columns.map((c) => [c.header, c.means])).toEqual([["Email", "email"], ["First name", "first"], ["Unsubscribed", "said"]]);
    expect((await sorted("Email,Unsubscribed\nada@acme.example,\nben@acme.example,yes")).look.columns.map((c) => c.means)).toEqual(["email", "said"]);
  });
  it("a phone number or a note beside somebody isn't their name", async () => {
    expect((await sorted("ada@acme.example, 07700 900123")).people).toEqual([["ada@acme.example", "", ""]]);
  });
});
