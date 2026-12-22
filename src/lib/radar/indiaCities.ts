// Job Radar, Phase 1 (2026-12-15): a static list of Indian hiring cities and a resolver from a job's
// free-text location to a map point. No API calls, no database: the coordinates are public map facts
// and this module is the only source of them.
//
// - Each city has a canonical `id`, a display `name`, its `state`, a centre point and a `radiusKm`.
//   Jobs in a city are spread inside that radius (see jitter below). Coastal centres sit slightly
//   inland, with small radii, so spread pins stay on land.
// - Delhi NCR and the Mumbai region are separate cities (Noida, Gurugram, Ghaziabad and Faridabad;
//   Navi Mumbai and Thane). The `metro` field groups them for anything that wants the region.
// - `aliases` are already normalised (see normaliseLocation): lowercase, space separated, with old
//   and new spellings, common misspellings and the main IT parks and tech suburbs. A city's own id
//   and name are added automatically. One alias maps to exactly one city (the test checks this).
//   Generic phrases ("sector 62", "salt lake", "cyber city", "dlf") are left out on purpose: they
//   occur in more than one city, or abroad.
//
// resolveJobLocation(raw, jobId) returns either a city pin or the single "Remote / Off-Map" bucket.
// Pure remote, foreign and unrecognised locations all go to that bucket, so they never put a pin on
// the India map. The pin is the city centre moved by a jitter derived from (jobId, cityId) alone: the
// same job lands on the same spot on every refresh, and jobs in one city do not stack on one pixel.

export type IndiaCity = {
  id: string;
  name: string;
  state: string;
  lat: number;
  lng: number;
  radiusKm: number;
  aliases: readonly string[];
  metro?: "delhi-ncr" | "mumbai-region" | "chandigarh-tricity";
};

const c = (
  id: string, name: string, state: string, lat: number, lng: number, radiusKm: number,
  aliases: string[], metro?: IndiaCity["metro"],
): IndiaCity => ({ id, name, state, lat, lng, radiusKm, aliases, ...(metro ? { metro } : {}) });

