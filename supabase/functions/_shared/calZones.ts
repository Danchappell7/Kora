// ============================================================
// KANBO — time zones between people, Google and Outlook. Google says them the
// way the web does ("Europe/London"); Outlook mostly has Windows' names, and
// takes only some of the web's. Pure.
// ============================================================
import { validZone, zoneOffset } from "./crm/time.ts";

/** The web's names that Microsoft's reference lists as understood (learn.microsoft.com/graph/api/resources/datetimetimezone), Windows' aside. */
const UNDERSTOOD = `Pacific/Honolulu America/Anchorage America/Los_Angeles America/Phoenix America/Chihuahua America/Denver America/Guatemala America/Chicago
America/Mexico_City America/Regina America/Bogota America/New_York America/Indiana/Indianapolis America/Caracas America/Asuncion America/Halifax America/Cuiaba
America/La_Paz America/Santiago America/St_Johns America/Sao_Paulo America/Argentina/Buenos_Aires America/Cayenne America/Godthab America/Montevideo America/Bahia
Atlantic/Azores Atlantic/Cape_Verde Africa/Casablanca Etc/GMT Europe/London Atlantic/Reykjavik Europe/Berlin Europe/Budapest Europe/Paris Europe/Warsaw Africa/Lagos
Africa/Windhoek Europe/Bucharest Asia/Beirut Africa/Cairo Asia/Damascus Africa/Johannesburg Europe/Kyiv Europe/Istanbul Asia/Jerusalem Asia/Amman Asia/Baghdad
Europe/Kaliningrad Asia/Riyadh Africa/Nairobi Asia/Tehran Asia/Dubai Asia/Baku Europe/Moscow Indian/Mauritius Asia/Tbilisi Asia/Yerevan Asia/Kabul Asia/Karachi
Asia/Kolkata Asia/Colombo Asia/Kathmandu Asia/Dhaka Asia/Yekaterinburg Asia/Bangkok Asia/Novosibirsk Asia/Shanghai Asia/Krasnoyarsk Asia/Singapore Australia/Perth
Asia/Taipei Asia/Ulaanbaatar Asia/Irkutsk Asia/Tokyo Asia/Seoul Australia/Adelaide Australia/Darwin Australia/Brisbane Australia/Sydney Pacific/Port_Moresby
Australia/Hobart Asia/Yakutsk Pacific/Guadalcanal Asia/Vladivostok Pacific/Auckland Pacific/Fiji Asia/Magadan Pacific/Tongatapu Pacific/Apia Pacific/Kiritimati`.split(/\s+/);
const understood = new Set(UNDERSTOOD), WEEK = 7 * 86_400_000;

/** The name to give Outlook for a zone: its own, or one whose clocks go the same way for the two years after `from` (Madrid's are Paris's).
 *  null: there's none. */
export function graphZone(tz: string, from: number): string | null {
  if (understood.has(tz)) return tz;
  if (tz === "UTC" || tz === "Etc/UTC") return "UTC";
  if (!validZone(tz)) return null;
  const at = Array.from({ length: 105 }, (_, i) => from + i * WEEK), want = at.map((t) => zoneOffset(t, tz));
  return UNDERSTOOD.find((z) => validZone(z) && at.every((t, i) => zoneOffset(t, z) === want[i])) ?? null;
}

