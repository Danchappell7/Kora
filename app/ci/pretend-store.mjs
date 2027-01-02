// A fuller week for the store's pictures (pretend.mjs with STORE=1): three projects, a team of four, what each has on, and today's meetings.
// The tests have the plain one, where they can count on an empty day. Everybody and everything here is made up.
import { randomUUID } from "node:crypto";

const id = (kind, n) => `0a0a0a0a-0000-4000-8000-0000000${kind}${String(n).padStart(4, "0")}`;
const pad = (n) => String(n).padStart(2, "0");
/** So many working days from today, as this machine's calendar has it. */
const from = (n) => { const d = new Date(), step = Math.sign(n); for (let left = Math.abs(n); left; ) { d.setDate(d.getDate() + step); if (d.getDay() % 6) left--; } return d; };
const day = (n) => { const d = from(n); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const at = (n, hour, minute = 0) => { const d = from(n); d.setHours(hour, minute, 0, 0); return d.toISOString(); };

/** Fills the pretend service's tables. Gives back the meetings in Ada's calendar. */
export function fill(tables, { ada, leo, WS }) {
  const nia = { id: id("0", 3), name: "Nia Walsh", email: "nia@acme.example" }, sam = { id: id("0", 4), name: "Sam Reyes", email: "sam@acme.example" };
  for (const who of [nia, sam]) tables.workspace_members.push({ id: randomUUID(), workspace_id: WS, user_id: who.id, name: who.name, email: who.email, role: "member", status: "active", joined_at: ada.created_at });

  const shop = tables.projects[0].id, launch = id("b", 2), site = id("b", 3);
  tables.projects.push(
    { id: launch, workspace_id: WS, name: "Spring launch", emoji: "🌱", color: "oklch(0.7 0.15 150)", owner_id: ada.id, created_at: ada.created_at },
    { id: site, workspace_id: WS, name: "New website", emoji: "🖥️", color: "oklch(0.68 0.16 290)", owner_id: leo.id, created_at: ada.created_at });

  // project, title, who, state, days from today, time, how much it matters, hours
  const tasks = [
    [launch, "Write the launch email", ada, "progress", 0, "11:00", "high", 2], [shop, "Choose the paint for the front", ada, "todo", 0, null, "medium", 1],
    [site, "Check the new booking page", ada, "review", 0, "15:30", "high", 1], [shop, "Confirm the electrician", ada, "todo", 0, null, "urgent", 1],
    [launch, "Send the photographer the brief", ada, "todo", 1, "10:00", "medium", 2], [site, "Agree the wording of the home page", ada, "todo", 2, null, "medium", 3], [shop, "Order the new sign", ada, "done", -1, null, "medium", 1],
    [launch, "Draft the poster", nia, "progress", 1, null, "high", 6], [launch, "Cut the short film", nia, "todo", 3, null, "medium", 8], [launch, "Pick the launch photos", nia, "review", 0, null, "medium", 3], [launch, "Print the window stickers", nia, "todo", 5, null, "low", 2],
    [launch, "Book the venue", sam, "done", -2, null, "high", 2], [launch, "Invite the press", sam, "todo", 2, null, "high", 4], [launch, "Find a caterer", sam, "progress", 4, null, "medium", 3], [launch, "Agree the guest list", leo, "done", -1, null, "medium", 2],
    [site, "Build the booking page", leo, "progress", 1, null, "high", 10], [site, "Move the old articles across", leo, "todo", 3, null, "low", 6], [site, "Test it on a tablet", leo, "todo", 4, null, "medium", 4], [site, "Write the questions and answers", sam, "todo", 6, null, "low", 3],
    [shop, "Measure the back room", sam, "todo", 1, null, "medium", 2], [shop, "Hang the shelves", leo, "blocked", 2, null, "medium", 4],
    [launch, "Agree the prices for the day", ada, "todo", 4, null, "medium", 6], [site, "Pick photos for the home page", ada, "todo", 6, null, "low", 8], [shop, "Meet the sign maker", ada, "todo", 7, null, "medium", 5], [launch, "Plan the first week after it", nia, "todo", 8, null, "medium", 9],
    [site, "Put the new website live", leo, "todo", 10, "10:00", "urgent", 12], [shop, "Move the stock back in", sam, "todo", 9, null, "medium", 14], [launch, "Run through the day", sam, "todo", 11, null, "high", 5], [launch, "Open the doors", ada, "todo", 13, "09:00", "urgent", 8],
  ];
  tables.tasks = tasks.map(([project_id, title, who, status, due, due_time, priority, effort_hours], i) => ({
    id: id("c", i + 1), user_id: ada.id, workspace_id: WS, project_id, title, description: null, status, priority, assignee_id: who.id, due_date: day(due), due_time, original_due_date: day(due), start_date: null, created_at: at(-9, 9), completed_at: status === "done" ? at(due, 16) : null,
    tags: [], focus_min: 30, comments: 0, ai_score: 50, ai_reason: null, energy: null, dur: 30, scheduled: null, plan_today: false, recurrence: "none", position: i, effort_hours, subtasks: [], task_dependencies: [],
  }));
  tables.comments = [{ id: randomUUID(), task_id: id("c", 1), user_id: leo.id, author_name: leo.name, body: "The booking page is ready to link to.", mentions: [], created_at: at(0, 8, 50) }];

  const people = (...who) => who.map((p, i) => ({ email: p.email, name: p.name ?? "Ada Park", ...(i ? {} : { organizer: true }) }));
  const meetings = [[0, 10, 0, 30, "Team catch-up", [ada, leo, nia, sam]], [0, 14, 0, 45, "Launch plan", [nia, ada]], [1, 9, 30, 30, "Harbour & Vale, first ideas", [ada, leo]], [1, 15, 0, 60, "Photo shoot, plan", [ada, nia]], [2, 11, 0, 45, "New website, how it looks", [leo, ada]], [3, 10, 0, 30, "Team catch-up", [ada, leo, nia, sam]], [4, 13, 0, 60, "Visit the shop", [sam, ada]], [-1, 16, 0, 30, "Fernside Kitchens", [ada, sam]]];
  // (the same again each week, from last week to three weeks on)
  return [-1, 0, 1, 2, 3].flatMap((w) => meetings.map(([n, ...rest]) => [n + 5 * w, ...rest])).map(([n, hour, minute, long, title, who], i) => ({ id: `m${i}`, title, start: at(n, hour, minute), end: at(n, hour, minute + long), allDay: false, provider: "google", connectionId: "c1", calendarId: "ada", calendarName: "Ada's calendar", color: "#3f7de0", canEdit: true, mine: "yes", attendees: people(...who) }));
}
