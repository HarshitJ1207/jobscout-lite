// Load and validate me/profile.yaml, me/filters.yaml and the company list.
// Validation is strict on purpose: these files are usually written by an LLM, so an unknown key or a broken
// regex must fail loudly instead of silently filtering nothing.
import { existsSync, readFileSync } from "node:fs";
import { basename, relative } from "node:path";
import YAML from "yaml";
import { ADAPTERS } from "./adapters/index.js";
import * as P from "./paths.js";

export class ConfigError extends Error {}

function read(path) {
  if (!existsSync(path)) throw new ConfigError(`${relative(P.ROOT, path)} not found. Run \`./scout init\` (or the setup-profile skill).`);
  let data;
  try { data = YAML.parse(readFileSync(path, "utf8")) ?? {}; } catch (e) { throw new ConfigError(`${basename(path)}: invalid YAML: ${e.message}`); }
  if (typeof data !== "object" || Array.isArray(data)) throw new ConfigError(`${basename(path)}: top level must be a mapping`);
  return data;
}

function unknown(d, allowed, where) {
  const extra = Object.keys(d).filter((k) => !allowed.includes(k));
  if (extra.length) throw new ConfigError(`${where}: unknown key(s) ${JSON.stringify(extra)}. Allowed: ${allowed.join(", ")}`);
}

function strList(v, where) {
  if (v == null) return [];
  if (typeof v === "string") v = [v];
  if (!Array.isArray(v) || !v.every((x) => ["string", "number"].includes(typeof x))) throw new ConfigError(`${where}: must be a list of strings`);
  return v.map((x) => String(x).trim()).filter(Boolean);
}

const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);

// ---------------------------------------------------------------- profile

const PROFILE_KEYS = ["name", "summary", "years_experience", "lives_in", "location_preference",
  "needs_visa_sponsorship_abroad", "target_roles", "avoid_roles", "skills", "jev", "min_score"];

export function loadProfile(path = P.PROFILE) {
  const p = read(path);
  unknown(p, PROFILE_KEYS, "profile.yaml");
  for (const k of ["summary", "lives_in", "location_preference"]) {
    if (typeof p[k] !== "string" || !p[k].trim()) throw new ConfigError(`profile.yaml: \`${k}\` is required (a short text)`);
  }
  const years = Number(p.years_experience);
  if (p.years_experience == null || !Number.isFinite(years)) throw new ConfigError("profile.yaml: `years_experience` must be a number, e.g. 2.5");
  let skills = p.skills ?? {};
  if (Array.isArray(skills)) skills = { strong: skills };
  if (!isObj(skills)) throw new ConfigError("profile.yaml: `skills` must be {strong: [...], working: [...]}");
  unknown(skills, ["strong", "working"], "profile.yaml skills");
  const jev = p.jev ?? {};
  if (!isObj(jev)) throw new ConfigError("profile.yaml: `jev` must be a mapping");
  unknown(jev, ["daily_usd_cap", "max_jobs_per_run"], "profile.yaml jev");
  const out = {
    name: String(p.name ?? ""),
    summary: p.summary.split(/\s+/).join(" ").trim(),
    years_experience: years,
    lives_in: p.lives_in.trim(),
    location_preference: p.location_preference.split(/\s+/).join(" ").trim(),
    needs_visa_sponsorship_abroad: p.needs_visa_sponsorship_abroad !== false,
    target_roles: strList(p.target_roles, "profile.yaml target_roles"),
    avoid_roles: strList(p.avoid_roles, "profile.yaml avoid_roles"),
    skills: { strong: strList(skills.strong, "skills.strong"), working: strList(skills.working, "skills.working") },
    daily_usd_cap: Number(jev.daily_usd_cap ?? 0.25),
    max_jobs_per_run: Math.trunc(Number(jev.max_jobs_per_run ?? 1500)),
    min_score: Number(p.min_score ?? 40),
  };
  if (!out.target_roles.length) throw new ConfigError("profile.yaml: `target_roles` needs at least one role");
  for (const k of ["daily_usd_cap", "max_jobs_per_run", "min_score"]) {
    if (!Number.isFinite(out[k])) throw new ConfigError(`profile.yaml: \`${k}\` must be a number`);
  }
  return out;
}

// ---------------------------------------------------------------- filters

/** A list of terms. Plain text matches as whole words, case-insensitive (a space also matches - _ /).
 *  `/regex/` is a regex. */