export const INDIA_CITIES: readonly IndiaCity[] = [
  // Delhi NCR
  c("delhi", "Delhi", "Delhi", 28.6139, 77.209, 12, [
    "new delhi", "delhi ncr", "ncr", "national capital region", "dwarka", "saket", "okhla", "nehru place",
    "connaught place", "aerocity", "jasola", "janakpuri", "rohini", "pitampura",
  ], "delhi-ncr"),
  c("noida", "Noida", "Uttar Pradesh", 28.5355, 77.391, 10, [
    "greater noida", "greater noida west", "noida extension", "noida expressway",
  ], "delhi-ncr"),
  c("gurugram", "Gurugram", "Haryana", 28.4595, 77.0266, 10, [
    "gurgaon", "gurugaon", "manesar", "udyog vihar", "cyber hub", "golf course road", "sohna road",
  ], "delhi-ncr"),
  c("ghaziabad", "Ghaziabad", "Uttar Pradesh", 28.6692, 77.4538, 7, ["indirapuram", "raj nagar extension", "kaushambi"], "delhi-ncr"),
  c("faridabad", "Faridabad", "Haryana", 28.4089, 77.3178, 7, ["ballabgarh"], "delhi-ncr"),

  // Mumbai region (centres inland of the coast and the creeks)
  c("mumbai", "Mumbai", "Maharashtra", 19.1, 72.89, 6, [
    "bombay", "mumbai suburban", "andheri", "andheri east", "bkc", "bandra kurla complex", "bandra", "powai",
    "lower parel", "goregaon", "malad", "worli", "vikhroli", "nariman point", "kurla", "chandivali", "marol",
  ], "mumbai-region"),
  c("navi-mumbai", "Navi Mumbai", "Maharashtra", 19.07, 73.04, 4, [
    "vashi", "airoli", "belapur", "cbd belapur", "ghansoli", "kharghar", "nerul", "panvel", "turbhe", "mahape", "rabale",
  ], "mumbai-region"),
  c("thane", "Thane", "Maharashtra", 19.22, 72.97, 4, ["thane west", "ghodbunder road", "wagle estate", "kalyan", "dombivli"], "mumbai-region"),

  // Large hubs
  c("bengaluru", "Bengaluru", "Karnataka", 12.9716, 77.5946, 14, [
    "bangalore", "banglore", "bangaluru", "bengaluru urban", "bangalore urban", "blr", "whitefield",
    "electronic city", "electronics city", "ecity", "koramangala", "indiranagar", "marathahalli", "bellandur",
    "hsr layout", "manyata tech park", "sarjapur", "sarjapur road", "jp nagar", "btm layout", "yelahanka",
    "hebbal",
  ]),
  c("hyderabad", "Hyderabad", "Telangana", 17.385, 78.4867, 13, [
    "secunderabad", "hitec city", "hitech city", "hi tech city", "gachibowli", "madhapur", "kondapur",
    "financial district", "nanakramguda", "cyberabad", "kukatpally", "manikonda", "kokapet",
  ]),
  c("pune", "Pune", "Maharashtra", 18.5204, 73.8567, 12, [
    "poona", "hinjewadi", "hinjawadi", "kharadi", "magarpatta", "baner", "wakad", "pimpri", "chinchwad",
    "pimpri chinchwad", "viman nagar", "hadapsar", "yerwada", "kalyani nagar", "aundh",
  ]),
  c("chennai", "Chennai", "Tamil Nadu", 13.02, 80.2, 7, [
    "madras", "omr", "old mahabalipuram road", "sholinganallur", "siruseri", "perungudi", "guindy",
    "tidel park", "velachery", "ambattur", "porur", "taramani", "thoraipakkam",
  ]),
  c("kolkata", "Kolkata", "West Bengal", 22.5726, 88.3639, 10, [
    "calcutta", "howrah", "new town", "newtown", "rajarhat", "sector v", "bidhannagar", "park street",
  ]),

  // Gujarat
  c("ahmedabad", "Ahmedabad", "Gujarat", 23.0225, 72.5714, 10, ["amdavad", "sg highway", "prahlad nagar", "bopal"]),
  c("gandhinagar", "Gandhinagar", "Gujarat", 23.2156, 72.6369, 6, ["gift city", "gujarat international finance tec city"]),
  c("vadodara", "Vadodara", "Gujarat", 22.3072, 73.1812, 7, ["baroda"]),
  c("surat", "Surat", "Gujarat", 21.1702, 72.8311, 7, []),
  c("rajkot", "Rajkot", "Gujarat", 22.3039, 70.8022, 6, []),

  // Rajasthan
  c("jaipur", "Jaipur", "Rajasthan", 26.9124, 75.7873, 9, ["sitapura"]),
  c("jodhpur", "Jodhpur", "Rajasthan", 26.2389, 73.0243, 6, []),
  c("udaipur", "Udaipur", "Rajasthan", 24.5854, 73.7125, 5, []),

  // Chandigarh tricity and Punjab
  c("chandigarh", "Chandigarh", "Chandigarh", 30.7333, 76.7794, 5, ["panchkula", "zirakpur", "tricity", "chandigarh tricity"], "chandigarh-tricity"),
  c("mohali", "Mohali", "Punjab", 30.7046, 76.7179, 5, ["sas nagar", "sahibzada ajit singh nagar", "kharar"], "chandigarh-tricity"),
  c("ludhiana", "Ludhiana", "Punjab", 30.901, 75.8573, 7, []),
  c("amritsar", "Amritsar", "Punjab", 31.634, 74.8723, 6, []),

  // Madhya Pradesh and Chhattisgarh
  c("indore", "Indore", "Madhya Pradesh", 22.7196, 75.8577, 8, ["super corridor"]),
  c("bhopal", "Bhopal", "Madhya Pradesh", 23.2599, 77.4126, 7, []),
  c("gwalior", "Gwalior", "Madhya Pradesh", 26.2183, 78.1828, 6, []),
  c("jabalpur", "Jabalpur", "Madhya Pradesh", 23.1815, 79.9864, 6, []),
  c("raipur", "Raipur", "Chhattisgarh", 21.2514, 81.6296, 7, ["naya raipur", "nava raipur"]),

  // Uttar Pradesh and Uttarakhand
  c("lucknow", "Lucknow", "Uttar Pradesh", 26.8467, 80.9462, 9, ["gomti nagar", "hazratganj"]),
  c("kanpur", "Kanpur", "Uttar Pradesh", 26.4499, 80.3319, 7, ["cawnpore"]),
  c("varanasi", "Varanasi", "Uttar Pradesh", 25.3176, 82.9739, 6, ["banaras", "benares", "benaras"]),
  c("prayagraj", "Prayagraj", "Uttar Pradesh", 25.4358, 81.8463, 6, ["allahabad"]),
  c("agra", "Agra", "Uttar Pradesh", 27.1767, 78.0081, 6, []),
  c("meerut", "Meerut", "Uttar Pradesh", 28.9845, 77.7064, 6, []),
  c("dehradun", "Dehradun", "Uttarakhand", 30.3165, 78.0322, 6, ["dehra dun"]),

  // Kerala (centres inland of the coast and the backwaters)
  c("kochi", "Kochi", "Kerala", 10.0, 76.31, 4, ["cochin", "ernakulam", "kakkanad", "infopark", "edappally"]),
  c("thiruvananthapuram", "Thiruvananthapuram", "Kerala", 8.53, 76.95, 4, [
    "trivandrum", "thiruvanthapuram", "tvm", "technopark", "kazhakoottam",
  ]),
  c("kozhikode", "Kozhikode", "Kerala", 11.26, 75.82, 4, ["calicut", "cyberpark"]),

  // Tamil Nadu and Puducherry
  c("coimbatore", "Coimbatore", "Tamil Nadu", 11.0168, 76.9558, 8, ["kovai", "saravanampatti", "peelamedu"]),
  c("madurai", "Madurai", "Tamil Nadu", 9.9252, 78.1198, 6, []),
  c("tiruchirappalli", "Tiruchirappalli", "Tamil Nadu", 10.7905, 78.7047, 6, ["trichy", "tiruchirapalli", "tiruchi", "tiruchchirappalli"]),
  c("puducherry", "Puducherry", "Puducherry", 11.93, 79.8, 3, ["pondicherry", "pondy"]),

  // Karnataka beyond Bengaluru
  c("mysuru", "Mysuru", "Karnataka", 12.2958, 76.6394, 6, ["mysore"]),
  c("mangaluru", "Mangaluru", "Karnataka", 12.89, 74.87, 4, ["mangalore"]),
  c("hubballi", "Hubballi", "Karnataka", 15.3647, 75.124, 6, ["hubli", "dharwad", "hubli dharwad", "hubballi dharwad"]),

  // Maharashtra beyond Mumbai and Pune
  c("nagpur", "Nagpur", "Maharashtra", 21.1458, 79.0882, 8, ["mihan"]),
  c("nashik", "Nashik", "Maharashtra", 19.9975, 73.7898, 6, ["nasik"]),
  c("aurangabad", "Chhatrapati Sambhajinagar", "Maharashtra", 19.8762, 75.3433, 6, ["sambhajinagar", "chhatrapati sambhajinagar"]),

  // East and Andhra Pradesh
  c("bhubaneswar", "Bhubaneswar", "Odisha", 20.2961, 85.8245, 7, ["bhubaneshwar", "bbsr"]),
  c("visakhapatnam", "Visakhapatnam", "Andhra Pradesh", 17.74, 83.24, 5, [
    "vizag", "vishakhapatnam", "visakhapatanam", "vishakapatnam", "rushikonda",
  ]),
  c("vijayawada", "Vijayawada", "Andhra Pradesh", 16.5062, 80.648, 6, ["bezawada"]),
  c("patna", "Patna", "Bihar", 25.5941, 85.1376, 6, []),
  c("ranchi", "Ranchi", "Jharkhand", 23.3441, 85.3096, 6, []),
  c("jamshedpur", "Jamshedpur", "Jharkhand", 22.8046, 86.2029, 5, ["tatanagar"]),
  c("guwahati", "Guwahati", "Assam", 26.1445, 91.7362, 6, ["gauhati"]),

  // Goa (one pin for the state's job market, near Panaji)
  c("goa", "Goa", "Goa", 15.48, 73.85, 4, [
    "panaji", "panjim", "margao", "madgaon", "vasco da gama", "verna", "porvorim", "mapusa", "north goa", "south goa",
  ]),
];

