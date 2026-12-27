/* ============================================================
   KANBO CRM — how any CrmBackend has to behave, written once. It runs
   against the demo backend here; point it at a real workspace (a test
   database with 0062 in it, never a live one) and the same promises
   are checked there. Everything it needs, it makes.
   ============================================================ */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Attribute, CrmList, CrmObject, CrmRecord, Id, Values, WorkflowGraph } from "../../../supabase/functions/_shared/crm/types";
import { NoteChanged, WorkflowChanged, type Boot, type CrmBackend, type LiveEvent } from "./backend";

export interface SuiteSubject {
  backend: CrmBackend; workspaceId: Id;
  /** a teammate, and what they've been told, newest last */
  mate: Id; told(user: Id): Promise<{ kind: string; title: string; body: string; link: string }[]>;
  /** what's read as somebody else */
  seenBy<T>(user: Id, read: (b: CrmBackend) => Promise<T>): Promise<T>;
  /** puts an email in as a sync would */
  email(q: { userId: Id; title: string; recordIds: Id[]; share: "metadata" | "subject" | "full"; from: string }): Promise<Id>;
  /** a teammate asks to read one of the person's emails, as the server records it */
  asks(interactionId: Id, who: Id): Promise<void>;
  /** forgets a person as the server does, where forgetPerson() has no server to ask */
  forget?(person: CrmRecord): Promise<void>;
}

