// Static filter: free, deterministic rules from me/filters.yaml. Decides which jobs are worth a Jev call.
// Order: company -> title include/exclude -> location -> (if a description is present) years required and
// description_exclude. The first failing rule is the reason. Re-run on every open job each run (it's fast), so
// editing filters.yaml takes effect immediately and costs nothing.
import { stripHtml } from "./adapters/common.js";
import { all, run, tx } from "./db.js";

const W = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15 };
const NUM = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen)";
const YRS_RX = new RegExp(`(?:at least|minimum(?: of)?|min\\.?|over|more than)?\\s*\\(?${NUM}\\)?\\s*(?:\\+|plus|(?:-|–|to)\\s*${NUM})?\\s*\\+?\\s*(?:or more\\s+)?(?:years?|yrs?)\\b`, "gi");
const PREFERRED = /prefer|nice[- ]to[- ]have|bonus|a plus|ideally|desired|good to have/i;
const NOT_EXP = /founded|ago|history|in business|anniversary|vest|parental|leave|old\b|of age|within|first \d|next \d|past \d|last \d|every \d|per year|a year/i;

/** Minimum years of experience the posting requires, or null. Within a sentence the smallest number counts
 *  ("5+ years with a BS or 3+ with an MS" -> 3); across sentences the largest requirement counts. */
export function yearsRequired(text) {
  if (!text || !/year|yr/i.test(text)) return null;
  let best = null;
  for (const sent of stripHtml(text).split(/(?<=[.!?;])\s+|\n/)) {
    if (!/experience/i.test(sent) || PREFERRED.test(sent)) continue;
    const vals = [];
    for (const m of sent.matchAll(YRS_RX)) {
      const ctx = sent.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30);
      if (NOT_EXP.test(ctx) && !/experience/i.test(ctx)) continue;
      const g = m[1].toLowerCase();
      const n = W[g] ?? Number(g);
      if (n > 0 && n <= 15) vals.push(n);
    }
    if (vals.length) best = Math.max(best ?? 0, Math.min(...vals));
  }
  return best;
}

export function locationOk(job, flt) {
  const loc = job.location || "";
  const countries = (job.countries || job.country || "").split("|").filter(Boolean);
  if (!flt.countries.size && !flt.cities.size) return [true, "any location"];
  const hit = countries.find((c) => flt.countries.has(c.toLowerCase()));
  if (hit) return [true, hit];
  const city = flt.cities.first(loc);
  if (city) return [true, city];
  if (job.remote) {
    if (flt.remote === "any") return [true, "remote"];
    if (flt.remote === "regions") {
      if (!countries.length) return [true, "remote (no region stated)"];
      const reg = flt.remoteRegions.first(loc);
      if (reg) return [true, `remote ${reg}`];
      return [false, `location: remote, ${countries.slice(0, 3).join(", ")} only`];
    }
    return [false, "location: remote not wanted"];
  }
  if (!countries.length) return flt.unknown === "keep" ? [true, "location unclear"] : [false, `location: unclear '${loc.slice(0, 40)}'`];
  return [false, `location: ${countries.slice(0, 3).join(", ")}`];
}

/** [passed, reason] for one job row. */
export function check(job, flt) {
  if (flt.excludeCompanies.has((job.company || "").toLowerCase())) return [false, "company excluded"];
  const title = job.title || "";
  const inc = flt.titleInclude.first(title);
  if (!inc) return [false, "title: no include term"];
  const exc = flt.titleExclude.first(title);
  if (exc) return [false, `title: excluded '${exc}'`];
  const [ok, why] = locationOk(job, flt);
  if (!ok) return [false, why];
  const desc = job.description || "";
  if (desc) {
    if (flt.maxYears != null) {
      const y = yearsRequired(desc);
      if (y != null && y > flt.maxYears) return [false, `asks ${y}+ years (max ${flt.maxYears})`];
    }
    const bad = flt.descriptionExclude.first(desc);
    if (bad) return [false, `description: '${bad}'`];
  }
  return [true, `title '${inc}', ${why}`];
}

const OPEN_SQL = "SELECT id, company, title, location, country, countries, remote, description FROM jobs WHERE status='open'";

/** Filter every open job. Returns [nOpen, nPass]. */
export function apply(flt) {
  const rows = all(OPEN_SQL);
  let nPass = 0;
  tx(() => {
    for (const r of rows) {
      const [ok, why] = check(r, flt);
      nPass += ok;
      run("UPDATE jobs SET f_pass=:p, f_reason=:r WHERE id=:id", { p: ok ? 1 : 0, r: why, id: r.id });
    }
  });
  return [rows.length, nPass];
}

function rng(seed) { // small seeded PRNG (mulberry32) so --seed gives repeatable samples
  let a = seed ?? Math.floor(Math.random() * 2 ** 32);
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function pick(xs, n, rand) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

/** Random passes and rejects with reasons, for tuning filters.yaml. Reads only. */
export function sample(flt, n = 20, seed = null) {
  const res = all(OPEN_SQL).map((r) => [r, ...check(r, flt)]);
  const rand = rng(seed);
  const passes = res.filter((x) => x[1]);
  const rejects = res.filter((x) => !x[1]);
  const near = rejects.filter((x) => !x[2].startsWith("title: no include"));
  const reasons = {};
  for (const [, , why] of rejects) {
    let key = /^(title: excluded|description)/.test(why) ? why.replace(/'.*/, "'...'") : why.split(",")[0];
    key = key.replace(/\d+\+ years.*/, "N+ years");
    reasons[key] = (reasons[key] || 0) + 1;
  }
  const brief = ([r, , why]) => ({ id: r.id, company: r.company, title: r.title, location: (r.location || "").slice(0, 60), reason: why });
  return {
    open: res.length, pass: passes.length, reject: rejects.length,
    reject_reasons: Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 15)),
    passes: pick(passes, n, rand).map(brief),
    rejects_title_ok: pick(near, n, rand).map(brief),
  };
}
