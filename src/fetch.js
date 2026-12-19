// Fetch open jobs from each company's public career feed and store them.
// Read-only requests to public job-board APIs, paced per host (adapters/common.js). A bot challenge stops that
// company for the run; it is never worked around. Jobs missing from a complete listing are marked closed.
// Descriptions a feed doesn't include in its listing are fetched later, only for jobs that pass the filter.
import { ADAPTERS, Blocked, DETAILS, SEQUENTIAL } from "./adapters/index.js";
import { inferGeo } from "./adapters/geo.js";
import { all, get, now, run, tx } from "./db.js";

/** Upsert one company's jobs. Never touches the user's mark. Returns [new, closed]. */
export function store(company, ats, jobs, runTs, closeMissing) {
  return tx(() => {
    const existing = new Set(all("SELECT job_id FROM jobs WHERE company=:c AND ats=:a", { c: company, a: ats }).map((r) => r.job_id));
    let added = 0;
    for (const j of jobs) {
      const p = { ...j, company, ats, ts: runTs };
      if (existing.has(j.job_id)) {
        run(`UPDATE jobs SET title=:title, url=:url, posted_at=coalesce(:posted_at, posted_at),
               department=coalesce(:department, department),
               location=CASE WHEN :keep_loc AND coalesce(location,'')<>'' THEN location ELSE :location END,
               country=CASE WHEN :keep_loc AND coalesce(location,'')<>'' THEN country ELSE :country END,
               countries=CASE WHEN :keep_loc AND coalesce(location,'')<>'' THEN countries ELSE :countries END,
               remote=max(coalesce(remote,0), :remote),
               description=CASE WHEN :description<>'' THEN :description ELSE description END,
               last_seen=:ts, status='open'
             WHERE company=:company AND ats=:ats AND job_id=:job_id`, p);
      } else {
        added++;
        existing.add(j.job_id);
        delete p.keep_loc;
        run(`INSERT INTO jobs (company, ats, job_id, title, location, country, countries, remote, department, url,
               posted_at, description, first_seen, last_seen, status)
             VALUES (:company,:ats,:job_id,:title,:location,:country,:countries,:remote,:department,:url,
               :posted_at,:description,:ts,:ts,'open')`, p);
      }
    }
    let closed = 0;
    if (closeMissing) {
      closed = Number(run("UPDATE jobs SET status='closed' WHERE company=:c AND ats=:a AND status='open' AND last_seen<:ts",
        { c: company, a: ats, ts: runTs }).changes);
    }
    return [added, closed];
  });
}

const pad = (s, n) => String(s).slice(0, n).padEnd(n);

export async function fetchOne(c, runTs, log = console.log) {
  const row = { company: c.name, ats: c.ats, started: now(), ok: 0, n_jobs: 0, n_new: 0, n_closed: 0, error: null };
  try {
    const b = await ADAPTERS[c.ats](c.name, c.slug);
    let close = b.complete;
    const hadOpen = get("SELECT count(*) AS n FROM jobs WHERE company=:c AND ats=:a AND status='open'", { c: c.name, a: c.ats }).n;
    if (close && !b.items.length && hadOpen) close = false; // empty answer for a company that had jobs: likely a glitch
    [row.n_new, row.n_closed] = store(c.name, c.ats, b.items, runTs, close);
    row.n_jobs = b.items.length;
    row.ok = 1;
    log(`  ${pad(c.name, 24)} ${pad(c.ats, 15)} ${String(b.items.length).padStart(5)} open  ${String(row.n_new).padStart(4)} new  ${String(row.n_closed).padStart(3)} closed`);
  } catch (e) {
    if (e instanceof Blocked) {
      row.error = `blocked by bot protection (${e.message})`;
      log(`  ${pad(c.name, 24)} ${pad(c.ats, 15)} BLOCKED (bot protection, skipped this run)`);
    } else {
      row.error = `${e.name}: ${String(e.message).slice(0, 200)}`;
      log(`  ${pad(c.name, 24)} ${pad(c.ats, 15)} ERROR ${row.error.slice(0, 90)}`);
    }
  }
  run(`INSERT INTO fetch_log (company, ats, started, ok, n_jobs, n_new, n_closed, error)
       VALUES (:company,:ats,:started,:ok,:n_jobs,:n_new,:n_closed,:error)`, row);
  return row;
}

/** Up to `workers` companies at a time, except SEQUENTIAL feeds (Workday) which run one at a time at the end.
 *  closeUntracked: close open jobs of companies no longer in the list (full runs only). */
export async function fetchAll(companies, { workers = 8, log = console.log, closeUntracked = true } = {}) {
  const runTs = now();
  const par = companies.filter((c) => !SEQUENTIAL.has(c.ats));
  const seq = companies.filter((c) => SEQUENTIAL.has(c.ats));
  const rows = [];
  let i = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (i < par.length) rows.push(await fetchOne(par[i++], runTs, log));
  }));
  for (const c of seq) {
    const r = await fetchOne(c, runTs, log);
    rows.push(r);
    if (r.error?.startsWith("blocked")) { log(`  skipping remaining ${c.ats} companies this run (bot protection)`); break; }
  }
  if (closeUntracked) {
    const names = new Set(companies.map((c) => c.name));
    tx(() => {
      for (const { company } of all("SELECT DISTINCT company FROM jobs WHERE status='open'")) {
        if (!names.has(company)) run("UPDATE jobs SET status='closed' WHERE company=:c AND status='open'", { c: company });
      }
    });
  }
  return rows;
}

/** Fetch missing descriptions, only for open, unmarked jobs that passed the filter. Returns count filled. */
export async function fillDescriptions(companies, { cap = 400, minutes = 8, log = console.log } = {}) {
  const byName = new Map(companies.map((c) => [c.name, c]));
  const rows = all(`SELECT id, company, ats, job_id, title, url FROM jobs
                    WHERE status='open' AND f_pass=1 AND mark IS NULL AND coalesce(description,'')=''
                    AND coalesce(desc_tries,0)<3 ORDER BY coalesce(posted_at, first_seen) DESC LIMIT :cap`, { cap })
    .filter((r) => DETAILS[r.ats] && byName.has(r.company));
  if (!rows.length) return 0;
  log(`  fetching ${rows.length} missing descriptions...`);
  const deadline = Date.now() + minutes * 60_000;
  const blocked = new Set();
  let i = 0, done = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < rows.length) {
      const r = rows[i++];
      if (Date.now() > deadline || blocked.has(r.ats)) continue;
      let d;
      try {
        d = await DETAILS[r.ats](byName.get(r.company).slug, { job_id: r.job_id, title: r.title, url: r.url });
      } catch (e) {
        if (e instanceof Blocked) { blocked.add(r.ats); continue; }
        d = {};
      }
      const sets = ["desc_tries=coalesce(desc_tries,0)+1"], p = { id: r.id };
      if (d.description) { sets.push("description=:d"); p.d = d.description; done++; }
      if (d.location) {
        const [country, countries] = inferGeo(d.location);
        sets.push("location=:l", "country=:c", "countries=:cs");
        Object.assign(p, { l: d.location, c: country, cs: countries.join("|") || null });
      }
      if ("remote" in d) { sets.push("remote=:r"); p.r = d.remote ? 1 : 0; }
      run(`UPDATE jobs SET ${sets.join(", ")} WHERE id=:id`, p);
    }
  }));
  return done;
}
