// ============================================================
// KANBO — public API v1: the CRM's endpoints (0062).
//
// Kept apart from coreRoutes: the pipeline mounts [...coreRoutes,
// ...webhookRoutes, ...crmRoutes], and Kanbo's MCP server the core and CRM
// ones. Everything here answers 404 "The CRM isn't switched on" until
// migration 0062 has run (crmHandlers.ts), so it can be deployed first.
// ============================================================
import type { Route } from "./router.ts";
import {
  addEntry, addNote, createRecord, deleteRecord, getEntry, getList, getObject, getRecord, listActivity, listEntries, listLists, listNotes, listObjects,
  listRecordEntries, listRecords, listRecordTasks, removeEntry, searchRecords, updateEntry, updateRecord, upsertRecord,
} from "./crmHandlers.ts";
import {
  addComment, addListAttribute, addObjectAttribute, addOption, allNotes, createList, createObject, createTask, deleteComment, deleteNote, entryHistory, getAttribute, getNote,
  listComments, listTasks, recordHistory, report, searchActivity, updateAttribute, updateOption,
} from "./crmMore.ts";

export const crmRoutes: Route[] = [
  { method: "GET", path: "/crm/objects", handler: listObjects, summary: "List kinds of record" },
  { method: "GET", path: "/crm/objects/:object", handler: getObject, summary: "Get a kind of record and its attributes" },
  { method: "GET", path: "/crm/objects/:object/records", handler: listRecords, summary: "List and filter records" },
  { method: "POST", path: "/crm/objects/:object/records", handler: createRecord, summary: "Create a record" },
  { method: "POST", path: "/crm/objects/:object/records/upsert", handler: upsertRecord, summary: "Create or update a record" },
  { method: "GET", path: "/crm/records/:id", handler: getRecord, summary: "Get a record" },
  { method: "PATCH", path: "/crm/records/:id", handler: updateRecord, summary: "Update a record" },
  { method: "DELETE", path: "/crm/records/:id", handler: deleteRecord, summary: "Delete a record" },
  { method: "GET", path: "/crm/records/:id/entries", handler: listRecordEntries, summary: "The lists a record is in" },
  { method: "GET", path: "/crm/records/:id/notes", handler: listNotes, summary: "A record's notes" },
  { method: "POST", path: "/crm/records/:id/notes", handler: addNote, summary: "Add a note to a record" },
  { method: "GET", path: "/crm/records/:id/activity", handler: listActivity, summary: "A record's recent activity" },
  { method: "GET", path: "/crm/records/:id/tasks", handler: listRecordTasks, summary: "A record's tasks" },
  { method: "GET", path: "/crm/search", handler: searchRecords, summary: "Search records" },
  { method: "GET", path: "/crm/lists", handler: listLists, summary: "List the CRM's lists" },
  { method: "GET", path: "/crm/lists/:list", handler: getList, summary: "Get a list and its attributes" },
  { method: "GET", path: "/crm/lists/:list/entries", handler: listEntries, summary: "Who is in a list" },
  { method: "POST", path: "/crm/lists/:list/entries", handler: addEntry, summary: "Add a record to a list" },
  { method: "GET", path: "/crm/entries/:id", handler: getEntry, summary: "Get a list entry" },
  { method: "PATCH", path: "/crm/entries/:id", handler: updateEntry, summary: "Update a list entry" },
  { method: "DELETE", path: "/crm/entries/:id", handler: removeEntry, summary: "Remove a record from a list" },
  // crmMore.ts
  { method: "POST", path: "/crm/objects", handler: createObject, summary: "Create a kind of record" },
  { method: "POST", path: "/crm/lists", handler: createList, summary: "Create a list" },
  { method: "POST", path: "/crm/objects/:object/attributes", handler: addObjectAttribute, summary: "Add an attribute to a kind of record" },
  { method: "POST", path: "/crm/lists/:list/attributes", handler: addListAttribute, summary: "Add an attribute to a list" },
  { method: "GET", path: "/crm/attributes/:id", handler: getAttribute, summary: "Get an attribute" },
  { method: "PATCH", path: "/crm/attributes/:id", handler: updateAttribute, summary: "Update or archive an attribute" },
  { method: "POST", path: "/crm/attributes/:id/options", handler: addOption, summary: "Add an option or a stage" },
  { method: "PATCH", path: "/crm/attributes/:id/options/:option", handler: updateOption, summary: "Update or archive an option or a stage" },
  { method: "GET", path: "/crm/records/:id/values/:attribute", handler: recordHistory, summary: "A record's past values" },
  { method: "GET", path: "/crm/entries/:id/values/:attribute", handler: entryHistory, summary: "A list entry's past values" },
  { method: "GET", path: "/crm/notes", handler: allNotes, summary: "List every note" },
  { method: "GET", path: "/crm/notes/:id", handler: getNote, summary: "Get a note" },
  { method: "DELETE", path: "/crm/notes/:id", handler: deleteNote, summary: "Delete a note" },
  { method: "GET", path: "/crm/records/:id/comments", handler: listComments, summary: "A record's comments" },
  { method: "POST", path: "/crm/records/:id/comments", handler: addComment, summary: "Comment on a record" },
  { method: "DELETE", path: "/crm/comments/:id", handler: deleteComment, summary: "Delete a comment" },
  { method: "GET", path: "/crm/tasks", handler: listTasks, summary: "List tasks about records" },
  { method: "POST", path: "/crm/tasks", handler: createTask, summary: "Create a task about records" },
  { method: "GET", path: "/crm/search/activity", handler: searchActivity, summary: "Search notes, emails, calls and meetings" },
  { method: "GET", path: "/crm/report", handler: report, summary: "Count, sum or average" },
];