export const OFF_MAP_LABEL = "Remote / Off-Map";

export type WorkModeHint = "remote" | "hybrid" | null;

export type ResolvedLocation =
  | {
    kind: "city";
    cityId: string;
    city: IndiaCity;
    /** Canonical display text, e.g. "Noida, Uttar Pradesh". */
    label: string;
    /** The jittered pin, stable for (jobId, cityId). */
    lat: number;
    lng: number;
    workMode: WorkModeHint;
  }
  | {
    kind: "off_map";
    label: typeof OFF_MAP_LABEL;
    reason: "remote" | "foreign" | "unrecognised" | "empty";
    workMode: WorkModeHint;
  };

// ---------- normalising and lookup ----------

/** Lowercase, strip accents, every run of non [a-z0-9] becomes one space. */
export function normaliseLocation(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const MAX_ALIAS_WORDS = 6;

/** Every alias, the city's name and its id, normalised. First city wins; the test asserts there are no clashes. */
export const CITY_BY_ALIAS: ReadonlyMap<string, IndiaCity> = (() => {
  const m = new Map<string, IndiaCity>();
  for (const city of INDIA_CITIES) {
    for (const a of [city.id.replace(/-/g, " "), city.name, ...city.aliases]) {
      const key = normaliseLocation(a);
      if (key && !m.has(key)) m.set(key, city);
    }
  }
  return m;
})();

const CITY_BY_ID: ReadonlyMap<string, IndiaCity> = new Map(INDIA_CITIES.map((x) => [x.id, x]));
export const indiaCityById = (id: string): IndiaCity | undefined => CITY_BY_ID.get(id);

const REMOTE_PHRASES = new Set([
  "remote", "fully remote", "100 remote", "work from home", "wfh", "work from anywhere", "wfa", "anywhere",
  "home based", "homebased", "telecommute",
]);
const HYBRID_PHRASES = new Set(["hybrid", "partially remote", "partly remote"]);

// Foreign places. STRONG ones override an Indian city name ("Hyderabad, Sindh, Pakistan"), unless the
// text also says India. WEAK ones (short codes that are also Indian abbreviations, such as UK for
// Uttarakhand) only classify a location that matched no Indian city.
const FOREIGN_STRONG = new Set([
  "pakistan", "sindh", "karachi", "lahore", "islamabad", "bangladesh", "dhaka", "nepal", "kathmandu", "sri lanka",
  "colombo", "united states", "usa", "united kingdom", "england", "scotland", "london", "singapore", "dubai",
  "uae", "united arab emirates", "abu dhabi", "saudi arabia", "riyadh", "qatar", "doha", "kuwait", "oman",
  "bahrain", "canada", "toronto", "australia", "sydney", "melbourne", "new zealand", "germany", "berlin",
  "munich", "netherlands", "amsterdam", "ireland", "dublin", "france", "paris", "spain", "poland", "japan",
  "tokyo", "china", "hong kong", "philippines", "manila", "malaysia", "kuala lumpur", "indonesia", "vietnam",
  "thailand", "bangkok", "new york", "california", "texas", "seattle", "san francisco", "utah",
]);
const FOREIGN_WEAK = new Set(["uk", "us", "emea", "apac", "europe", "latam", "north america", "worldwide", "global"]);
const INDIA_WORDS = new Set(["india", "bharat", "pan india"]);

/** Every phrase of 1..MAX words in the text, longest first at each start position, left to right. */
function* phrases(words: string[]): Generator<string> {
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(MAX_ALIAS_WORDS, words.length - i); n >= 1; n--) {
      yield words.slice(i, i + n).join(" ");
    }
  }
}

