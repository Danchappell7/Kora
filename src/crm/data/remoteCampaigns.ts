/* ============================================================
   KANBO CRM — Campaigns on the real thing: the mkt_* functions of 0063,
   which answer in the app's own shapes, so nothing is turned round here;
   the `campaigns` edge function for what has to reach Amazon; and a
   bucket for pictures. The rules are the database's. This only asks.
   ============================================================ */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Id } from "../../../supabase/functions/_shared/crm/types";
import { CrmError, newUuid } from "./backend";
import { pictureKind } from "./campaignPicture";
import type { Campaigns } from "./campaigns";
import type { RemoteParts } from "./remoteWave3";
import { toError } from "./remoteRows";

/** the database is from before Campaigns (0063) */
export const CAMPAIGNS_NOT_READY = "Campaigns isn’t switched on yet. Kanbo is still finishing its setup.";
/** the database is there and the function that sends isn't, so everything but sending works */
export const SENDING_NOT_READY = "Sending isn’t switched on yet. Kanbo is still finishing its setup. You can write and save meanwhile.";
export const PICTURES = "campaign-images";

export interface CampaignParts extends Pick<RemoteParts, "here" | "read" | "rpc"> {
  db: SupabaseClient;
  /** the `campaigns` function */
  call<T>(action: string, args?: object): Promise<T>;
}

