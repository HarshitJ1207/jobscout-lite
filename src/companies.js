// Add / remove / test companies. User changes go to me/companies.yaml so the shipped list stays untouched.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import YAML from "yaml";
import { ADAPTERS } from "./adapters/index.js";
import { UA } from "./adapters/common.js";
import { loadCompanies } from "./config.js";
import * as P from "./paths.js";

// careers URL -> [ats, slug]
const URL_PATTERNS = [
  [/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([\w-]+)/, "greenhouse"],
  [/boards-api\.greenhouse\.io\/v1\/boards\/([\w-]+)/, "greenhouse"],
  [/jobs\.(?:eu\.)?lever\.co\/([\w.-]+)/, "lever"],
  [/jobs\.ashbyhq\.com\/([\w.%-]+)/, "ashby"],
  [/(?:jobs|careers)\.smartrecruiters\.com\/([\w-]+)/, "smartrecruiters"],
];
const WORKDAY = /https?:\/\/([\w-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([\w-]+)/;
const PROBES = {
  greenhouse: [(s) => `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`, (d) => d.jobs?.length > 0],
  lever: [(s) => `https://api.lever.co/v0/postings/${s}?mode=json&limit=1`, (d) => Array.isArray(d) && d.length > 0],
  ashby: [(s) => `https://api.ashbyhq.com/posting-api/job-board/${s}`, (d) => d.jobs?.length > 0],
  smartrecruiters: [(s) => `https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=1`, (d) => d.totalFound > 0],
};

export function fromUrl(url) {
  const w = url.match(WORKDAY);
  if (w) return ["workday", `${w[1]}|${w[2]}|${w[3]}`];
  for (const [rx, ats] of URL_PATTERNS) { const m = url.match(rx); if (m) return [ats, m[1]]; }
  return null;
}

export function slugGuesses(name) {
  const low = name.replace(/\(.*?\)/g, "").trim().toLowerCase();
  const plain = low.replace(/[^a-z0-9]/g, "");
  return [...new Set([plain, low.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    low.includes(" ") ? low.split(/\s+/)[0].replace(/[^a-z0-9]/g, "") : null, plain + "hq", plain + "inc"].filter(Boolean))];
}

async function hasJobs(ats, slug) {
  const [url, ok] = PROBES[ats];
  try {
    const r = await fetch(url(slug), { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12_000) });
    return r.ok && ok(await r.json());
  } catch { return false; }
}

/** Find [ats, slug] from a careers URL (or "ats:slug"), or by probing the four big public boards. */
export async function detect(name, url) {
  if (url) {
    const [a, ...rest] = url.split(":");
    if (!url.startsWith("http") && rest.length && ADAPTERS[a]) return [a, rest.join(":")];
    const hit = fromUrl(url);
    if (hit) return hit;
    try { // many career pages embed a board; look for one in the HTML
      const html = await (await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) })).text();
      const h = fromUrl(html);
      if (h) return h;
    } catch { /* fall through to guessing */ }
  }
  for (const slug of slugGuesses(name)) {
    for (const ats of Object.keys(PROBES)) if (await hasJobs(ats, slug)) return [ats, slug];
  }
  return null;
}

/** Fetch for real. Returns [nJobs, sample titles]. */
export async function test(name, ats, slug) {
  const b = await ADAPTERS[ats](name, slug);
  return [b.items.length, b.items.slice(0, 8).map((j) => `${j.title} | ${j.location.slice(0, 40)}`)];
}

const mine = () => (existsSync(P.MY_COMPANIES) ? YAML.parse(readFileSync(P.MY_COMPANIES, "utf8"), { intAsBigInt: true }) ?? {} : {});
function saveMine(d) {
  mkdirSync(P.ME, { recursive: true });
  const sorted = Object.fromEntries(Object.entries(d).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(P.MY_COMPANIES, "# Your company changes. Overrides companies.yaml by name; new names are added.\n" +
    "# Use `./scout companies add|remove|enable` instead of editing by hand.\n" + YAML.stringify(sorted));
}

export function add(name, ats, slug, notes) {
  const m = mine();
  m[name] = { ats, slug, ...(notes ? { notes } : {}) };
  saveMine(m);
}

/** Returns the matched company name, or null. */
export function setEnabled(name, enabled) {
  const match = loadCompanies({ includeDisabled: true }).find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!match) return null;
  const m = mine();
  const key = Object.keys(m).find((k) => k.toLowerCase() === name.toLowerCase()) ?? match.name;
  if (!enabled && match.source === "mine") {
    delete m[key]; // user-added: just delete it
  } else {
    m[key] = { ...(m[key] || {}), enabled };
    const defaults = YAML.parse(readFileSync(P.DEFAULT_COMPANIES, "utf8")) ?? {};
    const defaultOn = defaults[match.name]?.enabled !== false;
    if (enabled === defaultOn && Object.keys(m[key]).length === 1) delete m[key]; // same as shipped: no override
  }
  saveMine(m);
  return match.name;
}