function anyPhraseIn(words: string[], set: ReadonlySet<string>): boolean {
  for (const p of phrases(words)) if (set.has(p)) return true;
  return false;
}

/** The first Indian city named in the text (longest alias wins at each position), or null. */
export function findIndiaCity(rawLocation: string): IndiaCity | null {
  const words = normaliseLocation(rawLocation).split(" ").filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(MAX_ALIAS_WORDS, words.length - i); n >= 1; n--) {
      const hit = CITY_BY_ALIAS.get(words.slice(i, i + n).join(" "));
      if (hit) return hit;
    }
  }
  return null;
}

// ---------- deterministic jitter ----------

/** 32-bit FNV-1a. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Two independent uniforms in [0, 1) from one seed (mulberry32). */
function twoUniforms(seed: number): [number, number] {
  let t = seed >>> 0;
  const next = () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
  return [next(), next()];
}

const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LNG_EQUATOR = 111.32;
const round5 = (x: number) => Math.round(x * 1e5) / 1e5;

/**
 * A point inside `city`'s radius, uniform over the disc, fixed for (jobId, cityId): the same job
 * always lands on the same spot, and different jobs spread apart.
 */
export function jitterInCity(city: IndiaCity, jobId: string): { lat: number; lng: number } {
  const [u, v] = twoUniforms(fnv1a(`${jobId}\u0000${city.id}`));
  const r = city.radiusKm * Math.sqrt(u);
  const theta = 2 * Math.PI * v;
  const dLat = (r * Math.sin(theta)) / KM_PER_DEG_LAT;
  const dLng = (r * Math.cos(theta)) / (KM_PER_DEG_LNG_EQUATOR * Math.cos((city.lat * Math.PI) / 180));
  return { lat: round5(city.lat + dLat), lng: round5(city.lng + dLng) };
}