export function remoteCampaigns({ db, here, read, rpc, call }: CampaignParts): Campaigns {
  /** A database without 0063 isn't a CRM that's switched off, which is what the ordinary words say. */
  const fits = (e: unknown): unknown => (e instanceof CrmError && e.code === "NOT_READY" ? new CrmError("NOT_READY", CAMPAIGNS_NOT_READY) : e);
  /** a look: asked once more if the answer got lost on the way */
  const look = async <T,>(name: string, args: object = {}): Promise<T> => { const p = { p_ws: here(), ...args }; try { return await read<T>(() => db.rpc(name, p)); } catch (e) { throw fits(e); } };
  /** a change: asked once, whatever becomes of the answer */
  const change = async <T,>(name: string, args: object = {}): Promise<T> => { const p = { p_ws: here(), ...args }; try { return await rpc<T>(name, p); } catch (e) { throw fits(e); } };
  /** campaign → its workspace: words still being saved as somebody moves to another workspace go where they belong */
  const homes = new Map<number, Id>();
  const known = <T extends { id: number }>(x: T, ws: Id): T => { homes.set(x.id, ws); return x; };

  return {
    mktSetup: () => look("mkt_setup"),

    /* ---------- setting it up ---------- */
    async mktSavePeople(p) { await change("mkt_save_people", { p_writers: p.writers, p_senders: p.senders, p_one_company: p.oneCompany }); },
    mktSaveBrand: (id, patch) => change("mkt_save_brand", { p_id: id, p: patch }),
    mktSaveField: (f) => change("mkt_save_field", { p_key: f.key, p_label: f.label, p_type: f.type }),
    async mktDeleteField(key) { await change("mkt_delete_field", { p_key: key }); },
    mktAddDomain: (domain) => call("domain_add", { domain }),
    mktCheckDomain: (id) => call("domain_check", { id }),
    async mktRemoveDomain(id) { await call("domain_remove", { id }); },

    /* ---------- people ---------- */
    mktContacts: (ask) => look("mkt_contacts_page", { p_ask: ask }),
    mktContact: (id) => look("mkt_contact", { p_id: id }),
    async mktSaveContact(id, patch) { await change("mkt_save_contact", { p_id: id, p: patch }); },
    mktSayNo: (emails, brandId) => change("mkt_say_no", { p_emails: emails, p_brand: brandId }),
    mktPreferencesLink: async (contactId) => (await call<{ url: string }>("preferences_link", { contactId })).url,
    async mktForget(contactId) { await change("mkt_forget", { p_contact: contactId }); },
    mktExportContacts: (what, after) => look("mkt_export_contacts", { p_what: what, p_after: after }),

    /* ---------- bringing people in ---------- */
    mktNewSource: (s) => change("mkt_new_source", { p: s }),
    // (not asked twice by itself: whoever's reading the file goes on from where the answer says it is)
    mktImport: (sourceId, from, rows) => change("mkt_import", { p_source: sourceId, p_from: from, p_rows: rows }),
    mktUndoSource: (sourceId) => change("mkt_undo_source", { p_source: sourceId }),
    mktNewDoor: (d) => change("mkt_new_door", { p_brand: d.brandId, p_name: d.name, p_basis: d.basis, p_told: d.told }),
    async mktCloseDoor(sourceId) { await change("mkt_door_off", { p_source: sourceId }); },

    /* ---------- audiences ---------- */
    mktSaveAudience: (a) => change("mkt_save_audience", { p_id: a.id ?? null, p_name: a.name, p_kind: a.kind, p_rules: a.rules }),
    async mktDeleteAudience(id) { await change("mkt_delete_audience", { p_id: id }); },
    mktChangeList: (id, { add = [], addEmails = [], remove = [] }) => change("mkt_audience_change", { p_id: id, p_add: add, p_add_emails: addEmails, p_remove: remove }),
    mktCount: (brandId, audience) => look("mkt_count", { p_brand: brandId, p_audience: audience }),

    /* ---------- campaigns ---------- */
    async mktCampaigns({ before = null, kind = "once" } = {}) { const ws = here(); return (await look<Awaited<ReturnType<Campaigns["mktCampaigns"]>>>("mkt_campaigns_page", { p_before: before, p_kind: kind })).map((c) => known(c, ws)); },
    async mktCampaign(id) { const ws = here(); return known(await look<Awaited<ReturnType<Campaigns["mktCampaign"]>>>("mkt_campaign", { p_id: id }), ws); },
    async mktSaveCampaign(id, patch, basedOn) { const ws = (id !== null && homes.get(id)) || here(); return known(await change<{ id: number; updatedAt: string }>("mkt_save_campaign", { p_ws: ws, p_id: id, p: patch, p_based_on: basedOn }), ws); },
    mktCopyCampaign: (id, kind) => change("mkt_copy_campaign", { p_id: id, p_kind: kind }),
    async mktDeleteCampaign(id) { await change("mkt_delete_campaign", { p_id: id }); },
    mktStop: (id, act) => change("mkt_stop", { p_id: id, p_do: act }),
    mktCheck: (id) => call("check", { id }),
    mktSchedule: (ask) => call("schedule", ask),
    mktTest: (id, to, as = null) => call("test", { id, to, as }),
    async mktPump() { try { await call("pump"); } catch { /* the every-minute job does it */ } },
    mktReport: (id) => look("mkt_report", { p_id: id }),
    mktReportPeople: (id, what, after, limit = 100) => look("mkt_report_people", { p_id: id, p_what: what, p_after: after, p_limit: limit }),

    async mktUploadPicture(file, _name) {
      const { ext, mime } = await pictureKind(file), path = `${here()}/${newUuid()}.${ext}`;       // (its own name may say something, and anybody who gets the email can read the address)
      // a picture that's been sent never changes, so a mail app may keep it for as long as it likes. (Storage goes by what the file calls itself, whatever it's told beside it)
      const { error } = await db.storage.from(PICTURES).upload(path, file.type === mime ? file : file.slice(0, file.size, mime), { contentType: mime, cacheControl: "31536000" }).catch((e: unknown) => ({ error: e }));
      if (error) {
        const said = String((error as { message?: string }).message ?? "");
        if (/bucket not found/i.test(said)) throw new CrmError("NOT_READY", CAMPAIGNS_NOT_READY);
        if (/security|unauthorized/i.test(said)) throw new CrmError("CRM_FORBIDDEN", "Campaigns isn’t open to you in this workspace. Ask an owner or admin.");
        if (/exceeded|too large/i.test(said)) throw new CrmError("CRM_LIMIT", "That picture is over 5 MB. Make it smaller, or save it as a JPEG, and try again.");
        throw /fetch|network|load failed/i.test(said) ? toError({ message: said }) : new CrmError("UNKNOWN", "The picture didn’t upload. Try again.");
      }
      return db.storage.from(PICTURES).getPublicUrl(path).data.publicUrl;
    },
  };
}
