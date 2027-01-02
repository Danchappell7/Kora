/* KANBO — Calendar: calendars in the colours somebody has given them here (prefs.colors). */
import { useMemo } from "react";
import type { CalendarData } from "../../../lib/cal/types";
export function useColours(data: CalendarData, colors: Record<string, string>): CalendarData {
  const accounts = useMemo(() => (Object.keys(colors).length ? data.accounts.map((a) => ({ ...a, calendars: a.calendars.map((c) => (colors[c.key] ? { ...c, color: colors[c.key] } : c)) })) : data.accounts), [data.accounts, colors]);
  return accounts === data.accounts ? data : { ...data, accounts };
}
