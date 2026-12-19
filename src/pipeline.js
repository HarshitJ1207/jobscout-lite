// One run: fetch -> filter -> fetch missing descriptions -> filter again -> Jev. Guarded by a lock file so the CLI
// and the web UI never run two at once (a lock left by a crashed run is detected by its dead PID).
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { ConfigError, loadCompanies, loadFilters, loadProfile } from "./config.js";
import { get, now, run as sql } from "./db.js";
import { fetchAll, fillDescriptions } from "./fetch.js";
import { apply } from "./filters.js";
import { DATA, LOCK } from "./paths.js";
import { scoreRun } from "./score.js";

export class Locked extends Error {}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function acquire() {
  mkdirSync(DATA, { recursive: true });
  for (let tries = 0; tries < 2; tries++) {
    try {
      const fd = openSync(LOCK, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const pid = Number(readFileSync(LOCK, "utf8"));
      if (pid && alive(pid) && pid !== process.pid) throw new Locked("another run is in progress");
      try { unlinkSync(LOCK); } catch { /* raced with another cleaner */ }
    }
  }
  throw new Locked("could not take the run lock");
}

const release = () => { try { unlinkSync(LOCK); } catch { /* already gone */ } };

export async function runPipeline({ skipFetch = false, only = null, dryRun = false, limit = null, log = console.log } = {}) {
  const prof = loadProfile();
  const flt = loadFilters();
  let companies = loadCompanies();
  if (only) {
    const want = new Set(only.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
    companies = companies.filter((c) => want.has(c.name.toLowerCase()));
    if (!companies.length) throw new ConfigError(`--only matched no enabled company: ${only}`);
  }
  const t0 = Date.now();
  const out = { started: now() };
  acquire();
  try {
    if (!skipFetch) {
      log(`[1/4] fetching ${companies.length} companies...`);
      const rows = await fetchAll(companies, { log, closeUntracked: !only });
      out.fetched_companies = rows.filter((r) => r.ok).length;
      out.fetch_errors = rows.filter((r) => r.error).map((r) => `${r.company}: ${r.error}`);
      out.new_jobs = rows.reduce((s, r) => s + r.n_new, 0);
    }
    log("[2/4] filtering...");
    let [nOpen, nPass] = apply(flt);
    log(`  ${nOpen} open jobs, ${nPass} pass the filter`);
    if (!skipFetch) {
      log("[3/4] descriptions for passing jobs...");
      const got = await fillDescriptions(loadCompanies(), { log });
      if (got) {
        [nOpen, nPass] = apply(flt);
        log(`  ${got} descriptions fetched; ${nPass} pass after the years/description rules`);
      }
    }
    Object.assign(out, { open_jobs: nOpen, passing: nPass });
    log(`[4/4] Jev scoring${dryRun ? " (dry run, nothing sent)" : ""}...`);
    const s = await scoreRun(prof, { limit, dryRun, log });
    log(`  ${s.pending} need a score; sending ${s.will_send} (~$${s.est_usd.toFixed(4)}); $${s.left_today_usd.toFixed(4)} of $${s.cap_usd.toFixed(2)} left today`);
    out.jev = s;
    out.new_to_review = get(`SELECT count(*) AS n FROM jobs WHERE status='open' AND f_pass=1 AND mark IS NULL AND score>=:m`,
      { m: prof.min_score }).n;
    out.seconds = Math.round((Date.now() - t0) / 1000);
    if (!dryRun) sql("INSERT INTO runs (started, finished, summary) VALUES (:s,:f,:j)", { s: out.started, f: now(), j: JSON.stringify(out) });
  } finally {
    release();
  }
  return out;
}