export function describeCrmBackend(name: string, make: () => Promise<SuiteSubject> | SuiteSubject): void {
  describe(`CrmBackend: ${name}`, () => {
    let b: CrmBackend, boot: Boot, ws: Id, run = 0, at: SuiteSubject;
    const object = (slug: string): CrmObject => boot.objects.find((o) => o.slug === slug)!;
    const attr = (o: string, slug: string): Attribute => boot.attributes.find((a) => a.objectId === object(o).id && a.slug === slug)!;
    const one = async (o: string, values: Record<string, unknown>): Promise<CrmRecord> => (await b.saveRecords(object(o).id, [{ values: Object.fromEntries(Object.entries(values).map(([k, v]) => [attr(o, k).id, v])) as Values }])).saved[0]!;
    const company = (n: string, more: Record<string, unknown> = {}) => one("companies", { name: `${n} ${run}`, ...more });
    const person = (first: string, more: Record<string, unknown> = {}) => one("people", { name: { first, last: `Test${run}`, full: `${first} Test${run}` }, ...more });
    const deal = (n: string, more: Record<string, unknown> = {}) => one("deals", { name: `${n} ${run}`, stage: "lead", owner: boot.me.id, ...more });
    const again = async (id: Id) => (await b.recordsById([id]))[0];
    const refused = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { code: string; message: string; detail?: { attributeId?: Id; recordId?: Id; row?: number } }; } throw new Error("That should have been refused."); };
    const list = async (attributes: Partial<Attribute>[] = []): Promise<CrmList> => { const l = await b.saveList({ objectId: object("companies").id, name: `List ${run}` }, attributes); boot = await b.boot(ws); return l; };
    const listAttr = (l: CrmList, slug: string) => boot.attributes.find((a) => a.listId === l.id && a.slug === slug)!;

    beforeEach(async () => { run++; const s = at = await make(); b = s.backend; ws = s.workspaceId; boot = await b.boot(ws); });

    describe("opening", () => {
      it("starts with the standard objects, each with its attributes, a view and yourself", () => {
        for (const slug of ["companies", "people", "deals"]) {
          expect(object(slug)).toMatchObject({ kind: "standard", enabled: true });
          expect(attr(slug, "name")).toMatchObject({ system: true });
          expect(boot.views.some((v) => v.objectId === object(slug).id)).toBe(true);
        }
        expect(boot.members.find((m) => m.id === boot.me.id)).toBeTruthy();
        expect(attr("people", "company").config).toMatchObject({ objects: [object("companies").id], inverse: attr("companies", "team").id });
      });
    });

    describe("saving records", () => {
      it("gives an id, a name, who and when; a change is a patch, and null clears", async () => {
        const r = await company("Acorn", { description: "Plants" });
        expect(r).toMatchObject({ name: `Acorn ${run}`, objectId: object("companies").id, workspaceId: ws, createdBy: boot.me.id, createdSource: "person" });
        const d = attr("companies", "description").id, l = attr("companies", "linkedin").id;
        const { saved: [two] } = await b.saveRecords(r.objectId, [{ id: r.id, values: { [l]: "https://links.example/acorn" } }]);
        expect(two!.values).toMatchObject({ [d]: "Plants", [l]: "https://links.example/acorn" });
        expect(two!.updatedAt > r.updatedAt).toBe(true);
        const { saved: [three] } = await b.saveRecords(r.objectId, [{ id: r.id, values: { [d]: null } }]);
        expect(d in three!.values).toBe(false);
      });

      it("answers in the order asked, and is all or nothing", async () => {
        const n = attr("companies", "name").id, d = attr("companies", "domains").id, o = object("companies").id;
        const { saved } = await b.saveRecords(o, ["C", "A", "B"].map((x) => ({ values: { [n]: `${x} ${run}` } })));
        expect(saved.map((r) => r.name)).toEqual([`C ${run}`, `A ${run}`, `B ${run}`]);
        const e = await refused(b.saveRecords(o, [{ values: { [n]: `Fine ${run}` } }, { values: { [n]: `Bad ${run}`, [d]: ["not a domain"] } }]));
        expect(e).toMatchObject({ code: "CRM_INVALID", detail: { attributeId: d, row: 1 } });
        expect(await b.search(`Fine ${run}`)).toEqual([]);
      });

      it("tidies what it's given: addresses and domains in lower case, once each", async () => {
        const p = await person("Una", { email_addresses: [`Una.${run}@Tidy${run}.example`, `una.${run}@tidy${run}.example`] });
        expect(p.values[attr("people", "email_addresses").id]).toEqual([`una.${run}@tidy${run}.example`]);
      });

      it("refuses what doesn't fit, naming the attribute", async () => {
        const wrong: [string, string, unknown][] = [["deals", "value", "lots"], ["deals", "stage", "not-a-stage"], ["deals", "close_date", "2026-02-31"], ["people", "email_addresses", ["nope"]], ["companies", "owner", "00000000-0000-4000-a000-000000000000"]];
        for (const [o, a, v] of wrong) {
          const r = o === "deals" ? await deal("Fit") : o === "people" ? await person("Fit") : await company("Fit");
          const e = await refused(b.saveRecords(r.objectId, [{ id: r.id, values: { [attr(o, a).id]: v as never } }]));
          expect([a, e.code, e.detail?.attributeId]).toEqual([a, "CRM_INVALID", attr(o, a).id]);
          expect(e.message).toContain(attr(o, a).title);
        }
      });

      it("won't let anyone write what Kanbo works out", async () => {
        const r = await company("Calc");
        expect(await refused(b.saveRecords(r.objectId, [{ id: r.id, values: { [attr("companies", "connection_strength").id]: "strong" } }]))).toMatchObject({ code: "CRM_READONLY" });
      });

      it("keeps required things filled in", async () => {
        const e = await refused(one("deals", { name: `No stage ${run}`, stage: null, owner: boot.me.id }));
        expect(e).toMatchObject({ code: "CRM_REQUIRED", detail: { attributeId: attr("deals", "stage").id } });
        const d = await deal("Has a stage");
        expect(await refused(b.saveRecords(d.objectId, [{ id: d.id, values: { [attr("deals", "stage").id]: null } }]))).toMatchObject({ code: "CRM_REQUIRED" });
      });

      it("keeps unique things unique, whatever the case, and frees a value when it's given up", async () => {
        const r = await company("First", { domains: [`only${run}.example`] });
        const e = await refused(company("Second", { domains: [`ONLY${run}.example`] }));
        expect(e.code).toBe("CRM_UNIQUE");
        expect(e.message).toContain(`only${run}.example`);
        await b.saveRecords(r.objectId, [{ id: r.id, values: { [attr("companies", "domains").id]: null } }]);
        await company("Second", { domains: [`only${run}.example`] });
      });

      it("a reference is one reference however it's typed, and stays as it was typed", async () => {
        const o = object("companies").id, [a] = await b.saveAttribute({ objectId: o, title: "Reference", type: "text", unique: true });
        const [x] = (await b.saveRecords(o, [{ values: { [attr("companies", "name").id]: "Capitals", [a!.id]: "AB-1" } }])).saved;
        const e = await refused(b.saveRecords(o, [{ values: { [attr("companies", "name").id]: "Small", [a!.id]: "ab-1" } }]));
        expect(e).toMatchObject({ code: "CRM_UNIQUE", detail: { attributeId: a!.id, recordId: x!.id } });
        expect(e.message).toContain("“ab-1”");
        // an import finds it by its reference, and the same record may write it its own way
        const [hit] = await b.upsertRecords(o, a!.id, "update", [{ values: { [a!.id]: "ab-1" } }]);
        expect(hit).toMatchObject({ id: x!.id });
        await b.saveRecords(o, [{ id: x!.id, values: { [a!.id]: "Ab-1" } }]);
        expect((await again(x!.id))!.values[a!.id]).toBe("Ab-1");
      });
    });

    describe("a cell that holds several, with two people in it", () => {
      const save = async (r: CrmRecord, a: Attribute, from: string[] | null, to: string[] | null) => (await b.saveRecords(r.objectId, [{ id: r.id, values: { [a.id]: to }, from: { [a.id]: from } }])).saved[0]!.values[a.id] ?? null;

      it("keeps both people's choices, and takes away only what was taken away", async () => {
        const c = await company("Shared"), a = attr("companies", "categories"), [one, two, three, four] = a.config.options!.map((o) => o.id);
        expect(await save(c, a, null, [one!])).toEqual([one]);
        expect(await save(c, a, null, [two!, three!])).toEqual([one, two, three]);         // began before the first was there
        expect(await save(c, a, [one!, two!, three!], [one!, two!, three!, four!])).toEqual([one, two, three, four]);
        expect(await save(c, a, [one!, two!], [two!])).toEqual([two, three, four]);         // took one off, never having seen three and four
        expect(await save(c, a, [two!], null)).toEqual([three, four]);
        expect((await b.changes({ recordId: c.id, attributeId: a.id }))[0]).toMatchObject({ old: [two, three, four], new: [three, four] });
      });

      it("without what it began from, what's sent replaces what's there", async () => {
        const c = await company("Plain"), a = attr("companies", "categories"), [one, two] = a.config.options!.map((o) => o.id);
        await b.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: [one!] } }]);
        expect((await b.saveRecords(c.objectId, [{ id: c.id, values: { [a.id]: [two!] } }])).saved[0]!.values[a.id]).toEqual([two]);
      });

      it("addresses: the one made main stays main, and nothing is there twice", async () => {
        const at = (x: string) => `${x}${run}@both.example`, p = await person("Eve", { email_addresses: [at("a"), at("b")] }), a = attr("people", "email_addresses");
        expect(await save(p, a, [at("a"), at("b")], [at("a"), at("b"), at("c")])).toEqual([at("a"), at("b"), at("c")]);
        expect(await save(p, a, [at("a"), at("b")], [at("b"), at("a")])).toEqual([at("b"), at("a"), at("c")]);
        expect(await save(p, a, [at("a"), at("b")], [at("a"), at("b"), at("C")])).toEqual([at("b"), at("a"), at("c")]);
      });

      it("links: two people link one each, and both stay, on both sides", async () => {
        const c = await company("Team"), [x, y] = [await person("Xan"), await person("Yve")], team = attr("companies", "team"), link = attr("people", "company").id;
        await save(c, team, null, [x.id]);
        expect(await save(c, team, null, [y.id])).toEqual([x.id, y.id]);
        expect([(await again(x.id))!.values[link], (await again(y.id))!.values[link]]).toEqual([[c.id], [c.id]]);
      });

      it("in a list's own details too", async () => {
        const l = await list([{ title: "Tags", slug: "tags", type: "select", multi: true, config: { options: ["one", "two", "three"].map((id) => ({ id, title: id, color: "teal" as const })) } }]), tags = listAttr(l, "tags").id, c = await company("Tagged");
        const [e] = await b.saveEntries(l.id, [{ recordId: c.id, values: { [tags]: ["one"] } }]);
        await b.saveEntries(l.id, [{ id: e!.id, values: { [tags]: ["one", "two"] }, from: { [tags]: ["one"] } }]);
        const [now] = await b.saveEntries(l.id, [{ id: e!.id, values: { [tags]: ["three"] }, from: { [tags]: ["one"] } }]);
        expect(now!.values[tags]).toEqual(["two", "three"]);
      });
    });

    describe("relationships", () => {
      it("keep both sides in step, and say what changed on the far side", async () => {
        const c = await company("Home"), p = await person("Rae"), link = attr("people", "company").id, team = attr("companies", "team").id;
        const { related } = await b.saveRecords(p.objectId, [{ id: p.id, values: { [link]: [c.id] } }]);
        expect(related.map((r) => r.id)).toEqual([c.id]);
        expect((await again(c.id))!.values[team]).toEqual([p.id]);
        await b.saveRecords(c.objectId, [{ id: c.id, values: { [team]: null } }]);
        expect(link in (await again(p.id))!.values).toBe(false);
      });

      it("move someone who can only be in one place", async () => {
        const [a, z] = [await company("Old"), await company("New")], link = attr("people", "company").id, team = attr("companies", "team").id;
        const p = await person("Mo", { company: [a.id] });
        const { related } = await b.saveRecords(z.objectId, [{ id: z.id, values: { [team]: [p.id] } }]);
        expect(new Set(related.map((r) => r.id))).toEqual(new Set([a.id, p.id]));
        expect((await again(p.id))!.values[link]).toEqual([z.id]);
        expect(team in (await again(a.id))!.values).toBe(false);
      });

      it("let go of a record that's deleted", async () => {
        const c = await company("Gone soon"), p = await person("Jo", { company: [c.id] });
        await b.deleteRecords([c.id]);
        expect(await again(c.id)).toBeUndefined();
        expect(attr("people", "company").id in (await again(p.id))!.values).toBe(false);
      });

      it("put a new person with their company, by the address they use", async () => {
        const c = await company("By domain", { domains: [`matched${run}.example`] });
        const p = await person("Ada", { email_addresses: [`ada@matched${run}.example`] });
        expect((await again(p.id))!.values[attr("people", "company").id]).toEqual([c.id]);
      });
    });

    describe("history", () => {
      it("keeps every change with its old and new value, newest first", async () => {
        const d = await deal("Told"), stage = attr("deals", "stage").id;
        await b.saveRecords(d.objectId, [{ id: d.id, values: { [stage]: "in-progress" } }]);
        const all = await b.changes({ recordId: d.id });
        expect(all[0]).toMatchObject({ kind: "value", attributeId: stage, old: "lead", new: "in-progress", actor: boot.me.id, source: "person" });
        expect(all.some((c) => c.kind === "created")).toBe(true);
        const only = await b.changes({ objectId: d.objectId, attributeId: stage, limit: 1 });
        expect(only.map((c) => c.id)).toEqual([all[0]!.id]);
        const older = await b.changes({ recordId: d.id, before: all[0]!.id });
        expect(older.map((c) => c.id)).toEqual(all.slice(1).map((c) => c.id));
      });

      it("a change that changes nothing leaves no mark", async () => {
        const d = await deal("Quiet"), n = (await b.changes({ recordId: d.id })).length;
        await b.saveRecords(d.objectId, [{ id: d.id, values: { [attr("deals", "stage").id]: "lead" } }]);
        expect(await b.changes({ recordId: d.id })).toHaveLength(n);
      });
    });

    describe("rules", () => {
      it("stop a save that breaks one, but not an edit elsewhere on a record that was already short", async () => {
        const stage = attr("deals", "stage"), value = attr("deals", "value"), close = attr("deals", "close_date");
        for (const r of boot.rules) await b.deleteRule(r.id);
        const early = await deal("Already short", { stage: "in-progress" });
        await b.saveRule({ objectId: object("deals").id, name: "Know the date", attributeId: close.id, must: "filled", values: [], when: { join: "and", items: [{ col: { attr: stage.id }, op: "any_of", value: ["in-progress"] }] } });
        const d = await deal("Rule");
        const e = await refused(b.saveRecords(d.objectId, [{ id: d.id, values: { [stage.id]: "in-progress" } }]));
        expect(e).toMatchObject({ code: "CRM_RULE", detail: { attributeId: close.id } });
        expect(e.message).toContain("Know the date");
        await b.saveRecords(d.objectId, [{ id: d.id, values: { [stage.id]: "in-progress", [close.id]: "2027-01-31" } }]);
        await b.saveRecords(d.objectId, [{ id: early.id, values: { [value.id]: 500 } }]);
      });
    });

    describe("importing", () => {
      it("matches on a unique attribute, row by row, and says what became of each", async () => {
        const n = attr("companies", "name").id, d = attr("companies", "domains").id, o = object("companies").id;
        const had = await company("Known", { domains: [`known${run}.example`] });
        const rows = [{ values: { [n]: `Known, renamed ${run}`, [d]: [`known${run}.example`, `second${run}.example`] } }, { values: { [n]: `Brand new ${run}`, [d]: [`new${run}.example`] } }, { values: { [n]: `Broken ${run}`, [d]: ["???"] } }];
        const out = await b.upsertRecords(o, d, "both", rows);
        expect(out.map((r) => [r.row, r.outcome])).toEqual([[0, "updated"], [1, "created"], [2, "failed"]]);
        expect(out[0]!.id).toBe(had.id);
        expect(out[2]!.error).toContain("???");
        expect((await again(had.id))!).toMatchObject({ name: `Known, renamed ${run}`, values: { [d]: [`known${run}.example`, `second${run}.example`] } });
        expect((await b.upsertRecords(o, d, "create", rows.slice(0, 1)))[0]).toMatchObject({ outcome: "skipped", id: had.id });
        expect((await b.upsertRecords(o, d, "update", [{ values: { [d]: [`nobody${run}.example`] } }]))[0]).toMatchObject({ outcome: "skipped", id: null });
      });
    });

    describe("merging", () => {
      it("keeps one record with the best of both and everything that was around them", async () => {
        const l = await list();
        const a = await company("Keep", { domains: [`keep${run}.example`] }), z = await company("Drop", { domains: [`drop${run}.example`], description: "Only here" });
        const p = await person("Lou", { company: [z.id] });
        await b.saveNote({ recordId: z.id, title: "From the other one" });
        await b.saveEntries(l.id, [{ recordId: z.id }]);
        const m = await b.mergeRecords(a.id, z.id, {});
        expect(m).toMatchObject({ id: a.id, name: `Keep ${run}`, values: { [attr("companies", "domains").id]: [`keep${run}.example`, `drop${run}.example`], [attr("companies", "description").id]: "Only here", [attr("companies", "team").id]: [p.id] } });
        expect(await again(z.id)).toBeUndefined();
        expect((await again(p.id))!.values[attr("people", "company").id]).toEqual([a.id]);
        expect((await b.notes({ recordId: a.id })).map((x) => x.title)).toEqual(["From the other one"]);
        expect((await b.entriesOfRecord(a.id)).map((e) => e.listId)).toEqual([l.id]);
        expect((await b.changes({ recordId: a.id }))[0]).toMatchObject({ kind: "merged", old: `Drop ${run}`, new: `Keep ${run}` });
        expect(await refused(b.mergeRecords(a.id, p.id, {}))).toMatchObject({ code: "CRM_INVALID" });
      });

      it("the one that went leads to the one that was kept, whatever is merged after it, until that's deleted", async () => {
        const [a, z, last] = [await company("First"), await company("Second"), await company("Last")];
        expect(await b.mergedInto([a.id, z.id])).toEqual({});
        await b.mergeRecords(z.id, a.id, {});
        expect(await b.mergedInto([a.id, z.id])).toEqual({ [a.id]: z.id });
        await b.mergeRecords(last.id, z.id, {});
        expect(await b.mergedInto([a.id, z.id, last.id])).toEqual({ [a.id]: last.id, [z.id]: last.id });
        await b.deleteRecords([last.id]);
        expect(await b.mergedInto([a.id, z.id])).toEqual({});
      });
    });

    describe("lists", () => {
      it("come with a table (and a board, if there's a status), hold records in order, and keep their own values", async () => {
        const l = await list([{ title: "Step", slug: "step", type: "status", config: { options: [{ id: "one", title: "One", color: "teal" }, { id: "two", title: "Two", color: "teal" }] }, defaultValue: "one" }, { title: "Notes", slug: "notes", type: "text" }]);
        expect(boot.views.filter((v) => v.listId === l.id).sort((x, y) => x.position - y.position).map((v) => [v.name, v.kind])).toEqual([["Board", "board"], ["Table", "table"]]);
        const step = listAttr(l, "step").id, [a, z] = [await company("A"), await company("Z")];
        const [ea] = await b.saveEntries(l.id, [{ recordId: a.id }]), [ez] = await b.saveEntries(l.id, [{ recordId: z.id, values: { [step]: "two" } }]);
        expect(ea!.values[step]).toBe("one");
        expect(ez!.position).toBeGreaterThan(ea!.position);
        await b.saveEntries(l.id, [{ id: ez!.id, position: ea!.position - 1 }]);
        expect((await b.entries(l.id)).sort((x, y) => x.position - y.position).map((e) => e.recordId)).toEqual([z.id, a.id]);
        await b.saveEntries(l.id, [{ id: ea!.id, values: { [step]: "two" } }]);
        expect((await b.changes({ listId: l.id, attributeId: step }))[0]).toMatchObject({ entryId: ea!.id, old: "one", new: "two" });
        await b.deleteEntries([ea!.id]);
        expect((await b.entries(l.id)).map((e) => e.id)).toEqual([ez!.id]);
        expect(await again(a.id)).toBeTruthy();
      });

      it("only take the kind of record they're for", async () => {
        const l = await list(), p = await person("Wrong kind");
        expect(["CRM_NOT_FOUND", "CRM_INVALID"]).toContain((await refused(b.saveEntries(l.id, [{ recordId: p.id }]))).code);
      });

      it("copy their set-up without what's in them", async () => {
        const l = await list([{ title: "Step", slug: "step", type: "status", config: { options: [{ id: "one", title: "One", color: "teal" }] } }]), c = await company("In");
        await b.saveEntries(l.id, [{ recordId: c.id }]);
        const copy = await b.duplicateList(l.id, `Copy ${run}`);
        boot = await b.boot(ws);
        expect(await b.entries(copy.id)).toEqual([]);
        const step = listAttr(copy, "step");
        expect(step.id).not.toBe(listAttr(l, "step").id);
        expect(boot.views.find((v) => v.listId === copy.id && v.kind === "board")!.config.groupBy).toEqual({ attr: step.id });
      });
    });

    describe("attributes", () => {
      it("can be added, two-way ones from both ends, and taken away with their values", async () => {
        const o = object("companies").id;
        const [text] = await b.saveAttribute({ objectId: o, title: "Region", type: "text" });
        expect(text).toMatchObject({ slug: "region", title: "Region", system: false, archived: false });
        const [near, far] = await b.saveAttribute({ objectId: o, title: "Partners", type: "record", multi: true, config: { objects: [object("deals").id] } }, { objectId: object("deals").id, title: "Partner companies", multi: true });
        expect(near!.config.inverse).toBe(far!.id);
        expect(far).toMatchObject({ objectId: object("deals").id, config: { objects: [o], inverse: near!.id } });
        const c = await company("Regional"), d = await deal("Shared");
        await b.saveRecords(o, [{ id: c.id, values: { [text!.id]: "North", [near!.id]: [d.id] } }]);
        expect((await again(d.id))!.values[far!.id]).toEqual([c.id]);
        await b.deleteAttribute(near!.id); await b.deleteAttribute(text!.id);
        boot = await b.boot(ws);
        expect(boot.attributes.some((a) => [near!.id, far!.id, text!.id].includes(a.id))).toBe(false);
        expect(Object.keys((await again(c.id))!.values)).not.toContain(text!.id);
        expect(Object.keys((await again(d.id))!.values)).not.toContain(far!.id);
      });

      it("a one-way link can become two-way, filling in the other side", async () => {
        const [link] = await b.saveAttribute({ objectId: object("deals").id, title: "Agency", type: "record", config: { objects: [object("companies").id] } });
        const c = await company("Agency"), d = await deal("Through an agency");
        await b.saveRecords(d.objectId, [{ id: d.id, values: { [link!.id]: [c.id] } }]);
        const [near, far] = await b.saveAttribute({ id: link!.id }, { objectId: object("companies").id, title: "Agency deals", multi: true });
        expect(near!.config.inverse).toBe(far!.id);
        expect((await again(c.id))!.values[far!.id]).toEqual([d.id]);
      });

      it("keep what records hold: an option in use is archived, a type with values stays, one can become several and back", async () => {
        const o = object("companies").id;
        const [a] = await b.saveAttribute({ objectId: o, title: "Tier", type: "select", config: { options: [{ id: "gold", title: "Gold", color: "teal" }, { id: "tin", title: "Tin", color: "teal" }] } });
        const c = await company("Tiered");
        await b.saveRecords(o, [{ id: c.id, values: { [a!.id]: "gold" } }]);
        const [cut] = await b.saveAttribute({ id: a!.id, config: { options: [{ id: "new", title: "New", color: "teal" }] } });
        expect(cut!.config.options!.map((x) => [x.id, !!x.archived])).toEqual([["new", false], ["gold", true]]);
        expect(await refused(b.saveAttribute({ id: a!.id, type: "text" }))).toMatchObject({ code: "CRM_INVALID" });
        await b.saveAttribute({ id: a!.id, multi: true });
        expect((await again(c.id))!.values[a!.id]).toEqual(["gold"]);
        await b.saveRecords(o, [{ id: c.id, values: { [a!.id]: ["gold", "new"] } }]);
        expect(await refused(b.saveAttribute({ id: a!.id, multi: false }))).toMatchObject({ code: "CRM_INVALID" });
        await b.saveRecords(o, [{ id: c.id, values: { [a!.id]: ["new"] } }]);
        await b.saveAttribute({ id: a!.id, multi: false });
        expect((await again(c.id))!.values[a!.id]).toBe("new");
      });

      it("can only be made unique when they already are", async () => {
        const o = object("companies").id, [a] = await b.saveAttribute({ objectId: o, title: "Account number", type: "text" });
        const [x, y] = [await company("X"), await company("Y")];
        await b.saveRecords(o, [{ id: x.id, values: { [a!.id]: "A1" } }, { id: y.id, values: { [a!.id]: "a1" } }]);
        const e = await refused(b.saveAttribute({ id: a!.id, unique: true }));
        expect(e.code).toBe("CRM_UNIQUE");
        expect(e.message).toMatch(/“a1”/i);
        await b.saveRecords(o, [{ id: y.id, values: { [a!.id]: "A2" } }]);
        expect((await b.saveAttribute({ id: a!.id, unique: true }))[0]!.unique).toBe(true);
        expect(await refused(b.saveRecords(o, [{ id: y.id, values: { [a!.id]: "A1" } }]))).toMatchObject({ code: "CRM_UNIQUE" });
      });

      it("that come with Kanbo stay, though most can be archived", async () => {
        expect(await refused(b.deleteAttribute(attr("companies", "name").id))).toMatchObject({ code: "CRM_INVALID" });
        expect(await refused(b.saveAttribute({ id: attr("companies", "name").id, archived: true }))).toMatchObject({ code: "CRM_INVALID" });
        const c = await company("Before"), tw = attr("companies", "twitter");
        await b.saveAttribute({ id: tw.id, archived: true });
        expect(await refused(b.saveRecords(c.objectId, [{ id: c.id, values: { [tw.id]: "https://x.example/a" } }]))).toMatchObject({ code: "CRM_READONLY" });
      });

      it("go in the order they're given, the rest after", async () => {
        const mine = boot.attributes.filter((a) => a.objectId === object("deals").id && !a.archived).sort((a, z) => a.position - z.position);
        const [last, before] = [mine[mine.length - 1]!, mine[mine.length - 2]!];
        await b.reorderAttributes([last.id, before.id]);
        boot = await b.boot(ws);
        const now = boot.attributes.filter((a) => a.objectId === object("deals").id && !a.archived).sort((a, z) => a.position - z.position).map((a) => a.id);
        expect(now).toEqual([last.id, before.id, ...mine.slice(0, -2).map((a) => a.id)]);
      });
    });

    describe("objects", () => {
      it("can be made, with a name and a first view, and deleted with the links to them", async () => {
        const o = await b.saveObject({ singular: "Venue", plural: `Venues ${run}`, icon: "home", color: "teal" });
        boot = await b.boot(ws);
        expect(o).toMatchObject({ kind: "custom", enabled: true });
        const n = boot.attributes.find((a) => a.objectId === o.id && a.slug === "name")!;
        expect(boot.views.filter((v) => v.objectId === o.id)).toHaveLength(1);
        const [link] = await b.saveAttribute({ objectId: object("deals").id, title: "Venue", type: "record", config: { objects: [o.id] } });
        const { saved: [v] } = await b.saveRecords(o.id, [{ values: { [n.id]: "The barn" } }]);
        const d = await deal("Wedding");
        await b.saveRecords(d.objectId, [{ id: d.id, values: { [link!.id]: [v!.id] } }]);
        await b.deleteObject(o.id);
        boot = await b.boot(ws);
        expect(boot.objects.some((x) => x.id === o.id)).toBe(false);
        expect(boot.attributes.some((x) => x.id === link!.id)).toBe(false);
        expect(await again(v!.id)).toBeUndefined();
        expect(await refused(b.deleteObject(object("companies").id))).toMatchObject({ code: "CRM_INVALID" });
      });
    });

    describe("around a record", () => {
      it("notes, comments, tasks, files and calls go with it", async () => {
        const c = await company("Busy");
        const n = await b.saveNote({ recordId: c.id, title: "Kick-off", text: "We talked" });
        expect((await b.saveNote({ id: n.id, pinned: true }))).toMatchObject({ title: "Kick-off", pinned: true });
        const top = await b.saveComment({ recordId: c.id, body: "Any news?" }), reply = await b.saveComment({ recordId: c.id, threadId: top.id, body: "Not yet" });
        expect((await b.comments(c.id)).map((x) => x.id)).toEqual([top.id, reply.id]);
        expect((await b.saveComment({ id: reply.id, body: "Yes!" })).editedAt).toBeTruthy();
        const t = await b.saveTask({ title: "Ring them", dueDate: "2027-03-01", recordIds: [c.id] });
        expect(t).toMatchObject({ title: "Ring them", done: false, recordIds: [c.id] });
        await b.saveTask({ id: t.id, done: true });
        expect(await b.tasks({ recordId: c.id })).toEqual([]);
        expect((await b.tasks({ recordId: c.id, includeDone: true }))[0]!.completedAt).toBeTruthy();
        const f = await b.uploadFile(c.id, new File(["hello"], "Brief.txt", { type: "text/plain" }));
        expect((await b.files(c.id))[0]).toMatchObject({ id: f.id, name: "Brief.txt", size: 5 });
        await b.deleteFile(f.id);
        expect(await b.files(c.id)).toEqual([]);
        const call = await b.saveCall({ title: "First call", at: "2026-12-01T10:00:00.000Z", recordIds: [c.id], transcript: "Hi" });
        expect((await b.calls({ recordId: c.id })).map((x) => x.id)).toEqual([call.id]);
      });

      it("activity logged on a person shows on their company too", async () => {
        const c = await company("Heard"), p = await person("Sal", { company: [c.id] });
        const i = await b.logActivity({ kind: "call", at: "2026-12-01T10:00:00.000Z", title: "Rang", body: "Left a message", outcome: "No answer", recordIds: [p.id] });
        expect((await b.interactions({ recordIds: [c.id] })).map((x) => x.id)).toEqual([i.id]);
        expect(await b.interactions({ recordIds: [c.id], kinds: ["email"] })).toEqual([]);
      });

      it("empty things aren't saved", async () => {
        const c = await company("Empty");
        expect(await refused(b.saveComment({ recordId: c.id, body: "  " }))).toMatchObject({ code: "CRM_REQUIRED" });
        expect(["CRM_REQUIRED", "CRM_INVALID"]).toContain((await refused(b.saveTask({ title: " " }))).code);
      });
    });

    describe("a workflow, with two people in it", () => {
      const flow = (title: string): WorkflowGraph => ({ trigger: { type: "manual", config: {} }, first: "a", blocks: { a: { id: "a", type: "notify", title, config: { to: [{ token: "me" }], title: "Hello" }, next: {} } } });
      const titled = (w: { draft: WorkflowGraph }) => w.draft.blocks.a!.title;

      it("is saved over the version it was drawn on, and over no other", async () => {
        const w = await b.saveWorkflow({ name: `Shared ${run}`, draft: flow("One") });
        const theirs = await b.saveWorkflow({ id: w.id, draft: flow("Theirs"), basedOn: w.updatedAt });
        expect([titled(theirs), theirs.updatedAt > w.updatedAt]).toEqual(["Theirs", true]);
        const e = await refused(b.saveWorkflow({ id: w.id, draft: flow("Mine"), basedOn: w.updatedAt }));
        expect(e).toBeInstanceOf(WorkflowChanged);
        expect((e as unknown as WorkflowChanged).workflow).toEqual(await b.saveWorkflow({ id: w.id })); // how it is now comes with the answer (a save with nothing in it only reads)
        expect((e as unknown as WorkflowChanged).workflow).toMatchObject({ id: w.id, updatedAt: theirs.updatedAt });
        // both at once: one is let in, and the other is told
        const both = await Promise.allSettled(["Ann", "Ben"].map((x) => b.saveWorkflow({ id: w.id, draft: flow(x), basedOn: theirs.updatedAt })));
        const won = both.flatMap((x) => (x.status === "fulfilled" ? [x.value] : [])), lost = both.flatMap((x) => (x.status === "rejected" ? [x.reason as unknown] : []));
        expect([won.length, lost.length]).toEqual([1, 1]);
        expect(lost[0]).toBeInstanceOf(WorkflowChanged);
        expect(titled(await b.saveWorkflow({ id: w.id }))).toBe(titled(won[0]!));
        // its name says no version: it always goes in, and leaves the steps alone
        expect(await b.saveWorkflow({ id: w.id, name: `Shared too ${run}` })).toMatchObject({ name: `Shared too ${run}`, draft: won[0]!.draft });
        expect(await refused(b.saveWorkflow({ id: "00000000-0000-4000-8000-00000000dead", draft: flow("Gone"), basedOn: w.updatedAt }))).toMatchObject({ code: "CRM_NOT_FOUND" });
        await b.deleteWorkflow(w.id);
      });
    });

    describe("notes, with two people in them", () => {
      const says = (...spans: object[]) => [{ id: "b1", type: "p", spans }], words = (text: string) => ({ text, body: says({ text }) });
      const there = async (id: Id) => (await b.notes({ ids: [id] }))[0]!;

      it("are saved over the version they were written on, and over no other", async () => {
        const c = await company("Shared"), n = await b.saveNote({ recordId: c.id, title: "Call", ...words("One") });
        const theirs = await b.saveNote({ id: n.id, ...words("Theirs"), basedOn: n.updatedAt });
        expect(theirs).toMatchObject({ id: n.id, title: "Call", text: "Theirs" });
        expect(theirs.updatedAt > n.updatedAt).toBe(true);
        const e = await refused(b.saveNote({ id: n.id, ...words("Mine"), basedOn: n.updatedAt }));
        expect(e).toBeInstanceOf(NoteChanged);
        expect((e as unknown as NoteChanged).note).toEqual(await there(n.id)); // what's there now comes with the answer
        expect((await there(n.id)).text).toBe("Theirs");
        // both at once: one is let in, and the other is told
        const both = await Promise.allSettled(["Ann", "Ben"].map((x) => b.saveNote({ id: n.id, ...words(x), basedOn: theirs.updatedAt })));
        const [won, lost] = [both.flatMap((x) => (x.status === "fulfilled" ? [x.value] : [])), both.flatMap((x) => (x.status === "rejected" ? [x.reason as unknown] : []))];
        expect([won.length, lost.length]).toEqual([1, 1]);
        expect(lost[0]).toBeInstanceOf(NoteChanged);
        expect(await there(n.id)).toMatchObject({ text: won[0]!.text, updatedAt: won[0]!.updatedAt });
        // a pin isn't words, and says no version: it always goes in, and leaves the words alone
        expect(await b.saveNote({ id: n.id, pinned: true })).toMatchObject({ pinned: true, text: won[0]!.text });
      });

      it("are made once, however often a new one is sent", async () => {
        const c = await company("Once"), id = crypto.randomUUID();
        const n = await b.saveNote({ newId: id, recordId: c.id, title: "New", ...words("First") });
        expect(n.id).toBe(id);
        const e = await refused(b.saveNote({ newId: id, recordId: c.id, title: "New", ...words("First and more") }));
        expect(e).toBeInstanceOf(NoteChanged);
        expect((e as unknown as NoteChanged).note).toMatchObject({ id, text: "First", updatedAt: n.updatedAt });
        expect(await b.notes({ recordId: c.id })).toHaveLength(1);
      });

      it("say so when they're gone, or when what they're about is", async () => {
        const c = await company("Going"), n = await b.saveNote({ recordId: c.id, title: "Call", ...words("One") });
        await b.deleteNote(n.id);
        expect(await refused(b.saveNote({ id: n.id, ...words("Two"), basedOn: n.updatedAt }))).toMatchObject({ code: "CRM_NOT_FOUND" });
        await b.deleteRecords([c.id]);
        expect(await refused(b.saveNote({ newId: crypto.randomUUID(), recordId: c.id, title: "New", ...words("Three") }))).toMatchObject({ code: "CRM_NOT_FOUND" });
      });

      it("keep which record is meant, and never its name: that's put in for whoever may open it", async () => {
        const c = await company("Talked about"), d = await deal(`Zircon${run}`), name = attr("deals", "name").id;
        const body = (...more: object[]) => says({ text: "Ask about " }, { text: "a record", href: `/crm/o/deals/${d.id}` }, { text: " soon" }, ...more);
        const n = await b.saveNote({ recordId: c.id, title: "Call", text: "Ask about a record soon", body: body() });
        const spans = (x: { body: unknown }) => (x.body as { spans: { text: string; href?: string }[] }[])[0]!.spans;
        for (const x of [n, await there(n.id), (await b.notes({ recordId: c.id }))[0]!, (await b.everything("notes")).find((y) => y.id === n.id)!]) {
          expect(x.text).toBe(`Ask about ${d.name} soon`);
          expect(spans(x)[1]).toEqual({ text: d.name, href: `/crm/o/deals/${d.id}` });
        }
        // it's found by that name, on the Notes page and in the search over everything
        expect(await b.searchActivity(`zircon${run} soon`, { what: ["note"] })).toMatchObject([{ id: n.id, snippet: `Ask about ${d.name} soon` }]);
        expect((await b.notes({ q: `zircon${run} soon` })).map((x) => x.id)).toEqual([n.id]);
        // and it's the name it has now
        await b.saveRecords(d.objectId, [{ id: d.id, values: { [name]: `Beryl${run}` } }]);
        expect((await there(n.id)).text).toBe(`Ask about Beryl${run} soon`);
        const kept = await deal(`Kept${run}`);
        await b.mergeRecords(kept.id, d.id, {});
        expect((await there(n.id)).text).toBe(`Ask about ${kept.name} soon`);
        expect(await b.searchActivity(`kept${run}`, { what: ["note"] })).toMatchObject([{ id: n.id }]);
        // a teammate who can't open deals reads the note, and learns nothing of it anywhere
        await b.saveObject({ id: object("deals").id, access: { workspace: 0, members: {} } });
        await b.saveNote({ id: n.id, text: "Ask about a record soon @Someone", body: body({ text: "@Someone", mention: at.mate }) });
        const theirs = await at.seenBy(at.mate, async (x) => ({ note: await x.notes({ ids: [n.id] }), search: await x.searchActivity("soon ask", { what: ["note"] }), named: [await x.searchActivity(`kept${run}`), await x.notes({ q: `kept${run}` })] }));
        expect(theirs.note).toMatchObject([{ text: expect.stringMatching(/^Ask about a record soon/) }]);
        expect(theirs.search).toMatchObject([{ id: n.id, snippet: expect.stringMatching(/^Ask about a record soon/) }]);
        expect(theirs.named).toEqual([[], []]);
        expect(JSON.stringify(theirs)).not.toContain(kept.name);
        expect((await at.told(at.mate)).pop()).toMatchObject({ link: `/crm/notes/${n.id}`, body: expect.stringMatching(/^Ask about a record soon/) });
        expect((await there(n.id)).text).toContain(kept.name);
      });
    });

    describe("finding", () => {
      it("by name, address, website or phone, every word needed, and only where you ask", async () => {
        const c = await company("Quillon Marsh", { domains: [`quillon${run}.example`] }), p = await person("Quillon", { phone_numbers: [`+4470000000${10 + (run % 80)}`] });
        expect((await b.search(`quillon marsh ${run}`)).map((r) => r.id)).toEqual([c.id]);
        expect((await b.search(`quillon${run}.example`)).map((r) => r.id)).toEqual([c.id]);
        expect((await b.search("quillon", { objectIds: [object("people").id] })).map((r) => r.id)).toContain(p.id);
        expect((await b.search("quillon", { objectIds: [object("people").id] })).every((r) => r.objectId === object("people").id)).toBe(true);
        expect((await b.search("", { limit: 1 })).map((r) => r.id)).toEqual([p.id]); // nothing typed: the latest
      });

      it("what's in a record's own name before what's in an address, whatever kind it is: all of it, how it starts, then the rest; \"&\" is \"and\"", async () => {
        const at = (n: string) => ({ email_addresses: [`${n}@quayandvane${run}.example`] });
        const c = await one("companies", { name: `Quay & Vane${run}`, domains: [`quayandvane${run}.example`] }), tom = await person("Tom", at("tom"));
        const d = await one("deals", { name: `Quay & Vane${run} fit-out`, stage: "lead", owner: boot.me.id }), o = await one("companies", { name: `Old Quay & Vane${run}` });
        const ids = async (q: string) => (await b.search(q)).map((r) => r.id);
        for (const q of [`Quay & Vane${run}`, `quay and vane${run}`]) expect([q, (await ids(q)).slice(0, 3)]).toEqual([q, [c.id, d.id, o.id]]);
        const half = await ids("qua van");
        expect(half.indexOf(tom.id)).toBeGreaterThan(Math.max(half.indexOf(c.id), half.indexOf(d.id), half.indexOf(o.id)));
        expect((await ids(`tom@quayandvane${run}.example`))[0]).toBe(tom.id);
        expect((await ids(`quayandvane${run}.example`))[0]).toBe(c.id);
      });

      it("names a slip or two from what was typed, when asked for them: the closest first, and none it finds anyway", async () => {
        const c = await company("Quillstone Foods"), k = await company("Kuillstone Foods"), d = await company("Quilstone Foods"), p = await person("Quillstone");
        const near = async (q: string, o: { objectIds?: Id[]; limit?: number } = {}) => (await b.search(q, { ...o, near: true })).map((r) => r.id);
        const typed = `quilstone foods ${run}`;
        expect((await b.search(typed)).map((r) => r.id)).toEqual([d.id]);
        expect(await near(typed)).toEqual([c.id, k.id]);
        expect(await near(typed, { limit: 1 })).toEqual([c.id]);
        expect(await near(`qiullstone test${run}`)).toEqual([p.id]);                       // two swapped, in a person's name
        expect(await near(`qiullstone test${run}`, { objectIds: [object("companies").id] })).toEqual([]);
        expect(await near(`quillstoxxx foods ${run}`)).toEqual([]);
        expect([await near(""), await near("foo")]).toEqual([[], []]);                     // nothing typed, or too little to guess from
      });
    });

    describe("live updates", () => {
      it("tell subscribers what changed, both sides of a link and deletions", async () => {
        const got: LiveEvent[] = [], c = await company("Live"), p = await person("Live");
        await new Promise((r) => setTimeout(r, 20));
        const off = b.subscribe(ws, (e) => got.push(e));
        await b.saveRecords(p.objectId, [{ id: p.id, values: { [attr("people", "company").id]: [c.id] } }]);
        await b.deleteRecords([c.id]);
        const ups = () => got.flatMap((e) => (e.type === "records" ? e.upserted.map((r) => r.id) : [])), gone = () => got.flatMap((e) => (e.type === "records" ? e.deleted : []));
        await vi.waitFor(() => expect(gone()).toEqual([c.id]), 3000);
        await vi.waitFor(() => expect(ups()).toContain(p.id), 3000);
        off();
        const n = got.length;
        await company("After");
        await new Promise((r) => setTimeout(r, 20));
        expect(got).toHaveLength(n);
      });
    });

    describe("views, stars, reports and templates", () => {
      it("are kept, changed and removed", async () => {
        const o = object("companies").id;
        const v = await b.saveView({ objectId: o, name: "Mine", kind: "table", personal: true, config: { columns: [], filter: null, sorts: [], groupBy: null } });
        expect(await b.saveView({ id: v.id, name: "Still mine" })).toMatchObject({ id: v.id, name: "Still mine", personal: true, objectId: o });
        const f = await b.saveFavorite({ kind: "view", refId: v.id, folder: null, position: 1 });
        expect((await b.saveFavorite({ kind: "view", refId: v.id, folder: null, position: 2 })).id).toBe(f.id); // once is enough
        await b.deleteFavorite(f.id); await b.deleteView(v.id);
        const d = await b.saveDashboard({ name: `Board ${run}` });
        const r = await b.saveReport({ dashboardId: d.id, name: "Count", type: "insight", config: { source: { objectId: o }, filter: null, metric: { fn: "count" }, chart: "bar" }, layout: { w: 1, h: 1, position: 0 } });
        expect((await b.reports(d.id)).map((x) => x.id)).toEqual([r.id]);
        await b.deleteDashboard(d.id);
        expect(await b.reports(d.id)).toEqual([]);
        const t = await b.saveEmailTemplate({ name: `Hello ${run}`, subject: "Hi", body: "Hi {{first_name}}", shared: true });
        expect((await b.emailTemplates()).some((x) => x.id === t.id)).toBe(true);
        await b.deleteEmailTemplate(t.id);
        expect(await refused(b.saveDashboard({ name: " " }))).toMatchObject({ code: "CRM_REQUIRED" });
      });
    });

    describe("sequences and workflows", () => {
      it("are drafts until published, and won't publish with something missing", async () => {
        const q = await b.saveSequence({ name: `Seq ${run}` });
        expect(q.published).toBeNull();
        expect((await refused(b.publishSequence(q.id))).code).toBe("CRM_INVALID");
        await b.saveSequence({ id: q.id, steps: [{ id: "one", delayDays: 0, subject: "Hello", body: "Hi there", reply: false }] });
        const live = await b.publishSequence(q.id);
        expect(live).toMatchObject({ enabled: true, published: { version: 1 } });
        const w = await b.saveWorkflow({ name: `Flow ${run}` });
        expect(w).toMatchObject({ published: null, version: 0, enabled: false });
        expect((await refused(b.publishWorkflow(w.id))).code).toBe("CRM_INVALID");
      });
    });

    /* wave3.ts, call by call (those the edge function answers aren't here: there's none beside a test database) */
    describe("the last wave", () => {
      const log = (recordIds: Id[], more: Partial<Parameters<CrmBackend["logActivity"]>[0]> = {}) => b.logActivity({ kind: "meeting", at: "2026-12-01T10:00:00.000Z", title: `Lunch ${run}`, body: "", outcome: null, recordIds, ...more });

      it("notices: read, unread, and removed", async () => {
        const c = await company("Told"), me = boot.me.id;
        await b.saveComment({ recordId: c.id, body: "Hello", mentions: [at.mate] });
        expect((await at.told(at.mate)).pop()).toMatchObject({ kind: "mention", link: expect.stringMatching(new RegExp(`/${c.id}/comments#`)) });
        expect((await b.notices()).filter((n) => n.userId !== me)).toEqual([]);
        const i = await at.email({ userId: me, title: "Asked", recordIds: [c.id], share: "metadata", from: `x${run}@asked.example` });
        await b.markNoticesRead("all"); await b.deleteNotices("read");
        await at.asks(i, at.mate);
        const [ask] = await b.notices(), told = (await at.told(at.mate)).length;
        expect(ask).toMatchObject({ readAt: null, action: { kind: "email_access", state: "open", interactionId: i, userId: at.mate } });
        expect(await b.answerNotice(ask!, "allow")).toMatchObject({ readAt: expect.any(String), action: { state: "allowed", by: boot.me.id, choice: "allow" } });
        expect((await b.interaction(i)).shareWith).toEqual([at.mate]);
        expect((await at.told(at.mate)).slice(told)).toMatchObject([{ kind: "shared", link: `/crm/emails?open=${i}` }]);
        expect(await b.answerNotice(ask!, "decline")).toMatchObject({ action: { state: "allowed" } }); // asked again: it's been answered
        await at.asks(i, at.mate);
        const again = (await b.notices()).find((n) => n.id !== ask!.id)!;
        expect(await b.answerNotice(again, "decline")).toMatchObject({ action: { state: "declined", by: boot.me.id, choice: "decline" } });
        expect(await refused(b.answerNotice({ ...again, id: "00000000-0000-4000-8000-000000000000" }, "allow"))).toMatchObject({ code: "CRM_NOT_FOUND" });
        await b.markNoticesRead("all"); await b.deleteNotices("read");
        expect(await b.notices()).toEqual([]);
        await b.markNoticesUnread([]); await b.deleteNotices([]);
      });

      it("a mention in a note tells that person once, and never its author", async () => {
        const c = await company("Mentioned"), says = (...who: Id[]) => [{ id: "b1", type: "p", spans: who.map((mention) => ({ text: "@Someone", mention })) }];
        const before = (await at.told(at.mate)).length;
        const n = await b.saveNote({ recordId: c.id, title: "Plan", text: "@Someone look", body: says(at.mate, boot.me.id) });
        await b.saveNote({ id: n.id, title: "Plan B", body: says(at.mate, at.mate), text: "@Someone look again" });
        const now = await at.told(at.mate);
        expect(now).toHaveLength(before + 1);
        expect(now.pop()).toMatchObject({ kind: "mention", title: expect.stringMatching(/ mentioned you in a note$/), link: `/crm/notes/${n.id}` });
        expect((await b.notices()).some((x) => x.link === `/crm/notes/${n.id}`)).toBe(false);
      });

      it("search finds a record by its id, a whole web address, its town, and any text", async () => {
        const c = await company("Fernside", { domains: [`fern${run}.example`], description: `Makes güte${run} tiles`, primary_location: { city: `Upton${run}`, country: "GB" } });
        const ids = async (q: string) => (await b.search(q)).map((r) => r.id);
        for (const q of [c.id, `https://www.fern${run}.example/about?x=1`, `upton${run}`, `gute${run}`, `fernside upton${run}`]) expect([q, await ids(q)]).toEqual([q, [c.id]]);
        const named = await company(`Upton${run}`);
        expect(await ids(`upton${run}`)).toEqual([named.id, c.id]); // a name before what's written about something
        await b.saveRecords(c.objectId, [{ id: c.id, values: { [attr("companies", "description").id]: null } }]);
        expect(await ids(`gute${run}`)).toEqual([]);
      });

      it("a meeting that wasn't in a calendar: logged, read, changed, moved to a record and deleted", async () => {
        const c = await company("Cafe"), p = await person("Lin", { company: [c.id] }), other = await company("Next door");
        const m = await log([p.id], { place: " Soho ", endsAt: "2026-12-01T11:00:00.000Z", participantIds: [boot.me.id] });
        expect(m).toMatchObject({ kind: "meeting", title: `Lunch ${run}`, place: "Soho", userId: boot.me.id });
        expect(m.participants).toHaveLength(1);
        expect(new Set((await b.interaction(m.id)).recordIds)).toEqual(new Set([p.id, c.id]));
        const later = await b.updateActivity(m.id, { title: "Long lunch", at: "2026-12-02T10:00:00.000Z", body: "Good" });
        expect(later).toMatchObject({ title: "Long lunch", body: "Good", place: "Soho" });
        expect(Date.parse(later.endsAt!)).toBe(Date.parse("2026-12-02T11:00:00Z"));
        // everyone who was there, not only who's new; what isn't given stays
        const who = (x: { participants: { email: string }[] }) => x.participants.map((q) => q.email).sort();
        expect(who(later)).toEqual(who(m));
        expect(who(await b.updateActivity(m.id, { participantIds: [at.mate, boot.me.id] }))).toEqual(boot.members.filter((q) => q.id === at.mate || q.id === boot.me.id).map((q) => q.email.toLowerCase()).sort());
        expect(who(await b.updateActivity(m.id, { participantIds: [] }))).toEqual([]);
        expect(await refused(b.updateActivity(m.id, { participantIds: ["00000000-0000-4000-8000-00000000dead"] }))).toMatchObject({ code: "CRM_INVALID" });
        expect(await refused(b.updateActivity(m.id, { title: " " }))).toMatchObject({ code: "CRM_REQUIRED" });
        expect(await refused(b.updateActivity(m.id, { endsAt: "2026-12-01T09:00:00.000Z" }))).toMatchObject({ code: "CRM_INVALID" });
        const linked = await b.linkInteraction(m.id, { add: [other.id], remove: [c.id] });
        expect(new Set(linked.recordIds)).toEqual(new Set([p.id, other.id]));
        expect((await b.interactions({ recordIds: [other.id] })).map((x) => x.id)).toEqual([m.id]);
        expect(await b.interactions({ recordIds: [c.id] })).toEqual([]);
        expect((await again(other.id))!.comms?.last?.at).toBeTruthy();
        await b.deleteActivity(m.id);
        expect(await refused(b.interaction(m.id))).toMatchObject({ code: "CRM_NOT_FOUND" });
        expect((await again(other.id))!.comms?.last ?? null).toBeNull();
        // a call goes with its transcript
        const ring = await log([p.id], { kind: "call", title: `Ring ${run}`, body: `Quote by Friday ${run}` }), page = await b.saveCall({ title: `Ring ${run}`, recordIds: [p.id], interactionId: ring.id, transcript: "Hello" });
        // what was typed when it was logged is on the call, and it's found by it; changed there, it changes here
        expect(page.notes).toBe(`Quote by Friday ${run}`);
        expect((await b.calls({ q: `quote friday ${run}` })).map((c) => [c.id, c.notes])).toEqual([[page.id, `Quote by Friday ${run}`]]);
        expect((await b.searchActivity(`quote friday ${run}`)).map((h) => [h.what, h.id])).toEqual([["call", page.id]]);
        await b.updateActivity(ring.id, { body: `Quote by Monday ${run}` });
        expect((await b.calls({ ids: [page.id] }))[0].notes).toBe(`Quote by Monday ${run}`);
        await b.updateActivity(ring.id, { body: null });
        expect((await b.calls({ ids: [page.id] }))[0].notes).toBe("");
        await b.deleteActivity(ring.id);
        expect(await b.calls({ ids: [page.id] })).toEqual([]);
      });

      it("what came from a mailbox can't be changed here, but can be put on another record", async () => {
        const c = await company("Synced"), other = await company("Also about"), i = await at.email({ userId: boot.me.id, title: "Hi", recordIds: [c.id], share: "full", from: `a${run}@synced.example` });
        expect(await refused(b.updateActivity(i, { title: "No" }))).toMatchObject({ code: "CRM_READONLY" });
        expect(await refused(b.deleteActivity(i))).toMatchObject({ code: "CRM_READONLY" });
        expect((await b.linkInteraction(i, { add: [other.id] })).recordIds).toContain(other.id);
      });

      it("a teammate's email shows only as much as they share, and a protected one only who and when", async () => {
        const c = await company("Quiet"), mine = async (share: "metadata" | "subject" | "full", from: string) => at.email({ userId: at.mate, title: `Zebra${run} plans`, recordIds: [c.id], share, from });
        const open = await mine("subject", `z${run}@open.example`), shut = await mine("metadata", `y${run}@open.example`);
        expect((await b.interaction(open)).title).toBe(`Zebra${run} plans`);
        expect((await b.interaction(shut)).title).toBeNull();
        expect((await b.searchActivity(`zebra${run}`)).map((h) => h.id)).toEqual([open]); // a hidden subject isn't even a hit
        await b.saveSettings({ protectedList: [`private${run}.example`] });
        const secret = await mine("full", `x${run}@private${run}.example`);
        expect(await b.interaction(secret)).toMatchObject({ protected: true, title: null, share: "metadata" });
        expect((await b.searchActivity(`zebra${run}`)).map((h) => h.id)).toEqual([open]);
        await b.saveSettings({ protectedList: [`private${run}.example`, `z${run}@open.example`] });              // turned on later
        expect((await b.interaction(open)).title).toBeNull();
        expect(await b.searchActivity(`zebra${run}`)).toEqual([]);
        await b.saveSettings({ protectedList: [] });
        expect((await b.interaction(open)).title).toBe(`Zebra${run} plans`);
      });

      it("search over activity: notes, comments, tasks, calls and meetings, every word, by kind and by record", async () => {
        const c = await company("Searched"), d = await company("Elsewhere"), w = `Marmot${run}`;
        const n = await b.saveNote({ recordId: c.id, title: "Notes", text: `All about the ${w} and more` });
        const k = await b.saveComment({ recordId: c.id, body: `${w}?` }), t = await b.saveTask({ title: `Feed ${w}`, recordIds: [d.id] });
        const call = await b.saveCall({ title: "Rang", at: "2026-12-01T10:00:00.000Z", recordIds: [c.id], summary: `They like ${w}` }), m = await log([c.id], { title: `Meet ${w}` });
        const hits = await b.searchActivity(w.toLowerCase());
        expect(new Map(hits.map((h) => [h.id, h.what]))).toEqual(new Map([[n.id, "note"], [k.id, "comment"], [t.id, "task"], [call.id, "call"], [m.id, "meeting"]]));
        expect(hits.find((h) => h.id === n.id)).toMatchObject({ title: "Notes", recordIds: [c.id], snippet: expect.stringContaining(w) });
        expect((await b.searchActivity(w, { what: ["task"] })).map((h) => h.id)).toEqual([t.id]);
        expect((await b.searchActivity(w, { recordId: d.id })).map((h) => h.id)).toEqual([t.id]);
        expect(await b.searchActivity(`${w} nowhere`)).toEqual([]);
        expect(await b.searchActivity("  ")).toEqual([]);
        expect(await b.searchActivity(w, { limit: 2 })).toHaveLength(2);
      });

      it("comments are counted while they're open, by record and by entry", async () => {
        const l = await list(), c = await company("Counted"), d = await company("Not counted"), [e] = await b.saveEntries(l.id, [{ recordId: c.id }]);
        const done = await b.saveComment({ recordId: c.id, body: "Sorted" }); await b.saveComment({ recordId: c.id, body: "Open" });
        await b.saveComment({ id: done.id, resolvedAt: "2026-12-01T10:00:00.000Z" });
        const k = await b.saveComment({ recordId: c.id, entryId: e!.id, body: "In the list" });
        const counts = await b.commentCounts({ objectId: c.objectId });
        expect([counts[c.id], counts[d.id]]).toEqual([2, undefined]);
        expect(await b.commentCounts({ listId: l.id })).toEqual({ [e!.id]: 1 });
        expect((await b.entryComments(e!.id)).map((x) => x.id)).toEqual([k.id]);
        expect(["CRM_NOT_FOUND", "CRM_INVALID"]).toContain((await refused(b.saveComment({ recordId: d.id, entryId: e!.id, body: "Wrong one" }))).code);
      });

      it("a workspace's own kinds of activity: fields checked, archived once used", async () => {
        const c = await company("Visited");
        const k = await b.saveActivityKind({ name: `Site visit ${run}`, icon: "home", attributes: [{ id: "site", title: "Site", type: "text", required: true }, { id: "n", title: "People", type: "number" }] });
        expect(k).toMatchObject({ name: `Site visit ${run}`, archived: false });
        expect(await refused(log([c.id], { kind: "other", kindId: k.id, kindValues: {} }))).toMatchObject({ code: "CRM_REQUIRED" });
        const i = await log([c.id], { kind: "other", kindId: k.id, kindValues: { site: "Leeds", n: 4 } });
        expect(i).toMatchObject({ kind: "other", kindId: k.id, kindValues: { site: "Leeds", n: 4 } });
        expect(await refused(b.saveActivityKind({ name: `site VISIT ${run}` }))).toMatchObject({ code: "CRM_UNIQUE" });
        const spare = await b.saveActivityKind({ name: `Spare ${run}` });
        expect(await b.saveActivityKind({ id: spare.id, name: `Spare part ${run}` })).toMatchObject({ id: spare.id, name: `Spare part ${run}` });
        await b.deleteActivityKind(k.id); await b.deleteActivityKind(spare.id);
        expect((await b.activityKinds()).filter((x) => x.id === k.id || x.id === spare.id)).toMatchObject([{ id: k.id, archived: true }]);
      });

      it("files: a name, and links that open where they point", async () => {
        const c = await company("Filed"), f = await b.uploadFile(c.id, new File(["hello"], "Old.txt", { type: "text/plain" }));
        expect(await b.renameFile(f.id, " New.txt ")).toMatchObject({ id: f.id, name: "New.txt", path: f.path });
        const l = await b.addFileLink(c.id, { name: "", url: "https://files.example/plan" });
        expect(l).toMatchObject({ name: "files.example", url: "https://files.example/plan", size: 0 });
        expect(await b.fileUrl(l)).toBe("https://files.example/plan");
        expect(await refused(b.addFileLink(c.id, { name: "Bad", url: "http://files.example" }))).toMatchObject({ code: "CRM_INVALID" });
        expect(new Set((await b.files(c.id)).map((x) => x.name))).toEqual(new Set(["New.txt", "files.example"]));
        await b.deleteFile(l.id);
        expect(await b.files(c.id)).toHaveLength(1);
      });

      it("email attachments go where only their sender can reach", async () => {
        const f = await b.uploadAttachment(new File(["hello"], "Quote é.pdf", { type: "application/pdf" }));
        expect(f).toMatchObject({ name: "Quote é.pdf", mime: "application/pdf", size: 5 });
        expect(f.path.startsWith(`${ws}/${boot.me.id}/`)).toBe(true);
      });

      it("people who opted out: added, found, and let back in", async () => {
        const [a, z] = [`a${run}@out.example`, `z${run}@out.example`];
        expect(await b.addOptOuts([a.toUpperCase(), a, z])).toEqual({ added: 2 });
        expect(await b.addOptOuts([a])).toEqual({ added: 0 });
        expect((await b.optOuts({ q: `a${run}@out` }))).toMatchObject([{ email: a, reason: "hand", by: boot.me.id }]);
        // a page at a time, each once: ones from the same moment come together, so none falls between two pages
        const seen: string[] = [];
        for (let before: string | undefined, n = 0; n < 5; n++) { const page = await b.optOuts({ q: `${run}@out`, limit: 1, before }); if (!page.length) break; seen.push(...page.map((o) => o.email)); before = page[page.length - 1]!.at; }
        expect(seen.sort()).toEqual([a, z]);
        await b.removeOptOut(a);
        expect((await b.optOuts({ q: `${run}@out` })).map((o) => o.email)).toEqual([z]);
        expect(await refused(b.addOptOuts(["nope"]))).toMatchObject({ code: "CRM_INVALID" });
      });

      it("Ask: chats, prompts and what it knows about you", async () => {
        const c = await b.saveChat({ turns: [{ role: "user", text: "  Who should\nI call? ", at: "2026-12-01T10:00:00.000Z" }] });
        expect(c.title).toBe("Who should I call?");
        await b.saveChat({ id: c.id, title: "Calls" });
        expect((await b.chats())[0]).toEqual({ id: c.id, title: "Calls", updatedAt: expect.any(String) });
        expect((await b.chat(c.id)).turns).toHaveLength(1);
        await b.deleteChat(c.id);
        expect(await refused(b.saveChat({ id: c.id, title: "Back?" }))).toMatchObject({ code: "CRM_NOT_FOUND" });
        expect(await refused(b.chat(c.id))).toMatchObject({ code: "CRM_NOT_FOUND" });
        const p = await b.savePrompt({ title: "Prep", text: "Prepare me for {{name}}", shared: true });
        expect(await b.savePrompt({ id: p.id, title: "Prepare" })).toMatchObject({ id: p.id, title: "Prepare", text: "Prepare me for {{name}}", shared: true });
        expect((await b.prompts()).some((x) => x.id === p.id)).toBe(true);
        await b.deletePrompt(p.id);
        expect((await b.prompts()).some((x) => x.id === p.id)).toBe(false);
        expect(await b.aiProfile()).toBe("");
        await b.saveAiProfile(" I sell sheds. "); await b.saveAiProfile("I sell barns.");
        expect(await b.aiProfile()).toBe("I sell barns.");
        expect(["CRM_LIMIT", "CRM_INVALID"]).toContain((await refused(b.saveAiProfile("x".repeat(2001)))).code);
        expect(await b.saveSettings({ aiBackground: "We build barns.", aiWeb: true, aiWebDaily: 20, lookUps: false })).toMatchObject({ aiBackground: "We build barns.", aiWeb: true, aiWebDaily: 20, lookUps: false });
      });

      it("workflows: every published version is kept and can go back into the draft", async () => {
        const graph = (title: string): WorkflowGraph => ({ trigger: { type: "record_created", config: { objectId: object("companies").id } }, first: "a", blocks: { a: { id: "a", type: "create_task", title: "", config: { title, assignee: boot.me.id }, next: { next: null } } } });
        const w = await b.saveWorkflow({ name: `Versions ${run}`, draft: graph("One"), access: { workspace: 1, members: {} }, alertOnFailure: false });
        expect(w).toMatchObject({ access: { workspace: 1 }, alertOnFailure: false });
        await b.publishWorkflow(w.id);
        await b.saveWorkflow({ id: w.id, draft: graph("Two") }); await b.publishWorkflow(w.id);
        expect((await b.workflowVersions(w.id)).map((v) => [v.version, v.graph.blocks.a!.config.title, v.publishedBy])).toEqual([[2, "Two", boot.me.id], [1, "One", boot.me.id]]);
        const back = await b.restoreVersion(w.id, 1);
        expect([back.draft.blocks.a!.config.title, back.published!.blocks.a!.config.title, back.version]).toEqual(["One", "Two", 2]);
        expect(await refused(b.restoreVersion(w.id, 9))).toMatchObject({ code: "CRM_NOT_FOUND" });
        expect(await b.runs(w.id)).toEqual([]);
      });

      it("call templates, and calls by person, day and words", async () => {
        const t = await b.saveCallTemplate({ name: `Discovery ${run}`, prompt: "List what they need" });
        expect(await b.saveCallTemplate({ id: t.id, prompt: "List what they want" })).toMatchObject({ id: t.id, name: `Discovery ${run}`, prompt: "List what they want" });
        await b.deleteCallTemplate(t.id);
        expect((await b.callTemplates()).some((x) => x.id === t.id)).toBe(false);
        const c = await company("Rang"), call = (title: string, day: string) => b.saveCall({ title, at: `2026-11-${day}T10:00:00.000Z`, recordIds: [c.id], summary: `${title} was good` });
        const [one_, two] = [await call(`Kestrel${run}`, "10"), await call(`Heron${run}`, "20")], of = { recordId: c.id };
        expect((await b.calls({ ...of, q: `kestrel${run}` })).map((x) => x.id)).toEqual([one_.id]);
        expect((await b.calls({ ...of, since: "2026-11-15T00:00:00.000Z" })).map((x) => x.id)).toEqual([two.id]);
        expect((await b.calls({ ...of, before: "2026-11-15T00:00:00.000Z" })).map((x) => x.id)).toEqual([one_.id]);
        expect(await b.calls({ ...of, userId: at.mate })).toEqual([]);
        expect(await b.calls({ ...of, userId: boot.me.id })).toHaveLength(2);
      });

      it("calls are found by anything that was said in them, whatever is typed", async () => {
        const c = await company("Said"), x = await b.saveCall({ title: "Catch-up", at: "2026-11-10T10:00:00.000Z", recordIds: [c.id], summary: "Went well", transcript: `Una: We need 50% off, "in writing", by ${run} March (ideally).` });
        await b.saveCall({ title: "Other", at: "2026-11-11T10:00:00.000Z", recordIds: [c.id], summary: "", transcript: "Nothing of note" });
        const found = async (q: string) => (await b.calls({ recordId: c.id, q })).map((y) => y.id);
        for (const q of ["ideally", "march WRITING", "50%", '"in writing",', "(ideally).", "well catch-up"]) expect([q, await found(q)]).toEqual([q, [x.id]]);
        for (const q of ["writing nothing", "5_%", "a.b,c.eq.d", "\\"]) expect([q, await found(q)]).toEqual([q, []]);
      });

      it("a note or a call is there however old it is: by its id, by its words, and page after page to the first", async () => {
        const c = await company("Long ago"), days = ["01", "02", "03", "04", "05"], nobody = "00000000-0000-4000-8000-000000000000";
        const notes: Id[] = [], calls: Id[] = [];
        for (const d of days) {
          notes.push((await b.saveNote({ recordId: d === "04" ? null : c.id, linkedIds: d === "04" ? [c.id] : [], title: `Day ${d}`, text: `Said${run} on the ${d}, 50% "sure" (ish)` })).id);
          calls.push((await b.saveCall({ title: `Call ${d}`, at: `2026-10-${d}T10:00:00.000Z`, recordIds: [c.id] })).id);
        }
        const ids = (xs: { id: Id }[]) => xs.map((x) => x.id), latest = [...notes].reverse();
        expect(ids(await b.notes({ ids: [notes[0]!, nobody, "not an id"] }))).toEqual([notes[0]]);
        expect(ids(await b.calls({ ids: [calls[0]!, nobody, "not an id"] }))).toEqual([calls[0]]);
        expect(await b.notes({ ids: [] })).toEqual([]);
        for (const [q, found] of [[`said${run} 02`, [notes[1]]], [`Day said${run}`, latest], [`said${run} "SURE" (ish)`, latest], [`said${run} 5_%`, []], [`said${run} elsewhere`, []]] as const) expect([q, ids(await b.notes({ q }))]).toEqual([q, found]);
        expect(await b.notes({ q: `said${run}`, userId: at.mate })).toEqual([]);
        expect(await b.notes({ q: `said${run}`, userId: boot.me.id })).toHaveLength(5);
        // two at a time, from the latest to the very first
        const turn = async (read: (before?: string) => Promise<{ id: Id; from: string }[]>) => { const out: Id[] = []; for (let last: string | undefined; ;) { const page = await read(last); out.push(...ids(page)); if (page.length < 2) return out; last = page[1]!.from; } };
        expect(await turn(async (before) => (await b.notes({ q: `said${run}`, limit: 2, before })).map((n) => ({ id: n.id, from: n.updatedAt })))).toEqual(latest);
        expect(await turn(async (before) => (await b.calls({ recordId: c.id, limit: 2, before })).map((x) => ({ id: x.id, from: x.at })))).toEqual([...calls].reverse());
        // pinned ones come first on a record, and can be asked for on their own; pinning it is a change, so it's the latest too
        await b.saveNote({ id: notes[1]!, pinned: true });
        await b.saveNote({ id: notes[0]!, title: "Changed since" });
        expect(ids(await b.notes({ recordId: c.id }))).toEqual([notes[1], notes[0], notes[4], notes[3], notes[2]]);
        expect(ids(await b.notes({ q: `said${run}`, limit: 1 }))).toEqual([notes[0]]);
        expect(ids(await b.notes({ q: `said${run}`, pinned: true }))).toEqual([notes[1]]);
        const met = await b.logActivity({ kind: "meeting", at: "2026-10-02T09:00:00.000Z", title: "Day two", body: "", outcome: null, recordIds: [c.id] });
        await b.saveNote({ id: notes[3]!, interactionId: met.id });
        expect(ids(await b.notes({ interactionId: met.id }))).toEqual([notes[3]]);
      });

      it("nothing goes without its name, and an object keeps a view for everyone", async () => {
        const o = object("deals");
        expect(await refused(b.saveRule({ objectId: o.id, name: " ", when: null, attributeId: attr("deals", "value").id, must: "filled", values: [] }))).toMatchObject({ code: "CRM_REQUIRED" });
        expect(await refused(b.saveCall({ title: " ", at: "2026-11-10T10:00:00.000Z", recordIds: [] }))).toMatchObject({ code: "CRM_REQUIRED" });
        const views = boot.views.filter((v) => v.objectId === o.id && !v.personal);
        await b.saveView({ objectId: o.id, name: "Just mine", kind: "table", personal: true });
        for (const v of views.slice(1)) await b.deleteView(v.id);
        expect((await refused(b.deleteView(views[0]!.id))).code).toMatch(/^CRM_/);
        expect((await b.boot(ws)).views.some((v) => v.id === views[0]!.id)).toBe(true);
      });

      it("somebody forgotten is known about before they're typed in again, and coming back by hand clears it", async () => {
        const mail = `gone.${run}@forget${run}.example`, p = await person("Gone", { email_addresses: [mail] });
        await (at.forget ? at.forget(p) : b.forgetPerson(p.id, p.name));
        expect(await b.forgottenAmong([mail.toUpperCase(), `never.${run}@forget${run}.example`])).toEqual([mail]);
        expect(await b.forgottenAmong([])).toEqual([]);
        await person("Back", { email_addresses: [mail] });
        expect(await b.forgottenAmong([mail])).toEqual([]);
      });

      it("an import is kept, and undone without what someone has used since", async () => {
        const o = object("companies").id, n = attr("companies", "name").id;
        const i = await b.saveImport({ kind: "records", name: "Old CRM", objectId: o, plan: { columns: 2 } });
        expect(i).toMatchObject({ status: "draft", name: "Old CRM", plan: { columns: 2 }, createdBy: boot.me.id });
        await b.saveImport({ id: i.id, status: "running" });
        const kept = await company("Here before");
        const made = await b.upsertRecords(o, n, "both", ["U1", "U2", "U3", "Here before"].map((x) => ({ matchValue: `${x} ${run}`, values: { [n]: `${x} ${run}` } })), "import", i.id).catch(async (e: { code: string }) => {
          expect(e.code).toBe("CRM_INVALID"); // a name isn't unique: match on nothing
          return b.upsertRecords(o, null, "create", ["U1", "U2", "U3"].map((x) => ({ values: { [n]: `${x} ${run}` } })), "import", i.id);
        });
        const ids = made.filter((r) => r.outcome === "created").map((r) => r.id!);
        expect(ids).toHaveLength(3);
        expect((await b.imports()).find((x) => x.id === i.id)!.made).toEqual({ [o]: 3 }); // counted as they went in, whatever the page heard
        await b.saveImport({ id: i.id, status: "done", counts: { rows: 3, created: 3, updated: 0, skipped: 0, failed: 0 } });
        expect((await b.imports()).find((x) => x.id === i.id)).toMatchObject({ status: "done", counts: { created: 3 } });
        await b.saveRecords(o, [{ id: ids[1]!, values: { [n]: `U2 Ltd ${run}` } }]);
        await b.saveNote({ recordId: ids[2]!, title: "Rang them", text: "Keep" });
        expect(await b.undoImport(i.id)).toEqual({ removed: 1, kept: 2 });
        expect((await b.recordsById([...ids, kept.id])).map((r) => r.id).sort()).toEqual([ids[1]!, ids[2]!, kept.id].sort());
        expect(await b.undoImport(i.id)).toEqual({ removed: 0, kept: 2 }); // an answer that got lost can be asked for again
        expect(await refused(b.saveImport({ id: i.id, status: "running" }))).toMatchObject({ code: "CRM_INVALID" });
        const draft = await b.saveImport({ kind: "notes", name: "Draft" });
        await b.deleteImport(draft.id);
        expect((await b.imports()).some((x) => x.id === draft.id)).toBe(false);
        expect(["CRM_INVALID", "CRM_NOT_FOUND"]).toContain((await refused(b.deleteImport(i.id))).code);
      });

      it("what undoing an import would do is said before it's done: what goes, what stays, and what's linked to it", async () => {
        const o = object("people").id, companies = object("companies").id, at_ = attr("people", "company").id, team = attr("companies", "team").id, c = await company("Stays put");
        const named = (first: string): Values => ({ [attr("people", "name").id]: { first, last: `Look${run}`, full: `${first} Look${run}` } });
        const i = await b.saveImport({ kind: "records", name: "Look", objectId: o, status: "running" });
        const [goes, noted, later] = (await b.upsertRecords(o, null, "create", [{ values: { ...named("Goes"), [at_]: [c.id] } }, { values: named("Noted") }, { values: named("Later") }], "import", i.id)).map((r) => r.id!);
        await b.saveImport({ id: i.id, status: "done" });
        await b.saveNote({ recordId: noted!, title: "Rang them", text: "Keep" });
        // a later import that links to one has changed it, until it's undone itself
        const j = await b.saveImport({ kind: "records", name: "After", objectId: companies, status: "running" });
        await b.upsertRecords(companies, null, "create", [{ values: { [attr("companies", "name").id]: `Brought along ${run}`, [team]: [later!] } }], "import", j.id);
        await b.saveImport({ id: j.id, status: "done" });
        expect(await b.wouldUndo(i.id)).toEqual({ removed: 1, kept: 2, linked: [{ objectId: companies, count: 1 }], entries: 0, activity: 0 });
        expect((await again(goes!))!.values[at_]).toEqual([c.id]); // nothing has happened yet
        expect(await b.undoImport(j.id)).toEqual({ removed: 1, kept: 0 });
        expect(await b.wouldUndo(i.id)).toMatchObject({ removed: 2, kept: 1, linked: [{ objectId: companies, count: 1 }] });
        expect(await b.undoImport(i.id)).toEqual({ removed: 2, kept: 1 });
        expect((await again(c.id))!.values[team]).toBeUndefined();
        expect(await b.wouldUndo(i.id)).toMatchObject({ removed: 0, kept: 1, linked: [] });
        const draft = await b.saveImport({ kind: "notes", name: "Draft" });
        expect(await refused(b.wouldUndo(draft.id))).toMatchObject({ code: "CRM_INVALID" });
        expect(await refused(b.wouldUndo("00000000-0000-4000-a000-000000000000"))).toMatchObject({ code: "CRM_NOT_FOUND" });
      });

      it("an import that can't save a row says which column", async () => {
        const o = object("companies").id, d = attr("companies", "domains").id;
        const [bad, good] = await b.upsertRecords(o, d, "both", [{ matchValue: "not a domain", values: {} }, { matchValue: `fine${run}.example`, values: { [attr("companies", "name").id]: "Fine" } }], "import");
        expect(bad).toMatchObject({ row: 0, outcome: "failed", attributeId: d });
        expect(good).toMatchObject({ row: 1, outcome: "created" });
      });

      it("notes and tasks come in with their dates, quietly", async () => {
        const c = await company("Moved in"), i = await b.saveImport({ kind: "notes", name: "Notes", status: "running" }), before = (await at.told(at.mate)).length;
        const got = await b.importNotes(i.id, [{ recordId: c.id, title: "From 2019", text: "First line\nSecond", at: "2019-05-01T09:00:00.000Z", authorId: at.mate }, { recordId: "00000000-0000-4000-a000-000000000000", title: "Nobody", text: "" }]);
        expect(got.map((r) => r.outcome)).toEqual(["created", "failed"]);
        const [n] = await b.notes({ recordId: c.id });
        expect(n).toMatchObject({ title: "From 2019", text: "First line\nSecond", createdBy: at.mate });
        expect(n!.createdAt.slice(0, 10)).toBe("2019-05-01");
        expect((n!.body as { spans: { text: string }[] }[]).map((x) => x.spans[0]!.text)).toEqual(["First line", "Second"]); // there to open, not only to search
        expect(await refused(b.importTasks(i.id, []))).toMatchObject({ code: "CRM_NOT_FOUND" }); // that one is of notes
        const j = await b.saveImport({ kind: "tasks", name: "Tasks" }), t = await b.importTasks(j.id, [{ recordIds: [c.id], title: "Old job", dueDate: "2020-01-02", assigneeId: at.mate, done: true }, { recordIds: [c.id], title: " " }]);
        expect(t.map((r) => r.outcome)).toEqual(["created", "failed"]);
        expect((await b.tasks({ recordId: c.id, includeDone: true }))).toMatchObject([{ title: "Old job", dueDate: "2020-01-02", assigneeId: at.mate, done: true }]);
        expect(await at.told(at.mate)).toHaveLength(before);
        expect((await b.imports()).filter((x) => x.id === i.id || x.id === j.id).map((x) => x.made)).toEqual(expect.arrayContaining([{ notes: 1 }, { tasks: 1 }]));
        for (const x of [i, j]) { await b.saveImport({ id: x.id, status: "done" }); expect(await b.undoImport(x.id)).toEqual({ removed: 1, kept: 0 }); }
        expect([await b.notes({ recordId: c.id }), await b.tasks({ recordId: c.id, includeDone: true })]).toEqual([[], []]);
      });

      it("everything of a kind comes, however much there is, and each only once", async () => {
        const c = await company("Busy"), n = 1100, jobs = [await b.saveImport({ kind: "notes", name: "Notes", status: "running" }), await b.saveImport({ kind: "tasks", name: "Tasks", status: "running" })];
        for (let k = 0; k < n; k += 200) {
          const some = Array.from({ length: Math.min(200, n - k) }, (_, x) => k + x);
          await b.importNotes(jobs[0]!.id, some.map((x) => ({ recordId: c.id, title: `Note ${run}.${x}`, text: "x" })));
          await b.importTasks(jobs[1]!.id, some.map((x) => ({ recordIds: [c.id], title: `Task ${run}.${x}`, done: x > 2 })));
        }
        const pages: number[] = [], notes = await b.everything("notes", (more) => { pages.push(more); }), tasks = await b.everything("tasks"), of = (xs: { title: string }[]) => xs.filter((x) => x.title.includes(` ${run}.`)).map((x) => x.title);
        expect(pages.reduce((a, x) => a + x, 0)).toBe(notes.length);
        expect(new Set(of(notes)).size).toBe(n); expect(of(notes)).toHaveLength(n);
        expect(new Set(of(tasks)).size).toBe(n); expect(of(tasks)).toHaveLength(n);
        expect(tasks.find((x) => x.title === `Task ${run}.9`)).toMatchObject({ done: true, recordIds: [c.id] });
        await expect(b.everything("notes", () => { throw new Error("Stop"); })).rejects.toThrow("Stop");
        expect(await b.notes({ recordId: c.id })).toHaveLength(n);  // its own page counts them, and shows every one
        const said = await b.saveComment({ recordId: c.id, body: "One" }), link = await b.addFileLink(c.id, { name: "Plan", url: "https://files.example/plan" }), call = await b.saveCall({ title: "Rang", at: "2026-12-01T10:00:00.000Z", recordIds: [c.id] }), out = `gone${run}@out.example`;
        await b.addOptOuts([out]);
        expect((await b.everything("comments")).filter((x) => x.recordId === c.id).map((x) => x.id)).toEqual([said.id]);
        expect((await b.everything("files")).filter((x) => x.recordId === c.id).map((x) => x.id)).toEqual([link.id]);
        expect((await b.everything("calls")).filter((x) => x.recordIds.includes(c.id)).map((x) => x.id)).toEqual([call.id]);
        expect((await b.everything("optOuts")).filter((x) => x.email === out)).toHaveLength(1);
        expect(Array.isArray(await b.everything("enrollments"))).toBe(true);
      });

      it("activity from one moment comes together, so none falls between two pages", async () => {
        const c = await company("Same time"), ids: Id[] = [];
        for (const [title, at_] of [["Later", "2026-12-02T09:00:00.000Z"], ["One", "2026-12-01T09:00:00.000Z"], ["Two", "2026-12-01T09:00:00.000Z"], ["Three", "2026-12-01T09:00:00.000Z"], ["Before", "2026-11-30T09:00:00.000Z"]] as const) ids.push((await b.logActivity({ kind: "meeting", at: at_, title, body: "", outcome: null, recordIds: [c.id] })).id);
        const seen: Id[] = [], sizes: number[] = [];
        for (let before: string | undefined, k = 0; k < 6; k++) { const page = await b.interactions({ recordIds: [c.id], limit: 2, before }); if (!page.length) break; sizes.push(page.length); seen.push(...page.map((x) => x.id)); before = page[page.length - 1]!.at; }
        expect([...seen].sort()).toEqual([...ids].sort());
        expect(sizes).toEqual([4, 1]);
        expect((await b.everything("interactions")).filter((x) => x.recordIds.includes(c.id)).map((x) => x.id).sort()).toEqual([...ids].sort());
      });

      it("counts activity by the days of whoever asks, by whose and of what kind, and finds the records it was with", async () => {
        // (long ago, where nothing else is) half past eleven at night in London, half past midnight, a fortnight on, and one that's still to come
        const c = await company("Counted"), p = await person("Counted"), days = { from: "2019-06-01", to: "2019-07-31", zone: "Europe/London" }, none = { day: null, userId: null, kind: null, direction: null };
        for (const [kind, at_, recordIds] of [["call", "2019-06-30T22:30:00.000Z", [c.id]], ["call", "2019-06-30T23:30:00.000Z", [c.id, p.id]], ["meeting", "2019-07-14T09:00:00.000Z", [p.id]], ["meeting", "2039-07-01T09:00:00.000Z", [p.id]]] as const) await b.logActivity({ kind, at: at_, title: "Counted", body: "", outcome: null, recordIds: [...recordIds] });
        const counts = async (q: Partial<Parameters<CrmBackend["activityCounts"]>[0]>) => (await b.activityCounts({ by: [], ...days, ...q })).sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1));
        expect(await counts({})).toEqual([{ ...none, n: 3 }]);
        expect(await counts({ by: ["month", "kind"] })).toEqual([{ ...none, day: "2019-06-01", kind: "call", n: 1 }, { ...none, day: "2019-07-01", kind: "call", n: 1 }, { ...none, day: "2019-07-01", kind: "meeting", n: 1 }]);
        expect((await counts({ by: ["week"] })).map((x) => [x.day, x.n])).toEqual([["2019-06-24", 1], ["2019-07-01", 1], ["2019-07-08", 1]]);
        expect((await counts({ by: ["day"], to: "2019-07-01" })).map((x) => x.day)).toEqual(["2019-06-30", "2019-07-01"]);
        expect(await counts({ by: ["day"], to: "2019-07-01", zone: "UTC" })).toEqual([{ ...none, day: "2019-06-30", n: 2 }]);
        expect(await counts({ by: ["user", "direction"] })).toEqual([{ ...none, userId: boot.me.id, n: 3 }]);
        expect([await counts({ users: [at.mate, ""] }), await counts({ from: "2039-01-01", to: null })]).toEqual([[], []]);
        expect(await b.activityRecords(days)).toEqual([p.id, c.id]);
        expect(await b.activityRecords({ ...days, to: "2019-06-30", users: [boot.me.id], kinds: ["call"], directions: [""] })).toEqual([c.id]);
        expect(await b.activityRecords({ ...days, kinds: ["email"] })).toEqual([]);
      });

      it("tasks by person and by when they're due", async () => {
        const c = await company("Tasked"), day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA");
        const t = async (title: string, dueDate: string | null, assigneeId = boot.me.id) => (await b.saveTask({ title, dueDate, assigneeId, recordIds: [c.id] })).id;
        const late = await t("Late", day(-3)), today = await t("Today", day(0)), soon = await t("Soon", day(3)), never = await t("Whenever", null), theirs = await t("Theirs", day(30), at.mate), of = { recordId: c.id };
        const ids = async (q: object) => new Set((await b.tasks({ ...of, ...q })).map((x) => x.id));
        expect(await ids({ due: "overdue" })).toEqual(new Set([late]));
        expect(await ids({ due: "today" })).toEqual(new Set([today]));
        expect(await ids({ due: "week" })).toEqual(new Set([today, soon]));
        expect(await ids({ due: "none" })).toEqual(new Set([never]));
        expect(await ids({ assigneeId: at.mate })).toEqual(new Set([theirs]));
      });

      it("a task that repeats makes its next one when it's ticked off", async () => {
        const c = await company("Weekly"), t = await b.saveTask({ title: "Check in", dueDate: "2027-03-01", recurrence: "weekly", recordIds: [c.id] });
        expect(t.recurrence).toBe("weekly");
        await b.saveTask({ id: t.id, done: true });
        expect(await b.tasks({ recordId: c.id })).toMatchObject([{ title: "Check in", dueDate: "2027-03-08", done: false, recurrence: "weekly" }]);
      });

      it("points out what looks the same, and stops when it's told", async () => {
        const [a, z] = [await person("Sam", { phone_numbers: [`+4470000001${10 + (run % 80)}`] }), await person("Sammy", { phone_numbers: [`+4470000001${10 + (run % 80)}`] })], o = object("people").id;
        const pairs = (await b.duplicates({ objectId: o, recordId: a.id }));
        expect(pairs).toMatchObject([{ why: "phone" }]);
        expect(new Set([pairs[0]!.a, pairs[0]!.b])).toEqual(new Set([a.id, z.id]));
        expect((await b.duplicates({ objectId: o })).some((p) => p.why === "phone" && [p.a, p.b].includes(z.id))).toBe(true);
        await b.notDuplicates(z.id, a.id);
        expect(await b.duplicates({ objectId: o, recordId: a.id })).toEqual([]);
        const [c, d] = [await company("Harbour & Vale"), await company("The Harbour and Vale Ltd.")];
        expect(await b.duplicates({ objectId: c.objectId, recordId: d.id })).toMatchObject([{ why: "name" }]);
        expect((await b.duplicates({ objectId: c.objectId })).filter((p) => p.why === "name" && [p.a, p.b].includes(c.id))).toMatchObject([{ a: c.id, b: d.id }]);
      });

      it("hands over what someone looks after", async () => {
        const c = await company("Theirs", { owner: at.mate }), l = await list([{ title: "Lead", type: "user" }]), [e] = await b.saveEntries(l.id, [{ recordId: c.id, values: { [listAttr(l, "lead").id]: at.mate } }]);
        const t = await b.saveTask({ title: "Their job", assigneeId: at.mate, recordIds: [c.id] });
        const count = async (what: string) => (await b.ownedBy(at.mate)).find((x) => x.what === what)?.count ?? 0;
        const had = [await count("records"), await count("entries"), await count("tasks")];
        expect(Math.min(...had)).toBeGreaterThan(0);
        for (let left = 1; left > 0;) left = (await b.handOver(at.mate, boot.me.id, ["records", "entries", "tasks"])).left;
        expect((await again(c.id))!.values[attr("companies", "owner").id]).toBe(boot.me.id);
        expect((await b.entriesOfRecord(c.id)).find((x) => x.id === e!.id)!.values[listAttr(l, "lead").id]).toBe(boot.me.id);
        expect((await b.tasks({ recordId: c.id })).find((x) => x.id === t.id)!.assigneeId).toBe(boot.me.id);
        expect([await count("records"), await count("entries"), await count("tasks")]).toEqual([0, 0, 0]);
        expect(await refused(b.handOver(at.mate, at.mate, ["records"]))).toMatchObject({ code: "CRM_INVALID" });
      });

      it("hands over the places somebody is only named in: steps, starting values, rules and what views and reports show", async () => {
        const deals = object("deals").id, owner = attr("deals", "owner").id, me = boot.me.id;
        const is = (op: "any_of" | "none_of", ...value: string[]) => ({ join: "and" as const, items: [{ col: { attr: owner }, op, value }] });
        const steps = (...to: string[]) => ({ trigger: { type: "manual" as const, config: {} }, first: "a", blocks: { a: { id: "a", type: "notify" as const, title: "", config: { to, title: "Big deal" }, next: { next: "b" } }, b: { id: "b", type: "find_records" as const, title: "", config: { objectId: deals, filter: is("none_of", at.mate) }, next: {} } } });
        const w = await b.saveWorkflow({ name: `Big deal ${run}`, draft: steps(at.mate, me) }), live = await b.publishWorkflow(w.id);
        const [lead] = await b.saveAttribute({ objectId: object("companies").id, title: `Account lead ${run}`, type: "user", defaultValue: at.mate });
        const v = await b.saveView({ objectId: deals, listId: null, name: `Theirs ${run}`, kind: "table", personal: false, position: 9, config: { columns: [], sorts: [], groupBy: null, filter: is("any_of", at.mate) } });
        const rule = await b.saveRule({ objectId: object("companies").id, name: `One of us ${run}`, when: null, attributeId: lead!.id, must: "one_of", values: [at.mate, me] });
        const places = async () => (await b.ownedBy(at.mate)).find((x) => x.what === "names")!, mine = new Set([w.id, lead!.id, v.id, rule.id]);
        expect((await places()).places!.filter((p) => mine.has(p.id))).toEqual([
          { kind: "workflow", id: w.id, name: w.name, of: null }, { kind: "default", id: lead!.id, name: lead!.title, of: object("companies").id }, { kind: "rule", id: rule.id, name: rule.name, of: object("companies").id }, { kind: "view", id: v.id, name: v.name, of: deals },
        ]);
        for (let left = 1; left > 0;) left = (await b.handOver(at.mate, me, ["names"])).left;
        expect(await places()).toEqual({ what: "names", count: 0, places: [] });
        const now = await b.boot(boot.workspaceId), flow = now.workflows.find((x) => x.id === w.id)!;
        // what's published names them no more, and is as published as it was
        expect([flow.draft.blocks, flow.published!.blocks, flow.enabled, flow.version]).toEqual([steps(me).blocks, steps(me).blocks, true, live.version]);
        expect((await b.workflowVersions(w.id))[0]!.graph.blocks).toEqual(steps(me).blocks);
        expect(now.attributes.find((a) => a.id === lead!.id)!.defaultValue).toBe(me);
        expect(now.views.find((x) => x.id === v.id)!.config.filter).toEqual(is("any_of", me));
        expect(now.rules.find((x) => x.id === rule.id)!.values).toEqual([me]);
        await b.deleteRule(rule.id); await b.deleteWorkflow(w.id); await b.saveAttribute({ id: lead!.id, defaultValue: null, archived: true });
      });

      it("New record asks what it's told to: only what can be typed, and never without what's required", async () => {
        const o = object("deals"), v = attr("deals", "value").id, s = attr("deals", "stage").id;
        const saved = await b.saveObject({ id: o.id, form: { attrs: [{ id: v, hidden: true }, { id: s, hidden: true }, { id: "00000000-0000-4000-a000-000000000000" }] } });
        expect(saved.form!.attrs.map((x) => [x.id, !!x.hidden])).toEqual([[v, true], [s, false]]);
        const [mine] = await b.saveAttribute({ objectId: o.id, title: `Extra ${run}`, type: "text" });
        await b.saveObject({ id: o.id, form: { attrs: [{ id: mine!.id }, { id: v }] } });
        await b.deleteAttribute(mine!.id);
        boot = await b.boot(ws);
        expect(object("deals").form!.attrs.map((x) => x.id)).toEqual([v]);
        expect((await b.saveObject({ id: o.id, form: null })).form ?? null).toBeNull();
        const l = await list([{ title: "Tier", type: "text" }]), tier = listAttr(l, "tier").id;
        expect((await b.saveList({ id: l.id, form: { attrs: [{ id: tier }, { id: v }] } })).form!.attrs.map((x) => x.id)).toEqual([tier]);
      });

      it("a custom object's records can be called by another attribute, with a picture", async () => {
        const o = await b.saveObject({ singular: "Boat", plural: `Boats ${run}` });
        const [code] = await b.saveAttribute({ objectId: o.id, title: "Code", type: "text" }), [kind] = await b.saveAttribute({ objectId: o.id, title: "Kind", type: "select", config: { options: [{ id: "sail", title: "Sailing", color: "blue" }] } }), [pic] = await b.saveAttribute({ objectId: o.id, title: "Photo", type: "url" });
        boot = await b.boot(ws);
        const n = boot.attributes.find((a) => a.objectId === o.id && a.slug === "name")!;
        const { saved: [r, plain] } = await b.saveRecords(o.id, [{ values: { [n.id]: "Swift", [code!.id]: "B-7", [kind!.id]: "sail" } }, { values: { [n.id]: "No code" } }]);
        expect(r!.name).toBe("Swift");
        expect(await b.saveObject({ id: o.id, nameAttribute: code!.id, pictureAttribute: pic!.id })).toMatchObject({ nameAttribute: code!.id, pictureAttribute: pic!.id });
        expect([(await again(r!.id))!.name, (await again(plain!.id))!.name]).toEqual(["B-7", "No code"]);
        expect((await b.search("b-7")).map((x) => x.id)).toEqual([r!.id]);
        expect((await b.changes({ recordId: r!.id })).filter((c) => c.kind === "value" && c.attributeId === n.id && c.old !== null)).toEqual([]);
        await b.saveObject({ id: o.id, nameAttribute: kind!.id });
        expect((await again(r!.id))!.name).toBe("Sailing");
        expect(await refused(b.saveObject({ id: o.id, nameAttribute: pic!.id }))).toMatchObject({ code: "CRM_INVALID" });
        expect((await refused(b.saveObject({ id: object("deals").id, nameAttribute: attr("deals", "stage").id }))).code).toBe("CRM_INVALID");
        await b.saveObject({ id: o.id, nameAttribute: code!.id }); await b.deleteAttribute(code!.id); await b.deleteAttribute(pic!.id);
        boot = await b.boot(ws);
        expect(boot.objects.find((x) => x.id === o.id)).toMatchObject({ nameAttribute: null, pictureAttribute: null });
        expect((await again(r!.id))!.name).toBe("Swift");
      });

      it("a board's own choices are kept with its view", async () => {
        const v = await b.saveView({ objectId: object("deals").id, name: "Board", kind: "board", config: { columns: [], filter: null, sorts: [], groupBy: { attr: attr("deals", "stage").id }, boardLabels: true, boardEmpty: true, boardCompact: true } });
        expect(v.config).toMatchObject({ boardLabels: true, boardEmpty: true, boardCompact: true });
      });
    });
  });
}
