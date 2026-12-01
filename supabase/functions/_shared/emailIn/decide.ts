// ============================================================
// KANBO — what to do with one email to one of our addresses (EMAIL-PLAN §3.3).
// Rows are checked top to bottom; the first match wins. Pure.
// ============================================================
import type { Trust } from "./trust.ts";
import type { Automated } from "./loops.ts";

export type Action = "task" | "task_personal" | "comment" | "comment_thread" | "hold_reply" | "show" | "show_unconfirmed" | "hold" | "drop";
export interface Decision { action: Action; reason: string; note: boolean }
export interface DecideInput {
  kind: "task" | "re" | "conv";
  fromOk: boolean;
  /** the From is the token owner's account email or one of their verified addresses */
  isYours: boolean;
  ownerCanAct: boolean;
  revoked: boolean;
  trust: Trust;
  automated: Automated;
  /** re-: the owner can see / comment on the task */
  canSee: boolean;
  canComment: boolean;
  /** task-: the task of the owner's forwarded mail this one answers (threading), and whether they can comment on it */
  threadTaskId: string | null;
  threadCanComment: boolean;
  /** conv-: the From is one of the conversation's outside people */
  isParticipant: boolean;
  /** conv-: the From is a Kanbo account, and whether it can see the task */
  kanboUser: { id: string; canSee: boolean } | null;
}

const drop = (reason: string, note = false): Decision => ({ action: "drop", reason, note });
const hold = (reason: string): Decision => ({ action: "hold", reason, note: false });

export function decide(i: DecideInput): Decision {
  if (!i.fromOk) return drop("bad_from");                                                    // 1
  if (i.automated === "dsn" || i.automated === "auto_reply") return drop(i.automated);       // 2
  if ((i.kind === "task" || i.kind === "re") && !i.ownerCanAct) return drop("owner_cant_act"); // 3
  if (i.kind === "task" && i.revoked) return drop("old_address", true);                      // 4
  if ((i.kind === "task" || i.kind === "re") && i.automated === "bulk") return drop("bulk"); // 5
  if (i.kind === "task") {
    if (i.threadTaskId) {                                                                    // 6
      return i.isYours && i.trust === "confirmed" && i.threadCanComment
        ? { action: "comment_thread", reason: "thread", note: false } : drop("known_thread");
    }
    if (!i.isYours) return drop("not_your_address", true);                                  // 10
    if (i.trust === "confirmed") return { action: "task", reason: "yours", note: false };   // 7
    if (i.trust === "unconfirmed") return { action: "task_personal", reason: "unconfirmed", note: false }; // 8
    return drop("unconfirmed", true);                                                        // 9
  }
  if (i.kind === "re") {
    if (!i.isYours) return drop("not_yours");                                                // 15
    if (!i.canSee) return drop("cant_see_task", true);                                       // 11
    if (!i.canComment) return drop("cant_comment", true);
    if (i.trust === "confirmed") return { action: "comment", reason: "yours", note: false }; // 12
    if (i.trust === "unconfirmed") return { action: "hold_reply", reason: "unconfirmed", note: false }; // 13
    return drop("unconfirmed", true);                                                        // 14
  }
  // conv-
  if (i.automated === "bulk") return hold("looks_automated");                                // 16
  if (i.kanboUser) {
    if (!i.kanboUser.canSee) return hold("no_access");                                       // 17
    if (i.trust === "confirmed") return { action: "show", reason: "kanbo_user", note: false }; // 18
    return hold(i.trust === "failed" ? "failed_checks" : "unconfirmed");                      // 19
  }
  if (i.isParticipant) {
    if (i.trust === "confirmed") return { action: "show", reason: "participant", note: false }; // 20
    if (i.trust === "unconfirmed") return { action: "show_unconfirmed", reason: "participant", note: false }; // 21
    return hold("failed_checks");                                                            // 22
  }
  return hold("stranger");                                                                   // 23
}