// ---------- the resolver ----------

/**
 * Where a job goes on the India map. `rawLocation` is the job's free-text location ("Noida, UP",
 * "Bangalore / Hybrid", "Remote", "London, UK"); `jobId` seeds the jitter.
 *
 * A named Indian city wins, even next to "Remote" ("Bangalore / Remote" pins Bengaluru, with
 * workMode "remote"). Everything else goes to the Remote / Off-Map bucket: pure remote, foreign
 * places, empty text, and text that names no city on the list ("Karnataka, IN", "Pan India").
 */
export function resolveJobLocation(rawLocation: string | null | undefined, jobId: string): ResolvedLocation {
  const text = normaliseLocation(rawLocation ?? "");
  const words = text ? text.split(" ") : [];
  // Hybrid first: "Partially remote" and "Hybrid / Remote" are hybrid, not pure remote.
  const workMode: WorkModeHint = anyPhraseIn(words, HYBRID_PHRASES)
    ? "hybrid"
    : anyPhraseIn(words, REMOTE_PHRASES) ? "remote" : null;
  const offMap = (reason: Extract<ResolvedLocation, { kind: "off_map" }>["reason"]): ResolvedLocation =>
    ({ kind: "off_map", label: OFF_MAP_LABEL, reason, workMode });

  if (!words.length) return offMap("empty");

  const saysIndia = anyPhraseIn(words, INDIA_WORDS);
  if (!saysIndia && anyPhraseIn(words, FOREIGN_STRONG)) return offMap("foreign");

  const city = findIndiaCity(text);
  if (city) {
    const { lat, lng } = jitterInCity(city, jobId);
    return { kind: "city", cityId: city.id, city, label: `${city.name}, ${city.state}`, lat, lng, workMode };
  }

  if (workMode === "remote") return offMap("remote");
  if (!saysIndia && anyPhraseIn(words, FOREIGN_WEAK)) return offMap("foreign");
  return offMap("unrecognised");
}
