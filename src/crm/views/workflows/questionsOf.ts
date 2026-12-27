/* KANBO CRM — what a "Run by hand" workflow asks first. */
import type { RunField } from "../../../../supabase/functions/_shared/crm/types";
export const questionsOf = (config: Record<string, unknown> | undefined): RunField[] => (Array.isArray(config?.questions) ? config.questions as RunField[] : []).filter((q) => !!q && typeof q.id === "string");