export class Matcher {
  constructor(terms, where) {
    this.rx = terms.map((t) => {
      let src;
      if (t.length > 2 && t.startsWith("/") && t.endsWith("/")) src = t.slice(1, -1);
      else src = "(?<![a-z0-9])" + t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, "[\\s\\-_/]+") + "(?![a-z0-9])";
      try { return [t, new RegExp(src, "i")]; } catch (e) { throw new ConfigError(`${where}: bad regex ${JSON.stringify(t)}: ${e.message}`); }
    });
  }
  first(text) {
    for (const [t, rx] of this.rx) if (rx.test(text || "")) return t;
    return null;
  }
  get size() { return this.rx.length; }
}

export function loadFilters(path = P.FILTERS) {
  const f = read(path);
  unknown(f, ["title", "location", "exclude_companies", "max_years_required", "description_exclude"], "filters.yaml");
  const title = f.title ?? {}, loc = f.location ?? {};
  if (!isObj(title) || !isObj(loc)) throw new ConfigError("filters.yaml: `title` and `location` must be mappings");
  unknown(title, ["include", "exclude"], "filters.yaml title");
  unknown(loc, ["countries", "cities", "remote", "remote_regions", "unknown"], "filters.yaml location");
  let remote = loc.remote ?? "regions";
  if (remote === true) remote = "any";
  if (remote === false) remote = "no";
  if (!["any", "regions", "no"].includes(remote)) throw new ConfigError("filters.yaml location.remote: use any | regions | no");
  const unk = loc.unknown ?? "keep";
  if (!["keep", "drop"].includes(unk)) throw new ConfigError("filters.yaml location.unknown: use keep | drop");
  let myr = f.max_years_required ?? null;
  if (myr != null) {
    myr = Number(myr);
    if (!Number.isFinite(myr)) throw new ConfigError("filters.yaml max_years_required: a number or null");
  }
  const m = (v, w) => new Matcher(strList(v, w), w);
  const out = {
    titleInclude: m(title.include, "title.include"),
    titleExclude: m(title.exclude, "title.exclude"),
    countries: new Set(strList(loc.countries, "location.countries").map((c) => c.toLowerCase())),
    cities: m(loc.cities, "location.cities"),
    remote,
    remoteRegions: m(loc.remote_regions, "location.remote_regions"),
    unknown: unk,
    excludeCompanies: new Set(strList(f.exclude_companies, "exclude_companies").map((c) => c.toLowerCase())),
    maxYears: myr,
    descriptionExclude: m(f.description_exclude, "description_exclude"),
  };
  if (!out.titleInclude.size) throw new ConfigError("filters.yaml: title.include needs at least one term, otherwise everything passes");
  return out;
}

// ---------------------------------------------------------------- companies

function companiesFile(path) {
  if (!existsSync(path)) return {};
  const d = YAML.parse(readFileSync(path, "utf8"), { intAsBigInt: true }) ?? {}; // long numeric slugs stay exact
  if (!isObj(d)) throw new ConfigError(`${basename(path)}: must be a mapping of company name -> {ats, slug}`);
  for (const [name, c] of Object.entries(d)) {
    if (!isObj(c)) throw new ConfigError(`${basename(path)}: ${name}: must be a mapping`);
    unknown(c, ["ats", "slug", "enabled", "notes"], `${basename(path)}: ${name}`);
  }
  return d;
}

/** Default list (companies.yaml) overlaid with me/companies.yaml (same name = override; new name = added). */
export function loadCompanies({ includeDisabled = false } = {}) {
  const base = companiesFile(P.DEFAULT_COMPANIES);
  const mine = companiesFile(P.MY_COMPANIES);
  const merged = new Map();
  for (const [name, c] of Object.entries(base)) merged.set(name, { ...c, source: "default" });
  for (const [name, c] of Object.entries(mine)) {
    const key = [...merged.keys()].find((n) => n.toLowerCase() === String(name).toLowerCase()) ?? name;
    merged.set(key, { ...(merged.get(key) || {}), ...c, source: key in base ? "default+mine" : "mine" });
  }
  const out = [];
  for (const [name, c0] of merged) {
    const c = { ...c0, name: String(name), slug: String(c0.slug ?? ""), enabled: c0.enabled !== false };
    if (!ADAPTERS[c.ats]) throw new ConfigError(`company ${name}: ats ${JSON.stringify(c.ats)} is not supported (${Object.keys(ADAPTERS).sort().join(", ")})`);
    if (!c.slug) throw new ConfigError(`company ${name}: slug is required`);
    if (c.enabled || includeDisabled) out.push(c);
  }
  return out;
}
