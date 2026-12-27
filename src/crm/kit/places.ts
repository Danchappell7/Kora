/* KANBO CRM KIT: the towns and cities a place field offers while someone types. Kept here, so nothing typed leaves the page.
   Home first; one line per country, a state after a slash where the name alone wouldn't say which. */
import type { LocationValue } from "../../../supabase/functions/_shared/crm/types";

const TOWNS: Record<string, string> = {
  GB: "London,Birmingham,Manchester,Leeds,Glasgow,Liverpool,Bristol,Sheffield,Edinburgh,Cardiff,Belfast,Leicester,Coventry,Nottingham,Newcastle upon Tyne,Bradford,Hull,Stoke-on-Trent,Wolverhampton,Plymouth,Derby,Southampton,Portsmouth,Brighton,Bournemouth,Reading,Oxford,Cambridge,York,Bath,Exeter,Norwich,Ipswich,Colchester,Chelmsford,Southend-on-Sea,Milton Keynes,Northampton,Luton,Peterborough,Swindon,Gloucester,Cheltenham,Worcester,Hereford,Shrewsbury,Telford,Chester,Warrington,Preston,Blackpool,Blackburn,Bolton,Stockport,Salford,Huddersfield,Wakefield,Harrogate,Middlesbrough,Sunderland,Durham,Carlisle,Lancaster,Lincoln,Doncaster,Crawley,Guildford,Woking,Slough,Windsor,Watford,St Albans,Stevenage,Canterbury,Maidstone,Ashford,Tunbridge Wells,Hastings,Eastbourne,Worthing,Chichester,Winchester,Basingstoke,Salisbury,Taunton,Truro,Swansea,Newport,Wrexham,Aberdeen,Dundee,Inverness,Perth,Stirling,Derry,Lisburn,Croydon,Richmond,Kingston upon Thames,Solihull,Warwick,Leamington Spa,Stratford-upon-Avon,Bedford,Kendal,Penzance",
  IE: "Dublin,Cork,Galway,Limerick,Waterford,Kilkenny",
  US: "New York/NY,Los Angeles/CA,San Francisco/CA,San Diego/CA,San Jose/CA,Chicago/IL,Boston/MA,Cambridge/MA,Seattle/WA,Austin/TX,Dallas/TX,Houston/TX,Miami/FL,Atlanta/GA,Denver/CO,Portland/OR,Philadelphia/PA,Washington/DC,Phoenix/AZ,Las Vegas/NV,Nashville/TN,Detroit/MI,Minneapolis/MN",
  FR: "Paris,Lyon,Marseille,Bordeaux,Toulouse,Lille,Nice,Nantes,Strasbourg", DE: "Berlin,Munich,Hamburg,Frankfurt,Cologne,Düsseldorf,Stuttgart,Leipzig", ES: "Madrid,Barcelona,Valencia,Seville,Málaga,Bilbao,Palma",
  IT: "Milan,Rome,Turin,Florence,Naples,Bologna,Venice", NL: "Amsterdam,Rotterdam,The Hague,Utrecht,Eindhoven", BE: "Brussels,Antwerp,Ghent", PT: "Lisbon,Porto,Faro", CH: "Zurich,Geneva,Basel,Bern,Lausanne", AT: "Vienna,Salzburg",
  SE: "Stockholm,Gothenburg,Malmö", DK: "Copenhagen,Aarhus", NO: "Oslo,Bergen", FI: "Helsinki,Tampere", PL: "Warsaw,Kraków,Wrocław,Gdańsk", CZ: "Prague,Brno", HU: "Budapest", GR: "Athens,Thessaloniki", RO: "Bucharest,Cluj-Napoca", EE: "Tallinn", LV: "Riga", LT: "Vilnius", LU: "Luxembourg", IS: "Reykjavik", MT: "Valletta", TR: "Istanbul,Ankara",
  AE: "Dubai,Abu Dhabi", SA: "Riyadh,Jeddah", QA: "Doha", IL: "Tel Aviv,Jerusalem", IN: "Mumbai,Delhi,Bengaluru,Hyderabad,Chennai,Pune", SG: "Singapore", HK: "Hong Kong", JP: "Tokyo,Osaka,Kyoto", KR: "Seoul", CN: "Shanghai,Beijing,Shenzhen", TH: "Bangkok", MY: "Kuala Lumpur", ID: "Jakarta", PH: "Manila", VN: "Ho Chi Minh City,Hanoi",
  AU: "Sydney,Melbourne,Brisbane,Perth,Adelaide,Canberra", NZ: "Auckland,Wellington,Christchurch", CA: "Toronto,Vancouver,Montreal,Calgary,Ottawa", ZA: "Cape Town,Johannesburg,Durban", NG: "Lagos,Abuja", KE: "Nairobi", EG: "Cairo", GH: "Accra", MX: "Mexico City,Guadalajara", BR: "São Paulo,Rio de Janeiro", AR: "Buenos Aires", CL: "Santiago", CO: "Bogotá,Medellín",
};
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ł/g, "l").replace(/[.'’]/g, "").replace(/[\s-]+/g, " ").trim();
const ALSO: Record<string, string> = { nyc: "new york", "new york city": "new york", la: "los angeles", sf: "san francisco", bangalore: "bengaluru", newcastle: "newcastle upon tyne", saint: "st", londonderry: "derry" };
let all: { key: string; at: LocationValue }[] | null = null;
/** Up to four places that start with what's typed, an exact name first. Nothing once there's a comma or a number: that's an address. */
export function suggestPlaces(text: string, max = 4): LocationValue[] {
  const raw = fold(text);
  if (/[,\d]/.test(text) || raw.length < 2) return [];
  const q = ALSO[raw] ?? raw;
  all ??= Object.entries(TOWNS).flatMap(([country, list]) => list.split(",").map((t) => { const [city, region] = t.split("/"); return { key: fold(city), at: { city, ...(region ? { region } : {}), country } }; }));
  const hits = all.filter((p) => p.key.startsWith(q));
  return [...hits.filter((p) => p.key === q), ...hits.filter((p) => p.key !== q)].slice(0, max).map((p) => p.at);
}
