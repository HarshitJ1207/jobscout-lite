// Location string -> [primary country, all countries, region].
//
// inferGeo("Bengaluru, Karnataka, IN | London, GB") -> ["India", ["India", "United Kingdom"], "India"]
// inferGeo("Remote, EMEA")                          -> [null, [], "Europe"]
//
// Per location segment (split on | ; / "or" "and"):
//   1. city / state / country keywords (word-bounded, earliest match wins)
//   2. case-sensitive tokens: US, USA, UK, UAE, NYC, SF ...
//   3. ISO alpha-2 / alpha-3 code as the last comma part ("Dhaka, BD") or first token ("US-CA-Menlo Park").
//      A 2-part "City, XX" where XX is also a US state code ("Laurel, MD") is read as the US state.
//   4. region words (EMEA, APAC, LATAM, Global ...) give a region with no country.
import { createRequire } from "node:module";

const data = createRequire(import.meta.url)("./geo-data.json");
export const { ISO2, ISO3, TOKENS, REGION_OF } = data;
const US_STATES = new Set(data.US_STATES);
const REGION_WORDS = data.REGION_WORDS.map(([r, p]) => [r, new RegExp(p)]);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const kw = Object.entries(data.COUNTRY_KEYS).flatMap(([c, ks]) => ks.map((k) => [k, c]))
  .sort((a, b) => b[0].length - a[0].length);
const KW_COUNTRY = new Map();
for (const [k, c] of kw) if (!KW_COUNTRY.has(k)) KW_COUNTRY.set(k, c);
const KW_RE = new RegExp(`(?<![a-z])(${kw.map(([k]) => esc(k)).join("|")})(?![a-z])`, "g");
const TOK_RE = new RegExp(`(?<![A-Za-z.])(${Object.keys(TOKENS).sort((a, b) => b.length - a.length).map(esc).join("|")})(?![A-Za-z])`, "g");
const SEG_RE = /\s*(?:\||;|\/|\bor\b|\band\b|\n)\s*/;

function segmentCountries(seg) {
  const found = [];
  for (const m of seg.toLowerCase().matchAll(KW_RE)) found.push([m.index, KW_COUNTRY.get(m[1])]);
  for (const m of seg.matchAll(TOK_RE)) found.push([m.index, TOKENS[m[1]]]);
  if (found.length) return found;
  const core = seg.replace(/\([^)]*\)/g, "").trim().replace(/^[ ,-]+|[ ,-]+$/g, "");
  const parts = core.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length) {
    const last = parts.at(-1);
    if (/^[A-Z]{2}$/.test(last)) {
      if (US_STATES.has(last) && parts.length === 2) return [[seg.length, "United States"]];
      if (ISO2[last]) return [[seg.length, ISO2[last]]];
      if (US_STATES.has(last)) return [[seg.length, "United States"]];
    }
    if (/^[A-Z]{3}$/.test(last) && ISO3[last]) return [[seg.length, ISO3[last]]];
  }
  const m = core.match(/^([A-Z]{2,3})(?:\s*-|\s+-\s+|-)/);
  if (m && (ISO2[m[1]] || ISO3[m[1]])) return [[0, ISO2[m[1]] || ISO3[m[1]]]];
  return [];
}

export function inferGeo(loc) {
  const raw = (loc || "").trim();
  if (!raw) return [null, [], null];
  const countries = [];
  for (const seg of raw.split(SEG_RE)) {
    if (!seg) continue;
    const found = segmentCountries(seg).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    for (const [, c] of found) if (!countries.includes(c)) countries.push(c);
  }
  const primary = countries[0] ?? null;
  let region = primary ? REGION_OF[primary] ?? null : null;
  if (!region) {
    const s = raw.toLowerCase();
    for (const [r, re] of REGION_WORDS) if (re.test(s)) { region = r; break; }
  }
  return [primary, countries, region];
}
