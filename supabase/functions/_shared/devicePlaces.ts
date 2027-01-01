// ============================================================
// KANBO — "Where", in the phone's own window for a new task (Share.swift,
// Capture.java): the projects its person may add tasks to, and whether the one
// they chose still takes them.
//
//   GET /places?first=       { projects: [{ id, name, team? }] }, at most 200. `first`: the
//                            workspace they were last in, or "personal"; its projects come first.
//                            `team` is there when they're in more than one
//   GET /places/:id          { state, name, owner, workspace }: one project, before a task goes there
//
// The app decides who adds tasks where: a guest (the clients somebody invites are
// guests) nowhere in that workspace; everybody else in it everywhere, and once 0058's
// switch is on, where they may edit (pa_rank 3: lib/projectAccess.ts editableProjects);
// never in an archived one; and in the projects of their own Personal list. This is the
// same, asked as the person, so what they can't see isn't there to be named.
//
// Mounted only behind the phone's key (device.ts), on no other table of routes.
// Exercised on the real migrations by device.db.test.ts.
// ============================================================
import { asUser, ok } from "./api/core.ts";
import type { Route, RouteContext } from "./api/router.ts";
import type { Tx } from "./api/types.ts";
import { isUuid } from "./api/validate.ts";
import { label } from "./mcp/tools.ts";
import { accessInstalled, personRankSql } from "./projectAccess.ts";

export const MOST_PLACES = 200;

/** SQL: may the person who asks add a task to the project `p`? ($1 is their id) */
const MAY = (access: boolean) => `(case when p.workspace_id is null then p.user_id = $1::uuid
  else public.ws_role(p.workspace_id) in ('owner', 'admin', 'member')${access ? " and public.pa_rank(p.workspace_id, p.id::text) >= 3" : ""} end)`;

async function listPlaces(ctx: RouteContext): Promise<Response> {
  const first = ctx.url.searchParams.get("first") ?? "";
  const rows = await asUser(ctx, async (tx: Tx) => tx.query<{ id: string; name: string; ws: string | null; team: string | null }>(
    `select p.id::text as id, p.name, p.workspace_id::text as ws, w.name as team
       from public.projects p left join public.workspaces w on w.id = p.workspace_id
      where p.archived_at is null and ${MAY(await accessInstalled(tx))}
      order by (coalesce(p.workspace_id::text, 'personal') = $2) desc, p.workspace_id is null, lower(w.name), p.workspace_id, p.created_at, p.id
      limit ${MOST_PLACES}`, [ctx.principal.userId, first.toLowerCase()]));
  const several = new Set(rows.map((r) => r.ws)).size > 1;
  return ok(ctx, { projects: rows.map((r) => ({ id: r.id, name: label(r.name), ...(several ? { team: r.ws ? label(r.team) : "Personal" } : {}) })) });
}

/** `open`: a task can go there. `archived` and `closed` (they see it, and can't add to it) have a name to say; one they can't see is `gone`, like one that never was. */
export interface Place { state: "open" | "archived" | "closed" | "gone"; name: string | null; owner: string | null; workspace: string | null }

async function onePlace(ctx: RouteContext): Promise<Response> {
  const id = ctx.params.id;
  const gone: Place = { state: "gone", name: null, owner: null, workspace: null };
  if (!isUuid(id)) return ok(ctx, gone);
  const place = await asUser(ctx, async (tx): Promise<Place> => {
    const access = await accessInstalled(tx);
    // whose a new task there is: its owner's, while they're still in that workspace and see the project
    const here = `exists (select 1 from public.workspace_members m where m.workspace_id = p.workspace_id and m.user_id = p.owner_id and m.status = 'active')
      or exists (select 1 from public.workspaces w where w.id = p.workspace_id and w.owner_id = p.owner_id)`;
    const [r] = await tx.query<{ name: string; ws: string | null; archived: boolean; may: boolean; owner: string | null }>(
      `select p.name, p.workspace_id::text as ws, p.archived_at is not null as archived, ${MAY(access)} as may,
              case when p.workspace_id is not null and (${here})${access ? ` and ${personRankSql("p.owner_id::text", "p.workspace_id", "p.id::text")} >= 1` : ""} then p.owner_id::text end as owner
         from public.projects p where p.id = $2::uuid`, [ctx.principal.userId, id]);
    if (!r) return gone;
    return { state: !r.may ? "closed" : r.archived ? "archived" : "open", name: label(r.name), owner: r.owner, workspace: r.ws };
  });
  return ok(ctx, place);
}

export const PLACES_ROUTE: Route = { method: "GET", path: "/places", handler: listPlaces, summary: "Where a new task can go, for a phone" };
export const PLACE_ROUTE: Route = { method: "GET", path: "/places/:id", handler: onePlace, summary: "One of them, before a task goes there" };