/** Windows' names, as they come back from Outlook, and the place each stands for (Unicode CLDR, windowsZones). */
const WINDOWS: Record<string, string> = Object.fromEntries(`GMT Standard Time=Europe/London|Greenwich Standard Time=Atlantic/Reykjavik|W. Europe Standard Time=Europe/Berlin|Romance Standard Time=Europe/Paris
Central Europe Standard Time=Europe/Budapest|Central European Standard Time=Europe/Warsaw|E. Europe Standard Time=Europe/Chisinau|FLE Standard Time=Europe/Kiev|GTB Standard Time=Europe/Bucharest
Turkey Standard Time=Europe/Istanbul|Russian Standard Time=Europe/Moscow|Belarus Standard Time=Europe/Minsk|Kaliningrad Standard Time=Europe/Kaliningrad|Morocco Standard Time=Africa/Casablanca
W. Central Africa Standard Time=Africa/Lagos|South Africa Standard Time=Africa/Johannesburg|E. Africa Standard Time=Africa/Nairobi|Egypt Standard Time=Africa/Cairo|Namibia Standard Time=Africa/Windhoek
Israel Standard Time=Asia/Jerusalem|Jordan Standard Time=Asia/Amman|Middle East Standard Time=Asia/Beirut|Arabic Standard Time=Asia/Baghdad|Arab Standard Time=Asia/Riyadh|Arabian Standard Time=Asia/Dubai
Iran Standard Time=Asia/Tehran|Azerbaijan Standard Time=Asia/Baku|Georgian Standard Time=Asia/Tbilisi|Caucasus Standard Time=Asia/Yerevan|Mauritius Standard Time=Indian/Mauritius
Afghanistan Standard Time=Asia/Kabul|Pakistan Standard Time=Asia/Karachi|West Asia Standard Time=Asia/Tashkent|Ekaterinburg Standard Time=Asia/Yekaterinburg|India Standard Time=Asia/Calcutta
Sri Lanka Standard Time=Asia/Colombo|Nepal Standard Time=Asia/Katmandu|Bangladesh Standard Time=Asia/Dhaka|Central Asia Standard Time=Asia/Bishkek|Myanmar Standard Time=Asia/Rangoon
SE Asia Standard Time=Asia/Bangkok|N. Central Asia Standard Time=Asia/Novosibirsk|North Asia Standard Time=Asia/Krasnoyarsk|China Standard Time=Asia/Shanghai|Singapore Standard Time=Asia/Singapore
Taipei Standard Time=Asia/Taipei|W. Australia Standard Time=Australia/Perth|North Asia East Standard Time=Asia/Irkutsk|Ulaanbaatar Standard Time=Asia/Ulaanbaatar|Tokyo Standard Time=Asia/Tokyo
Korea Standard Time=Asia/Seoul|Yakutsk Standard Time=Asia/Yakutsk|Cen. Australia Standard Time=Australia/Adelaide|AUS Central Standard Time=Australia/Darwin|E. Australia Standard Time=Australia/Brisbane
AUS Eastern Standard Time=Australia/Sydney|Tasmania Standard Time=Australia/Hobart|West Pacific Standard Time=Pacific/Port_Moresby|Vladivostok Standard Time=Asia/Vladivostok
Central Pacific Standard Time=Pacific/Guadalcanal|New Zealand Standard Time=Pacific/Auckland|Fiji Standard Time=Pacific/Fiji|Tonga Standard Time=Pacific/Tongatapu|Samoa Standard Time=Pacific/Apia
Hawaiian Standard Time=Pacific/Honolulu|Alaskan Standard Time=America/Anchorage|Pacific Standard Time=America/Los_Angeles|US Mountain Standard Time=America/Phoenix|Mountain Standard Time=America/Denver
Central America Standard Time=America/Guatemala|Central Standard Time=America/Chicago|Central Standard Time (Mexico)=America/Mexico_City|Canada Central Standard Time=America/Regina
SA Pacific Standard Time=America/Bogota|Eastern Standard Time=America/New_York|US Eastern Standard Time=America/Indianapolis|Eastern Standard Time (Mexico)=America/Cancun|Venezuela Standard Time=America/Caracas
Paraguay Standard Time=America/Asuncion|Atlantic Standard Time=America/Halifax|Central Brazilian Standard Time=America/Cuiaba|SA Western Standard Time=America/La_Paz|Pacific SA Standard Time=America/Santiago
Newfoundland Standard Time=America/St_Johns|E. South America Standard Time=America/Sao_Paulo|SA Eastern Standard Time=America/Cayenne|Argentina Standard Time=America/Buenos_Aires
Greenland Standard Time=America/Godthab|Montevideo Standard Time=America/Montevideo|Bahia Standard Time=America/Bahia|Azores Standard Time=Atlantic/Azores|Cape Verde Standard Time=Atlantic/Cape_Verde`
  .split(/[|\n]/).map((x) => x.split("=") as [string, string]));

/** Outlook's name for a zone → one the web knows; undefined when it doesn't say, or says one of its own ("Customized Time Zone"). */
export function webZone(name: unknown): string | undefined {
  if (typeof name !== "string" || !name) return undefined;
  const z = WINDOWS[name] ?? (name === "tzone://Microsoft/Utc" ? "UTC" : name);
  return (z === "UTC" || z.includes("/")) && !z.startsWith("tzone:") && validZone(z) ? z : undefined;
}
