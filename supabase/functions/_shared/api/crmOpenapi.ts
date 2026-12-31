// ============================================================
// KANBO — public API v1: the CRM's part of the OpenAPI document (0062).
//
// openapi.ts merges crmOpenApi() in, handing over its own building blocks, so
// this file imports nothing the app can't (Settings › Developers shows it too).
// openapi.test.ts keeps it in step with crmRoutes.ts.
// ============================================================
import type { OpenApiDoc, OpenApiOperation } from "./openapi.ts";

type Param = NonNullable<OpenApiOperation["parameters"]>[number];
type Responses = OpenApiOperation["responses"];
export interface Blocks {
  ref(name: string): unknown;
  listSchema(item: string): unknown;
  listEx(item: unknown, more?: boolean): unknown;
  json(schema: unknown, example: unknown): Record<string, { schema?: unknown; example?: unknown }>;
  ok(description: string, schema: unknown, example: unknown, headers?: Record<string, unknown>): Responses[string];
  /** `what` words the 404 and 412; `fields` a 422's or a 400's example */
  errs(codes: number[], what?: { missing?: string; thing?: string; fields?: Record<string, string>; conflict?: Record<string, unknown> }): Responses;
  limit: Param; cursor: Param; idempotency: Param;
  rate: Record<string, unknown>; write: Record<string, unknown>;
  app: string;
}

const WS = "8f1c2a4e-5b6d-4e7f-9a0b-1c2d3e4f5a6b", ME = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OBJECT = "1f0e9d8c-7b6a-4594-8372-615049382716", PERSON = "4a5b6c7d-8e9f-4a0b-b1c2-d3e4f5061728", COMPANY = "5b6c7d8e-9fa0-4b1c-82d3-e4f506172839";
const LIST = "6c7d8e9f-a0b1-4c2d-93e4-f50617283940", ENTRY = "7d8e9fa0-b1c2-4d3e-a4f5-061728394051", NOTE = "8e9fa0b1-c2d3-4e4f-b506-172839405162", TASK = "9fa0b1c2-d3e4-4f50-8617-283940516273";
const EMAIL = "email_addresses";

