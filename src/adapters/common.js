// Shared helpers for every adapter: polite HTTP (per-host pacing, backoff, bot-challenge stop), job builder,
// HTML stripping.
import { inferGeo } from "./geo.js";

export const UA = "jobscout-lite/0.1 (personal job-search tool; low request rate)";
const TIMEOUT_MS = 30_000;

/** The site answered with a bot challenge / hard block. Never retried or worked around. */
export class Blocked extends Error {}

export class HttpError extends Error {
  constructor(status, url, body) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
    this.body = body;
  }
}

/** Jobs from one adapter call. complete=false: the listing was capped or cut short, so jobs missing from it
 *  must NOT be marked closed. */
export function batch(items = [], complete = true) {
  return { items, complete };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const lastHit = new Map();
/** Reserve the next free request slot for this host, at least gapSec after the previous one. */
async function pace(host, gapSec = 0.6) {
  const now = Date.now();
  const slot = Math.max(now, (lastHit.get(host) ?? -1e12) + gapSec * 1000);
  lastHit.set(host, slot);
  if (slot > now) await sleep(slot - now);
}

function isChallenge(res, text) {
  if (res.headers.get("cf-mitigated") === "challenge") return true;
  if ([403, 429, 503].includes(res.status) && (res.headers.get("content-type") || "").includes("text/html")) {
    const head = text.slice(0, 4000);
    return head.includes("Just a moment") || head.includes("_cf_chl_opt") || head.includes("Enable JavaScript and cookies");
  }
  return false;
}

/** GET/POST with pacing, 429/5xx exponential backoff (honours Retry-After), immediate Blocked on challenges.
 *  Returns the response text. */
export async function request(method, url, { headers = {}, body, retries = 4, backoff = 6, gap, timeout = TIMEOUT_MS } = {}) {
  const host = new URL(url).host;
  const hdrs = { "User-Agent": UA, Accept: "application/json", ...headers };
  for (let attempt = 0; ; attempt++) {
    await pace(host, gap);
    let res, text;
    try {
      res = await fetch(url, { method, headers: hdrs, body, signal: AbortSignal.timeout(timeout), redirect: "follow" });
      text = await res.text();
    } catch (e) { // network error or timeout: retry a couple of times, then give up on this company
      if (attempt >= Math.min(retries, 2)) throw new Error(`${host}: ${e.cause?.code || e.name} (${e.cause?.message || e.message})`);
      await sleep(3000 * 2 ** attempt);
      continue;
    }
    if (isChallenge(res, text)) throw new Blocked(`${host}: bot challenge (HTTP ${res.status})`);
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Math.min(Number.isFinite(ra) && ra > 0 ? ra : backoff * 2 ** attempt, 120) * 1000);
      continue;
    }
    if (!res.ok) throw new HttpError(res.status, url, text.slice(0, 500));
    return text;
  }
}

export async function getJson(url, opts = {}) {
  return JSON.parse(await request("GET", url, opts));
}

export async function postJson(url, data, opts = {}) {
  return JSON.parse(await request("POST", url, {
    ...opts, body: JSON.stringify(data), headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
  }));
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\xa0", rsquo: "’", lsquo: "‘", rdquo: "”",
  ldquo: "“", mdash: "—", ndash: "–", hellip: "…", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™",
  eacute: "é", egrave: "è", aacute: "á", agrave: "à", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ", ccedil: "ç",
  uuml: "ü", ouml: "ö", auml: "ä", szlig: "ß", rarr: "→", larr: "←", times: "×", euro: "€", pound: "£", rupee: "₹",
  ensp: " ", emsp: " ", thinsp: " ", zwj: "", zwnj: "", shy: "" };
export function unescapeHtml(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function stripHtml(s) {
  if (!s) return "";
  s = unescapeHtml(String(s));
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ");
  s = s.replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>|<\/div>/gi, "\n");
  s = s.replace(/<[^>]+>/g, " ");
  s = s.replace(/[ \t\r\f\v\xa0]+/g, " ");
  return s.replace(/\n\s*\n+/g, "\n").trim();
}

export const isoFromMs = (ms) => (ms == null || isNaN(Number(ms)) ? null : new Date(Number(ms)).toISOString());
export const isoFromS = (s) => (s == null || isNaN(Number(s)) ? null : new Date(Number(s) * 1000).toISOString());
export const uniq = (xs) => [...new Set(xs.filter(Boolean))];

/** keepLoc=true: `location` is only a summary like '3 Locations'; keep the stored one if any. */
export function job(company, ats, jid, title, location, url, posted = null, dept = null, desc = null, remote = null, keepLoc = false) {
  const loc = (location || "").trim();
  const isRemote = remote != null ? Boolean(remote) : /\bremote\b/i.test(loc);
  const [country, countries] = inferGeo(loc);
  return {
    company, ats, job_id: String(jid), title: (title || "").trim(), location: loc, country,
    countries: countries.join("|") || null, remote: isRemote ? 1 : 0, department: dept || null, url,
    posted_at: posted || null, description: desc || "", keep_loc: keepLoc ? 1 : 0,
  };
}