export function crmOpenApi(b: Blocks): { paths: OpenApiDoc["paths"]; schemas: Record<string, unknown> } {
  const { ref, json, ok, errs, listEx } = b;
  const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) }), nstr = (description?: string) => ({ type: ["string", "null"], ...(description ? { description } : {}) });
  const uuid = (description?: string) => ({ type: "string", format: "uuid", ...(description ? { description } : {}) }), time = { type: "string", format: "date-time" }, url = { type: ["string", "null"], format: "uri", description: "Opens it in Kanbo." };
  const values = (description: string) => ({ type: "object", additionalProperties: true, description });
  const out = (required: string[], properties: Record<string, unknown>) => ({ type: "object", required, properties });

  /* ---------- examples ---------- */
  const person = { id: ME, name: "Sam Taylor", email: "sam@foundrise.example" };
  const attribute = { object: "crm_attribute", id: "a0b1c2d3-e4f5-4061-9728-394051627384", slug: EMAIL, title: "Email addresses", description: "", type: "email", multi: true, required: false, unique: true, readOnly: false, options: null, objects: null, currency: null, percent: null };
  const step = { ...attribute, id: "b1c2d3e4-f506-4172-8839-405162738495", slug: "step", title: "Step", type: "status", multi: false, unique: false, options: [{ id: "new", title: "New", outcome: "open" }, { id: "called", title: "Called", outcome: "open" }] };
  const object = { object: "crm_object", id: OBJECT, workspaceId: WS, slug: "people", singular: "Person", plural: "People", kind: "standard", access: "write", url: `${b.app}/crm/o/people` };
  const record = {
    object: "crm_record", id: PERSON, workspaceId: WS, objectSlug: "people", name: "Priya Shah",
    values: { name: { first: "Priya", last: "Shah", full: "Priya Shah" }, [EMAIL]: ["priya@acme.com"], company: { id: COMPANY, objectSlug: "companies", name: "Acme" }, job_title: "Buyer", phone_numbers: ["+447700900123"], owner: person, associated_deals: [] },
    moreLinks: null, logoUrl: null, createdAt: "2026-12-26T09:12:44.120Z", createdBy: ME, createdSource: "api", updatedAt: "2026-12-26T09:12:44.120Z", url: `${b.app}/crm/o/people/${PERSON}`,
  };
  const list = { object: "crm_list", id: LIST, workspaceId: WS, slug: "web_enquiries", name: "Web enquiries", objectSlug: "people", access: "write", entryCount: 42, createdAt: "2026-12-01T09:00:00.000Z", createdBy: ME, url: `${b.app}/crm/l/${LIST}` };
  const entry = {
    object: "crm_entry", id: ENTRY, workspaceId: WS, listId: LIST, listSlug: "web_enquiries", listName: "Web enquiries", recordId: PERSON, record: { id: PERSON, objectSlug: "people", name: "Priya Shah", url: record.url },
    values: { step: { id: "new", title: "New" } }, moreLinks: null, createdAt: "2026-12-26T09:12:45.010Z", createdBy: ME, updatedAt: "2026-12-26T09:12:45.010Z", url: `${b.app}/crm/l/${LIST}`,
  };
  const note = { object: "crm_note", id: NOTE, workspaceId: WS, recordId: PERSON, title: "First call", text: "Keen to start in March.", pinned: false, createdBy: ME, createdAt: "2026-12-26T09:20:00.000Z", updatedAt: "2026-12-26T09:20:00.000Z" };
  const activity = { object: "crm_activity", id: "change_1204", type: "changed", at: "2026-12-26T09:25:00.000Z", by: person, source: "api", title: null, text: null, changes: [{ attribute: "job_title", title: "Job title", from: null, to: "Buyer" }], list: null, entryId: null, direction: null, outcome: null, participants: [] };
  const task = { object: "crm_task", id: TASK, title: "Send the quote", done: false, dueDate: "2027-01-05", assignee: person, projectId: "crm", url: `${b.app}/?task=${TASK}` };

  /* ---------- parameters ---------- */
  const workspace: Param = { name: "workspace", in: "query", description: "A workspace's id. Only needed when you have a CRM in more than one; a team key uses its own.", schema: uuid(), example: WS };
  const include: Param = { name: "include", in: "query", description: "attributes: each one comes with its attributes.", schema: { type: "string", enum: ["attributes"] } };
  const obj: Param = { name: "object", in: "path", required: true, description: "The kind of record: its slug (people, companies, deals, or one of your own) or id.", schema: str(), example: "people" };
  const lst: Param = { name: "list", in: "path", required: true, description: "The list's slug or id.", schema: str(), example: "web_enquiries" };
  const id = (what: string, example: string): Param => ({ name: "id", in: "path", required: true, description: `The ${what}'s id.`, schema: uuid(), example });
  const match = (what: string): Param => ({ name: "If-Match", in: "header", description: `Optional. The ETag from your last GET or write: this only goes ahead if the ${what} hasn't changed since, else 412.`, schema: str(), example: "W/\"9f86d081884c7d65\"" });
  const filter = (example: unknown, extra = ""): Param => ({ name: "filter", in: "query", description: `JSON, URL-encoded: attribute slugs with a value, or with operators (eq, not, in, not_in, gt, gte, lt, lte, contains, starts_with, empty). All must hold; $and and $or take lists of filters. Also $name, $created_at, $updated_at and $created_by.${extra} Up to 20 conditions.`, schema: str(), example: JSON.stringify(example) });
  const sort: Param = { name: "sort", in: "query", description: "One attribute's slug, or $name, $created_at or $updated_at; put - in front for descending. Empty values come last. Default -$created_at.", schema: { type: "string", default: "-$created_at" }, example: "-$updated_at" };
  const words: Param = { name: "q", in: "query", description: "Words in the name, or in an email address, phone number, domain or other unique value.", schema: { type: "string", maxLength: 200 }, example: "shah" };
  const READ = [401, 403, 404, 429, 500], WRITE = [400, 401, 403, 404, 413, 415, 422, 429, 500], tags = ["CRM"];
  const badFilter = { "filter.stage": "\"Leed\" isn't one of the stages for Stage. Use one of: Lead, In progress, Won, Lost." };
  const badValue = { "values.owner": "Nobody in this workspace matches \"kim@foundrise.example\". Use a teammate's email address or id, or \"me\"." };
  const taken = { fields: { [`values.${EMAIL}`]: "Email addresses \"priya@acme.com\" is already used by Priya Shah." }, recordId: PERSON };
  const missing = (what: string) => ({ missing: `${what} not found.` });
  const made = { ...b.write, Location: { description: "The new one's address in this API.", schema: str() } };
  const get = (operationId: string, summary: string, description: string, parameters: Param[], responses: Responses): OpenApiOperation => ({ operationId, summary, tags, "x-kanbo-access": "read", description, parameters, responses });
  const put = (operationId: string, summary: string, description: string, parameters: Param[], body: [string, unknown] | null, responses: Responses): OpenApiOperation =>
    ({ operationId, summary, tags, "x-kanbo-access": "write", description, parameters, ...(body ? { requestBody: { required: true, content: json(ref(body[0]), body[1]) } } : {}), responses });
  const recordRef = { id: PERSON, objectSlug: "people", name: "Priya Shah" };
  const setup = { ...step, listId: LIST, objectSlug: null, archived: false, options: [{ id: "new", title: "New", color: "grey", outcome: "open", archived: false }, { id: "called", title: "Called", color: "blue", outcome: "open", archived: false }] };
  const comment = { object: "crm_comment", id: "a1b2c3d4-e5f6-4071-8293-a4b5c6d7e8f9", workspaceId: WS, recordId: PERSON, entryId: null, threadId: null, text: "She'd like a call before the quote.", mentions: [ME], resolvedAt: null, createdBy: ME, createdAt: "2026-12-26T09:31:00.000Z", editedAt: null };
  const change = { object: "crm_value_change", id: "change_1204", attribute: "job_title", at: "2026-12-26T09:25:00.000Z", from: "Buyer", to: "Head of buying", by: person, source: "api" };
  const linkedTask = { ...task, projectId: null, records: [recordRef] };
  const found = { object: "crm_activity_match", type: "note", id: NOTE, title: "First call", snippet: "Keen to start in March.", at: "2026-12-26T09:20:00.000Z", by: person, records: [{ ...recordRef, url: record.url }] };
  const figures = { object: "crm_report", workspaceId: WS, objectSlug: "deals", listSlug: null, measure: "sum", of: "value", by: "stage", every: null, currency: "GBP", percent: false, total: 48200, rows: 31, groups: [{ key: "lead", label: "Lead", value: 12700 }, { key: "won", label: "Won", value: 35500 }] };
  const attrPath: Param = { name: "attribute", in: "path", required: true, description: "The attribute's slug or id.", schema: str(), example: "job_title" };
  const optPath: Param = { name: "option", in: "path", required: true, description: "The option's id, as in the attribute's options.", schema: str(), example: "called" };
  const newAttribute = { title: "Renewal date", type: "date", description: "When their contract next runs out" }, setupNote = "Needs full access to it in Kanbo.";
  const optionColor = { type: "string", enum: ["grey", "blue", "teal", "green", "yellow", "orange", "red", "pink", "violet"], default: "grey" }, optionOutcome = { type: "string", enum: ["open", "won", "lost"], description: "A status attribute's stages only: whether it ends there." };
  const gone = { 204: { description: "Done. No body.", headers: b.rate } };

  return {
    paths: {
      "/crm/objects": {
        get: get("listCrmObjects", "List kinds of record", "The kinds of record you can see in the CRM (People, Companies, Deals and your own), and whether you can change them. While the CRM isn't switched on, every CRM endpoint answers 404 and says so.", [workspace, include],
          { 200: ok("Kinds of record, in Kanbo's order.", ref("CrmObjectList"), listEx(object)), ...errs([400, ...READ], { missing: "The CRM isn't switched on." }) }),
        post: put("createCrmObject", "Create a kind of record", "One of your own, beside people, companies and deals. It starts with a name; add the rest with POST /crm/objects/{object}/attributes. For the workspace's owner and admins.", [workspace, b.idempotency],
          ["CrmObjectCreate", { singular: "Venue", plural: "Venues" }], { 201: ok("The new kind of record, with its attributes.", ref("CrmObject"), { ...object, slug: "venues", singular: "Venue", plural: "Venues", kind: "custom", url: `${b.app}/crm/o/venues`, attributes: [] }, b.rate), ...errs(WRITE, { missing: "The CRM isn't switched on.", fields: { plural: "Give it a name." } }) }),
      },
      "/crm/objects/{object}": {
        get: get("getCrmObject", "Get a kind of record and its attributes", "Its attributes, with the slugs you use in values, filters and sorts, the options each allows, and which are required or unique.", [obj, workspace],
          { 200: ok("The kind of record.", ref("CrmObject"), { ...object, attributes: [attribute] }), ...errs([400, ...READ], { missing: "There's no kind of record called \"peeple\" here. Use one of: companies, people, deals." }) }),
      },
      "/crm/objects/{object}/records": {
        get: get("listCrmRecords", "List and filter records", "One page of a kind of record, newest first unless you sort. Linked records are shown up to 20 per attribute here (`moreLinks` has the full count).",
          [obj, filter({ job_title: { contains: "buyer" }, company: "acme.com" }, " $list takes a list's slug: records in it."), sort, words, b.limit, b.cursor, workspace],
          { 200: ok("A page of records.", ref("CrmRecordList"), listEx(record, true)), ...errs([400, ...READ], { missing: "The CRM isn't switched on.", fields: badFilter }) }),
        post: put("createCrmRecord", "Create a record", "Attributes go in `values` by slug. A value somebody else has in a unique attribute answers 409, with the record that has it in `details.recordId`. To avoid that, use upsert.", [obj, workspace, b.idempotency],
          ["CrmRecordCreate", { values: { name: "Priya Shah", [EMAIL]: ["priya@acme.com"], company: "acme.com", owner: "me" } }],
          { 201: ok("The new record, as GET shows it (Location points at it).", ref("CrmRecord"), record, made), ...errs([...WRITE, 409], { missing: "The CRM isn't switched on.", fields: badValue, conflict: taken }) }),
      },
      "/crm/objects/{object}/records/upsert": {
        post: put("upsertCrmRecord", "Create or update a record", "Looks for the record with this value in a unique attribute (`match`): changes it when there is one, creates it when there isn't. A matched attribute that holds several, like email addresses, gains the new values and keeps the ones it has; everything else you send replaces what's there.", [obj, workspace, b.idempotency],
          ["CrmRecordUpsert", { match: EMAIL, values: { [EMAIL]: ["priya@acme.com"], name: "Priya Shah", job_title: "Buyer" } }],
          { 200: ok("It was there: the updated record, with outcome \"updated\".", ref("CrmRecordSaved"), { ...record, outcome: "updated" }, b.write), 201: ok("It's new: the record, with outcome \"created\".", ref("CrmRecordSaved"), { ...record, outcome: "created" }, made), ...errs([...WRITE, 409], { missing: "The CRM isn't switched on.", fields: { match: "\"job_title\" isn't an attribute with unique values. Use one of: email_addresses." }, conflict: taken }) }),
      },
      "/crm/records/{id}": {
        get: get("getCrmRecord", "Get a record", "All of its values. An attribute with nothing in it is null, or [] when it holds several.", [id("record", PERSON)], { 200: ok("The record.", ref("CrmRecord"), record), ...errs([400, ...READ], missing("Record")) }),
        patch: put("updateCrmRecord", "Update a record", "Only the attributes you send change; null clears one. An array replaces what's there, or send { \"add\": [...], \"remove\": [...] }.", [id("record", PERSON), match("record")],
          ["CrmRecordUpdate", { values: { job_title: "Head of buying", [EMAIL]: { add: ["priya@home.example"] }, owner: null } }],
          { 200: ok("The updated record.", ref("CrmRecord"), record, b.write), ...errs([...WRITE, 409, 412], { ...missing("Record"), thing: "record", fields: badValue, conflict: taken }) }),
        delete: put("deleteCrmRecord", "Delete a record", "Takes it out of its lists too, and deletes its notes and comments. This can't be undone here.", [id("record", PERSON), match("record")], null, { ...gone, ...errs([400, 401, 403, 404, 412, 429, 500], { ...missing("Record"), thing: "record" }) }),
      },
      "/crm/records/{id}/entries": {
        get: get("listCrmRecordEntries", "The lists a record is in", "Its entry in each list you can see, newest first (up to 200).", [id("record", PERSON)], { 200: ok("Its entries.", ref("CrmEntryList"), listEx(entry)), ...errs([400, ...READ], missing("Record")) }),
      },
      "/crm/records/{id}/notes": {
        get: get("listCrmNotes", "List a record's notes", "Newest first, as plain text.", [id("record", PERSON), b.limit, b.cursor], { 200: ok("Notes.", ref("CrmNoteList"), listEx(note)), ...errs([400, ...READ], missing("Record")) }),
        post: put("addCrmNote", "Add a note to a record", "Written by the key's owner. A title, some text, or both.", [id("record", PERSON), b.idempotency], ["CrmNoteCreate", { title: "First call", text: "Keen to start in March." }],
          { 201: ok("The new note.", ref("CrmNote"), note, b.rate), ...errs(WRITE, { ...missing("Record"), fields: { text: "Write something: a title, some text or both." } }) }),
      },
      "/crm/records/{id}/activity": {
        get: get("listCrmActivity", "A record's recent activity", "What has happened, newest first: emails and meetings (a title only when their owner shares it, and never an email's text), calls, notes, comments and changes. What somebody changed in one go is one line, and a change to a long list of links has only the ones taken away (from) and added (to). A page can hold a few more than limit, so that a moment is never split.", [id("record", PERSON), b.limit, b.cursor],
          { 200: ok("Activity.", ref("CrmActivityList"), listEx(activity)), ...errs([400, ...READ], missing("Record")) }),
      },
      "/crm/records/{id}/tasks": {
        get: get("listCrmRecordTasks", "A record's tasks", "The Kanbo tasks linked to it (up to 200). They're ordinary tasks: change them with /tasks.", [id("record", PERSON), { name: "done", in: "query", description: "true includes finished ones (default false).", schema: { type: "boolean", default: false } }],
          { 200: ok("Tasks, soonest first.", ref("CrmTaskList"), listEx(task)), ...errs([400, ...READ], missing("Record")) }),
      },
      "/crm/search": {
        get: get("searchCrm", "Search records", "Every kind of record at once, best match first: names, email addresses, phone numbers and domains. One page, up to limit.", [{ ...words, required: true }, { name: "objects", in: "query", description: "Only these kinds, comma-separated.", schema: str(), example: "people,companies" }, b.limit, workspace],
          { 200: ok("The best matches.", ref("CrmRecordList"), listEx(record)), ...errs([400, ...READ], { missing: "The CRM isn't switched on.", fields: { q: "Say what to look for." } }) }),
      },
      "/crm/lists": {
        get: get("listCrmLists", "List the CRM's lists", "The lists you can see, with the kind of record each holds and how many are in it.", [workspace, include], { 200: ok("Lists, in Kanbo's order.", ref("CrmListList"), listEx(list)), ...errs([400, ...READ], { missing: "The CRM isn't switched on." }) }),
        post: put("createCrmList", "Create a list", "Of one kind of record, with up to 50 attributes of its own (each as in POST /crm/lists/{list}/attributes). Everybody in the workspace who can see the records can use it; change who in Kanbo.", [workspace, b.idempotency],
          ["CrmListCreate", { name: "Web enquiries", object: "people", attributes: [{ title: "Step", type: "status", options: ["New", { title: "Called", color: "blue" }] }] }],
          { 201: ok("The new list, with its attributes.", ref("CrmList"), { ...list, entryCount: 0, attributes: [step] }, b.rate), ...errs(WRITE, { missing: "The CRM isn't switched on.", fields: { object: "Say which kind of record it holds, like people." } }) }),
      },
      "/crm/lists/{list}": {
        get: get("getCrmList", "Get a list and its attributes", "A list has attributes of its own, kept with each entry.", [lst, workspace], { 200: ok("The list.", ref("CrmList"), { ...list, attributes: [step] }), ...errs([400, ...READ], { missing: "There's no list called \"web\" here. Use one of: web_enquiries." }) }),
      },
      "/crm/lists/{list}/entries": {
        get: get("listCrmEntries", "Who is in a list", "One page of a list's entries, newest first unless you sort. Filter and sort by the list's own slugs, or by the record's with `record.` in front.",
          [lst, filter({ step: "New", "record.job_title": { contains: "buyer" } }), sort, words, b.limit, b.cursor, workspace], { 200: ok("A page of entries.", ref("CrmEntryList"), listEx(entry, true)), ...errs([400, ...READ], { missing: "There's no list called \"web\" here. Use one of: web_enquiries.", fields: { "filter.step": "\"Nw\" isn't one of the stages for Step. Use one of: New, Called." } }) }),
        post: put("addCrmEntry", "Add a record to a list", "`values` are the list's own attributes. A record can be in a list more than once; with `once: true` one that's there already is updated instead, which is what a form or a sync wants.", [lst, workspace, b.idempotency],
          ["CrmEntryCreate", { recordId: PERSON, values: { step: "New" }, once: true }],
          { 200: ok("It was there (with once): the updated entry, with outcome \"updated\".", ref("CrmEntrySaved"), { ...entry, outcome: "updated" }, b.write), 201: ok("The new entry, with outcome \"created\".", ref("CrmEntrySaved"), { ...entry, outcome: "created" }, made), ...errs([...WRITE, 409], { missing: "There's no list called \"web\" here. Use one of: web_enquiries.", fields: { "values.step": "\"Nw\" isn't one of the stages for Step. Use one of: New, Called." } }) }),
      },
      "/crm/entries/{id}": {
        get: get("getCrmEntry", "Get a list entry", "A record's place in a list, with the list's own values.", [id("entry", ENTRY)], { 200: ok("The entry.", ref("CrmEntry"), entry), ...errs([400, ...READ], missing("List entry")) }),
        patch: put("updateCrmEntry", "Update a list entry", "Change the list's own values, for example to move it to the next step. The record's own values are changed on the record.", [id("entry", ENTRY), match("list entry")], ["CrmEntryUpdate", { values: { step: "Called" } }],
          { 200: ok("The updated entry.", ref("CrmEntry"), { ...entry, values: { step: { id: "called", title: "Called" } } }, b.write), ...errs([...WRITE, 412], { ...missing("List entry"), thing: "list entry", fields: { "values.step": "\"Rung\" isn't one of the stages for Step. Use one of: New, Called." } }) }),
        delete: put("removeCrmEntry", "Remove a record from a list", "The record itself stays.", [id("entry", ENTRY), match("list entry")], null, { ...gone, ...errs([400, 401, 403, 404, 412, 429, 500], { ...missing("List entry"), thing: "list entry" }) }),
      },
      "/crm/objects/{object}/attributes": {
        post: put("addCrmObjectAttribute", "Add an attribute to a kind of record", `A select or status attribute comes with its options, a record one with the kinds it links to (and, with \`inverse\`, the attribute that shows the link from the other side). Formulas are written in Kanbo. ${setupNote}`, [obj, workspace, b.idempotency], ["CrmAttributeCreate", newAttribute],
          { 201: ok("The new attribute.", ref("CrmAttributeSetup"), { ...setup, id: "c2d3e4f5-0617-4283-8940-516273849506", slug: "renewal_date", title: "Renewal date", description: "When their contract next runs out", type: "date", options: null, listId: null, objectSlug: "people" }, b.rate), ...errs(WRITE, { missing: "The CRM isn't switched on.", fields: { options: "Give a status attribute its stages, in order." } }) }),
      },
      "/crm/lists/{list}/attributes": {
        post: put("addCrmListAttribute", "Add an attribute to a list", `Kept with each entry, not on the record. ${setupNote}`, [lst, workspace, b.idempotency], ["CrmAttributeCreate", { title: "Step", type: "status", options: ["New", { title: "Called", color: "blue", outcome: "open" }] }],
          { 201: ok("The new attribute.", ref("CrmAttributeSetup"), setup, b.rate), ...errs(WRITE, { missing: "There's no list called \"web\" here. Use one of: web_enquiries.", fields: { type: "Use one of: text, number, currency, checkbox, date, status…" } }) }),
      },
      "/crm/attributes/{id}": {
        get: get("getCrmAttribute", "Get an attribute", "How it's set up, archived options too.", [id("attribute", step.id)], { 200: ok("The attribute.", ref("CrmAttributeSetup"), setup), ...errs([400, ...READ], missing("Attribute")) }),
        patch: put("updateCrmAttribute", "Update or archive an attribute", `Its slug and type stay as they are. Archiving hides it and keeps what's in it; \`archived: false\` brings it back. Deleting one for good is only in Kanbo. ${setupNote}`, [id("attribute", step.id)], ["CrmAttributeUpdate", { title: "Stage", required: true }],
          { 200: ok("The updated attribute.", ref("CrmAttributeSetup"), { ...setup, title: "Stage", required: true }, b.rate), ...errs(WRITE, { ...missing("Attribute"), fields: { currency: "Only for currency attributes." } }) }),
      },
      "/crm/attributes/{id}/options": {
        post: put("addCrmOption", "Add an option or a stage", `At the end, to a select or status attribute. ${setupNote}`, [id("attribute", step.id), b.idempotency], ["CrmOptionCreate", { title: "Quoted", color: "yellow", outcome: "open" }],
          { 201: ok("The attribute, with all its options.", ref("CrmAttributeSetup"), { ...setup, options: [...setup.options, { id: "quoted", title: "Quoted", color: "yellow", outcome: "open", archived: false }] }, b.rate), ...errs(WRITE, { ...missing("Attribute"), fields: { title: "Two options are called \"Quoted\"." } }) }),
      },
      "/crm/attributes/{id}/options/{option}": {
        patch: put("updateCrmOption", "Update or archive an option or a stage", `Records that have it keep it: a new title shows on all of them, and an archived one stays on them but can't be chosen again. ${setupNote}`, [id("attribute", step.id), optPath], ["CrmOptionUpdate", { title: "Spoken to" }],
          { 200: ok("The attribute, with all its options.", ref("CrmAttributeSetup"), { ...setup, options: [setup.options[0], { ...setup.options[1], title: "Spoken to" }] }, b.rate), ...errs(WRITE, { ...missing("Option"), fields: { color: "Use one of: grey, blue, teal, green, yellow, orange, red, pink, violet." } }) }),
      },
      "/crm/records/{id}/values/{attribute}": {
        get: get("listCrmRecordHistory", "A record's past values", "Every change to one attribute, newest first: from what, to what, who by and when. An attribute Kanbo works out (a formula, the last interaction) has no history.", [id("record", PERSON), attrPath, b.limit, b.cursor], { 200: ok("Its changes.", ref("CrmValueChangeList"), listEx(change)), ...errs([400, ...READ], missing("Record")) }),
      },
      "/crm/entries/{id}/values/{attribute}": {
        get: get("listCrmEntryHistory", "A list entry's past values", "The same for one of a list's own attributes, like the steps somebody has been through.", [id("entry", ENTRY), { ...attrPath, example: "step" }, b.limit, b.cursor], { 200: ok("Its changes.", ref("CrmValueChangeList"), listEx({ ...change, attribute: "step", from: { id: "new", title: "New" }, to: { id: "called", title: "Called" } })), ...errs([400, ...READ], missing("List entry")) }),
      },
      "/crm/notes": {
        get: get("listAllCrmNotes", "List every note", "Every note you can read, on any record, newest first.", [b.limit, b.cursor, workspace], { 200: ok("Notes.", ref("CrmNoteList"), listEx(note, true)), ...errs([400, ...READ], { missing: "The CRM isn't switched on." }) }),
      },
      "/crm/notes/{id}": {
        get: get("getCrmNote", "Get a note", "As plain text.", [id("note", NOTE)], { 200: ok("The note.", ref("CrmNote"), note), ...errs([400, ...READ], missing("Note")) }),
        delete: put("deleteCrmNote", "Delete a note", "For people who can change the record it's on. This can't be undone.", [id("note", NOTE)], null, { ...gone, ...errs([400, 401, 403, 404, 429, 500], missing("Note")) }),
      },
      "/crm/records/{id}/comments": {
        get: get("listCrmComments", "A record's comments", "Newest first. `threadId` is the comment one answers; `entryId` is the list entry it was written on, if it was.", [id("record", PERSON), b.limit, b.cursor], { 200: ok("Comments.", ref("CrmCommentList"), listEx(comment)), ...errs([400, ...READ], missing("Record")) }),
        post: put("addCrmComment", "Comment on a record", "Written by the key's owner. People in `mentions` are told, if they can see the record.", [id("record", PERSON), b.idempotency], ["CrmCommentCreate", { text: "She'd like a call before the quote.", mentions: ["sam@foundrise.example"] }],
          { 201: ok("The new comment.", ref("CrmComment"), comment, b.rate), ...errs(WRITE, { ...missing("Record"), fields: { text: "Write something." } }) }),
      },
      "/crm/comments/{id}": {
        delete: put("deleteCrmComment", "Delete a comment", "Your own, or anybody's with full access to the record. Its answers go too. This can't be undone.", [id("comment", comment.id)], null, { ...gone, ...errs([400, 401, 403, 404, 429, 500], missing("Comment")) }),
      },
      "/crm/tasks": {
        get: get("listCrmTasks", "List tasks about records", "The Kanbo tasks linked to records, soonest first (up to 200). A task is there for the whole team; `records` has the ones it's about that you can see. They're ordinary tasks: read more and change them with /tasks.",
          [{ name: "record", in: "query", description: "Only those about this record: its id.", schema: uuid(), example: PERSON }, { name: "assignee", in: "query", description: "Only this teammate's: an email address, an id or \"me\".", schema: str(), example: "me" }, { name: "due", in: "query", description: "Only these: overdue, due today, in the next week, or with no date.", schema: { type: "string", enum: ["overdue", "today", "week", "none"] } }, { name: "done", in: "query", description: "true includes finished ones (default false).", schema: { type: "boolean", default: false } }, workspace],
          { 200: ok("Tasks, soonest first.", ref("CrmLinkedTaskList"), listEx(linkedTask)), ...errs([400, ...READ], { missing: "The CRM isn't switched on.", fields: { due: "Use one of: overdue, today, week, none." } }) }),
        post: put("createCrmTask", "Create a task about records", "An ordinary Kanbo task, linked to up to 100 records. It's yours unless you say whose; whoever gets it is told.", [workspace, b.idempotency], ["CrmTaskCreate", { title: "Send the quote", dueDate: "2027-01-05", assignee: "sam@foundrise.example", recordIds: [PERSON] }],
          { 201: ok("The new task.", ref("CrmLinkedTask"), linkedTask, b.rate), ...errs(WRITE, { ...missing("Record"), fields: { assignee: "Nobody in this workspace matches \"kim@foundrise.example\". Use a teammate's email address or id, or \"me\"." } }) }),
      },
      "/crm/search/activity": {
        get: get("searchCrmActivity", "Search notes, emails, calls and meetings", "What was written, said or planned about your records, newest first: notes, comments, tasks, calls, other activity, emails (by their subject; Kanbo doesn't keep an email's text) and meetings (by their title), as far as their owner shares them. One page of up to 50.",
          [{ name: "q", in: "query", required: true, description: "The words to look for.", schema: { type: "string", maxLength: 200 }, example: "quote" }, { name: "types", in: "query", description: "Only these, comma-separated: note, comment, task, call, activity, email, meeting.", schema: str(), example: "note,email" }, { name: "record", in: "query", description: "Only about this record: its id.", schema: uuid(), example: PERSON }, { ...b.limit, schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } }, workspace],
          { 200: ok("What matches.", ref("CrmActivityMatchList"), listEx(found)), ...errs([400, ...READ], { missing: "The CRM isn't switched on.", fields: { q: "Say what to look for." } }) }),
      },
      "/crm/report": {
        get: get("getCrmReport", "Count, sum or average", "How many records there are, or the sum, average, smallest or largest of a number, in all or for each stage, person, month and so on. Worked out from the records you can see, up to 50,000 at once.",
          [{ name: "object", in: "query", description: "A kind of record: its slug or id. This or list.", schema: str(), example: "deals", "x-in-example": true }, { name: "list", in: "query", description: "A list's slug or id. Its own attributes go by slug, the record's with `record.` in front.", schema: str() }, { name: "measure", in: "query", description: "What to work out.", schema: { type: "string", enum: ["count", "sum", "avg", "min", "max"], default: "count" }, example: "sum", "x-in-example": true },
            { name: "of", in: "query", description: "The number, currency or rating attribute to work it out from. Not for a count.", schema: str(), example: "value", "x-in-example": true }, { name: "by", in: "query", description: "A figure for each of these: an attribute's slug, $created_at or $created_by. The 50 largest.", schema: str(), example: "stage", "x-in-example": true },
            { name: "every", in: "query", description: "When by is a date: how to split it.", schema: { type: "string", enum: ["day", "week", "month", "quarter", "year"], default: "month" } }, filter({ stage: { not: "Lost" } }), workspace],
          { 200: ok("The figures.", ref("CrmReport"), figures), ...errs([400, ...READ], { missing: "There's no kind of record called \"deal\" here. Use one of: companies, people, deals.", fields: { of: "There's nothing called \"amount\" to use here. Use one of: value." } }) }),
      },
    },
    schemas: {
      CrmAttribute: out(["object", "id", "slug", "title", "type", "multi", "required", "unique", "readOnly"], {
        object: { const: "crm_attribute" }, id: uuid(), slug: str("Its key in values, filters and sorts."), title: str(), description: str(),
        type: { type: "string", enum: ["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "name", "email", "phone", "domain", "url", "location", "user", "record", "formula", "interaction", "strength"] },
        multi: { type: "boolean", description: "Holds several values: an array." }, required: { type: "boolean" }, unique: { type: "boolean", description: "No two records share a value, so you can upsert on it." }, readOnly: { type: "boolean", description: "Kanbo works it out: it can't be set." },
        options: { type: ["array", "null"], description: "select and status: what it allows.", items: out(["id", "title"], { id: str(), title: str(), outcome: { type: "string", enum: ["open", "won", "lost"] } }) },
        objects: { type: ["array", "null"], description: "record: the kinds it links to.", items: str() }, currency: nstr("currency: its ISO code."), percent: { type: ["boolean", "null"], description: "number: shown as a percentage, stored as a fraction (0.2 is 20%)." },
      }),
      CrmObject: out(["object", "id", "workspaceId", "slug", "singular", "plural", "kind", "access", "url"], {
        object: { const: "crm_object" }, id: uuid(), workspaceId: uuid(), slug: str(), singular: str(), plural: str(), kind: { type: "string", enum: ["standard", "custom"] }, access: { type: "string", enum: ["read", "write"], description: "What you can do with its records." }, url,
        attributes: { type: "array", description: "On one kind of record, and in the list with include=attributes.", items: ref("CrmAttribute") },
      }),
      CrmRecord: out(["object", "id", "workspaceId", "objectSlug", "name", "values", "moreLinks", "createdAt", "updatedAt", "url"], {
        object: { const: "crm_record" }, id: uuid(), workspaceId: uuid(), objectSlug: str(), name: str("Its display name."),
        values: values("Every attribute by slug. Text, numbers, dates and booleans as they are; name { first, last, full }; location { line1, city, region, postcode, country }; option and stage { id, title }; person { id, name, email }; linked record { id, objectSlug, name } (name and objectSlug null when you can't see it); interaction { at, kind, person }. Attributes with multi give arrays."),
        moreLinks: { type: ["object", "null"], additionalProperties: { type: "integer" }, description: "How many links there are in all, for attributes where only the first are shown (100 on one record, 20 in a list)." },
        logoUrl: { type: ["string", "null"] }, createdAt: time, createdBy: { type: ["string", "null"], format: "uuid" }, createdSource: str("person, import, email, calendar, workflow, form, api…"), updatedAt: time, url,
      }),
      CrmRecordSaved: { allOf: [ref("CrmRecord"), out(["outcome"], { outcome: { type: "string", enum: ["created", "updated"] } })] },
      CrmRecordCreate: out(["values"], { values: values("Attributes by slug. Options and stages by title or id; people by email address, id or \"me\"; linked records by id or a unique value (an email address, a domain); dates YYYY-MM-DD; times ISO 8601 with a zone."), logoUrl: { type: ["string", "null"], description: "A picture for it: an https address." } }),
      CrmRecordUpdate: { type: "object", properties: { values: values("The attributes to change. null clears one. For one that holds several: an array replaces them, { add: [...], remove: [...] } changes some."), logoUrl: { type: ["string", "null"] } } },
      CrmRecordUpsert: out(["match", "values"], { match: str("The slug of a unique attribute. Its value has to be in values."), values: values("As in create."), logoUrl: { type: ["string", "null"] } }),
      CrmList: out(["object", "id", "workspaceId", "slug", "name", "objectSlug", "access", "entryCount", "url"], {
        object: { const: "crm_list" }, id: uuid(), workspaceId: uuid(), slug: str(), name: str(), objectSlug: nstr("The kind of record it holds."), access: { type: "string", enum: ["read", "write"] }, entryCount: { type: "integer" }, createdAt: time, createdBy: { type: ["string", "null"], format: "uuid" }, url,
        attributes: { type: "array", description: "On one list, and with include=attributes.", items: ref("CrmAttribute") },
      }),
      CrmEntry: out(["object", "id", "workspaceId", "listId", "listSlug", "recordId", "record", "values", "createdAt", "updatedAt", "url"], {
        object: { const: "crm_entry" }, id: uuid(), workspaceId: uuid(), listId: uuid(), listSlug: str(), listName: str(), recordId: uuid(),
        record: out(["id", "name"], { id: uuid(), objectSlug: nstr(), name: nstr(), url }), values: values("The list's own attributes by slug, in the same shapes as a record's."), moreLinks: { type: ["object", "null"] },
        createdAt: time, createdBy: { type: ["string", "null"], format: "uuid" }, updatedAt: time, url,
      }),
      CrmEntrySaved: { allOf: [ref("CrmEntry"), out(["outcome"], { outcome: { type: "string", enum: ["created", "updated"] } })] },
      CrmEntryCreate: out(["recordId"], { recordId: uuid("The record to add."), values: values("The list's own attributes by slug."), once: { type: "boolean", default: false, description: "Update the record's entry if it has one, instead of adding another." } }),
      CrmEntryUpdate: out(["values"], { values: values("The list's own attributes to change.") }),
      CrmNote: out(["object", "id", "workspaceId", "recordId", "title", "text", "createdAt", "updatedAt"], { object: { const: "crm_note" }, id: uuid(), workspaceId: uuid(), recordId: { type: ["string", "null"], format: "uuid" }, title: str(), text: str("Plain text. A record mentioned in it is there by its name, or as \"a record\" if you can't open it."), pinned: { type: "boolean" }, createdBy: { type: ["string", "null"], format: "uuid" }, createdAt: time, updatedAt: time }),
      CrmNoteCreate: { type: "object", properties: { title: { type: "string", maxLength: 500 }, text: { type: "string", maxLength: 50000 } } },
      CrmActivity: out(["object", "id", "type", "at", "by", "changes"], {
        object: { const: "crm_activity" }, id: str(), type: { type: "string", enum: ["email", "meeting", "call", "activity", "note", "comment", "created", "changed", "restored", "deleted", "merged", "added_to_list", "removed_from_list"] }, at: time,
        by: { type: ["object", "null"], description: "Who did it." }, source: nstr("For changes: person, api, import, workflow…"), title: nstr(), text: nstr(), changes: { type: "array", items: out(["attribute", "from", "to"], { attribute: str("Its slug."), title: str(), from: {}, to: {} }) },
        list: { type: ["object", "null"] }, entryId: { type: ["string", "null"] }, direction: nstr("Emails: in or out."), outcome: nstr("Calls."), participants: { type: "array", items: { type: "object" } },
      }),
      CrmTask: out(["object", "id", "title", "done", "dueDate", "assignee", "url"], { object: { const: "crm_task" }, id: uuid(), title: str(), done: { type: "boolean" }, dueDate: { type: ["string", "null"], format: "date" }, assignee: { type: ["object", "null"] }, projectId: nstr(), url }),
      CrmObjectCreate: out(["singular", "plural"], { singular: { type: "string", maxLength: 60, description: "One of them: Venue." }, plural: { type: "string", maxLength: 60, description: "Several: Venues. Its slug comes from this." } }),
      CrmListCreate: out(["name", "object"], { name: { type: "string", maxLength: 100 }, object: str("The kind of record it holds: a slug or id."), attributes: { type: "array", maxItems: 50, description: "The list's own.", items: ref("CrmAttributeCreate") } }),
      CrmOptionCreate: out(["title"], { title: { type: "string", maxLength: 200 }, color: optionColor, outcome: optionOutcome }),
      CrmOptionUpdate: { type: "object", properties: { title: { type: "string", maxLength: 200 }, color: optionColor, outcome: optionOutcome, archived: { type: "boolean", description: "true: no longer offered, and kept on the records that have it." } } },
      CrmAttributeSetup: out(["object", "id", "slug", "title", "type", "multi", "required", "unique", "readOnly", "archived"], {
        object: { const: "crm_attribute" }, id: uuid(), slug: str(), title: str(), description: str(), type: str(), multi: { type: "boolean" }, required: { type: "boolean" }, unique: { type: "boolean" }, readOnly: { type: "boolean" },
        objectSlug: nstr("The kind of record it belongs to."), listId: { type: ["string", "null"], format: "uuid", description: "Or the list." }, archived: { type: "boolean" },
        options: { type: ["array", "null"], description: "select and status: every one, archived ones too.", items: out(["id", "title", "color", "archived"], { id: str(), title: str(), color: optionColor, outcome: optionOutcome, archived: { type: "boolean" } }) }, objects: { type: ["array", "null"], items: str() }, currency: nstr(), percent: { type: ["boolean", "null"] },
      }),
      CrmAttributeCreate: out(["title", "type"], {
        title: { type: "string", maxLength: 100 }, slug: str("Its key in values. Made from the title if you leave it out."), type: { type: "string", enum: ["text", "number", "currency", "checkbox", "date", "timestamp", "rating", "select", "status", "name", "email", "phone", "domain", "url", "location", "user", "record"] }, description: { type: ["string", "null"], maxLength: 1000 },
        multi: { type: "boolean", description: "Holds several values, for types that can." }, required: { type: "boolean" }, unique: { type: "boolean", description: "No two records share a value. For text, numbers, emails, phones, domains and web addresses on a kind of record." },
        options: { type: "array", maxItems: 500, description: "select and status: titles, or { title, color, outcome }, in order.", items: { type: ["string", "object"] } },
        objects: { type: "array", description: "record: the kinds it can link to, by slug or id.", items: str() }, inverse: { ...out(["title"], { title: str(), multi: { type: "boolean", default: false } }), description: "record, to one kind: the attribute that shows the link from the other side." },
        currency: str("currency: its ISO code. The workspace's, if you leave it out."), percent: { type: "boolean", description: "number: shown as a percentage, stored as a fraction." },
      }),
      CrmAttributeUpdate: { type: "object", properties: { title: { type: "string", maxLength: 100 }, description: { type: ["string", "null"], maxLength: 1000 }, multi: { type: "boolean" }, required: { type: "boolean" }, unique: { type: "boolean" }, currency: str("currency attributes."), percent: { type: "boolean", description: "number attributes." }, archived: { type: "boolean" } } },
      CrmValueChange: out(["object", "id", "attribute", "at", "from", "to", "by", "source"], { object: { const: "crm_value_change" }, id: str(), attribute: str("Its slug."), at: time, from: { description: "What it was, in the shape GET gives. null: nothing." }, to: { description: "What it became." }, by: { type: ["object", "null"], description: "Who did it: id, name, email." }, source: str("person, api, import, workflow…") }),
      CrmComment: out(["object", "id", "workspaceId", "recordId", "text", "createdAt"], {
        object: { const: "crm_comment" }, id: uuid(), workspaceId: uuid(), recordId: uuid(), entryId: { type: ["string", "null"], format: "uuid" }, threadId: { type: ["string", "null"], format: "uuid" }, text: str(), mentions: { type: "array", items: uuid() }, resolvedAt: { type: ["string", "null"], format: "date-time" }, createdBy: { type: ["string", "null"], format: "uuid" }, createdAt: time, editedAt: { type: ["string", "null"], format: "date-time" },
      }),
      CrmCommentCreate: out(["text"], { text: { type: "string", maxLength: 20000 }, mentions: { type: "array", maxItems: 50, description: "Teammates to tell, by email address or id.", items: str() }, entryId: { type: ["string", "null"], format: "uuid", description: "The list entry it's about: only people who can see that list see it." }, replyTo: { type: ["string", "null"], format: "uuid", description: "The comment it answers." } }),
      CrmLinkedTask: { allOf: [ref("CrmTask"), out(["records"], { records: { type: "array", description: "The records it's about that you can see.", items: { type: "object" } } })] },
      CrmTaskCreate: out(["title"], { title: { type: "string", maxLength: 500 }, dueDate: { type: ["string", "null"], format: "date" }, assignee: { type: ["string", "null"], description: "An email address, an id or \"me\". Yours if you leave it out; null for nobody's." }, recordIds: { type: "array", maxItems: 100, items: uuid() } }),
      CrmActivityMatch: out(["object", "type", "id", "title", "snippet", "at", "by", "records"], { object: { const: "crm_activity_match" }, type: { type: "string", enum: ["note", "comment", "task", "call", "activity", "email", "meeting"] }, id: str(), title: nstr(), snippet: nstr("Where the words are."), at: time, by: { type: ["object", "null"] }, records: { type: "array", description: "What it's about: up to 20 you can see.", items: { type: "object" } } }),
      CrmReport: out(["object", "measure", "total", "rows", "groups"], {
        object: { const: "crm_report" }, workspaceId: uuid(), objectSlug: str(), listSlug: nstr(), measure: str(), of: nstr(), by: nstr(), every: nstr(), currency: nstr("The figures are money, in this."), percent: { type: "boolean", description: "The figures are fractions: 0.2 is 20%." }, total: { type: ["number", "null"], description: "Over all of them. null: nothing to work out." }, rows: { type: "integer", description: "How many records or entries it's from." },
        groups: { type: "array", description: "With by: one for each. A record in two of them counts in both.", items: out(["key", "label", "value"], { key: nstr("null: the ones with nothing there."), label: str(), value: { type: ["number", "null"] } }) },
      }),
      CrmValueChangeList: b.listSchema("CrmValueChange"), CrmCommentList: b.listSchema("CrmComment"), CrmLinkedTaskList: b.listSchema("CrmLinkedTask"), CrmActivityMatchList: b.listSchema("CrmActivityMatch"),
      CrmObjectList: b.listSchema("CrmObject"), CrmRecordList: b.listSchema("CrmRecord"), CrmListList: b.listSchema("CrmList"), CrmEntryList: b.listSchema("CrmEntry"), CrmNoteList: b.listSchema("CrmNote"), CrmActivityList: b.listSchema("CrmActivity"), CrmTaskList: b.listSchema("CrmTask"),
    },
  };
}
