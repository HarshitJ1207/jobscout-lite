// Command line. Every command is non-interactive; list/show/status take --json for scripts and Claude.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as companies from "./companies.js";
import { ConfigError, loadCompanies, loadFilters, loadProfile } from "./config.js";
import { all, get, now, run, tx } from "./db.js";
import { sample } from "./filters.js";
import { spentToday } from "./jev.js";
import * as P from "./paths.js";
import { Locked, runPipeline } from "./pipeline.js";
import { brief } from "./score.js";

const HELP = `scout: fetch jobs -> filter -> Jev -> review.

  ./scout init                               create me/ files + .env from the examples
  ./scout check                              validate profile, filters, companies, API key
  ./scout run [--dry-run] [--limit N] [--skip-fetch] [--only "A,B"] [--json]
  ./scout jobs [--status new|unscored|passing|applied|hidden|all] [--limit N] [--min-score S]
               [--search Q] [--company C] [--json]
  ./scout show ID [--json]
  ./scout mark ID [ID...] applied|hidden|new [--note TEXT]    hidden = not interested, new = undo
  ./scout open ID [--print-only]
  ./scout test-filter [--sample N] [--seed S] [--json]        free: random passes/rejects with reasons
  ./scout companies list|add|remove|enable|test [NAME] [URL] [--ats A --slug S] [--force] [--json]
  ./scout status [--json]
  ./scout serve [--port 8780] [--no-browser]                  local web UI on 127.0.0.1
`;

const out = (x) => console.log(JSON.stringify(x, null, 2));
const keySet = () => { P.loadEnv(); return Boolean((process.env.TYPESAFE_API_KEY || "").trim()); };
const cut = (s, n) => { s = String(s ?? "").replace(/\n/g, " ").trim(); return s.length <= n ? s : s.slice(0, n - 1) + "…"; };
const pad = (s, n) => cut(s, n).padEnd(n);
const parseAnswers = (r) => (r.answers ? JSON.parse(r.answers) : null);
// Table column labels for Jev's level / location choices.
const SHORT = { right_level: "right", stretch: "stretch", too_junior: "junior", too_senior: "senior",
  fits: "fits", unclear: "unclear", does_not_fit: "no" };

export function jobDict(r, full = false) {
  const ans = parseAnswers(r);
  const d = { id: r.id, score: r.score, company: r.company, title: r.title, location: r.location, remote: Boolean(r.remote),
    url: r.url, posted_at: r.posted_at, first_seen: r.first_seen, mark: r.mark, note: r.note, jev: brief(ans),
    filter: r.f_reason, status: r.status };
  // Drop each answer's `legend` (the question's scale text, the same for every job): it only costs tokens.
  const lean = ans && Object.fromEntries(Object.entries(ans).map(([k, { legend, ...v }]) => [k, v]));
  if (full) Object.assign(d, { description: r.description, jev_answers: lean });
  return d;
}

export const STATUS_SQL = {
  new: "status='open' AND f_pass=1 AND mark IS NULL AND score IS NOT NULL AND score>=:min",
  unscored: "status='open' AND f_pass=1 AND mark IS NULL AND score IS NULL",
  passing: "status='open' AND f_pass=1",
  applied: "mark='applied'",
  hidden: "mark='hidden'",
  all: "1=1",
};

function profileMin() {
  try { return loadProfile().min_score; } catch { return 0; }
}

export function queryJobs({ status = "new", minScore = null, search = null, company = null, limit = 30 } = {}) {
  const where = [STATUS_SQL[status]];
  const p = { limit };
  if (status === "new") p.min = minScore ?? profileMin();
  if (search) { where.push("(title LIKE :q OR company LIKE :q OR location LIKE :q)"); p.q = `%${search}%`; }
  if (company) { where.push("company LIKE :co"); p.co = `%${company}%`; }
  const order = ["applied", "hidden"].includes(status) ? "marked_at DESC" : "score DESC NULLS LAST, first_seen DESC";
  const w = where.join(" AND ");
  const rows = all(`SELECT * FROM jobs WHERE ${w} ORDER BY ${order} LIMIT :limit`, p);
  const total = get(`SELECT count(*) AS n FROM jobs WHERE ${w}`, p).n;
  return { rows, total };
}

export function statusDict() {
  let cap = 0.25, min = 0, profileError = null;
  try { const pr = loadProfile(); cap = pr.daily_usd_cap; min = pr.min_score; } catch (e) { profileError = e.message; }
  const n = (sql, p = {}) => get(sql, p).n;
  const last = get("SELECT summary FROM runs ORDER BY id DESC LIMIT 1");
  return {
    profile_error: profileError,
    jobs_open: n("SELECT count(*) AS n FROM jobs WHERE status='open'"),
    passing_filter: n("SELECT count(*) AS n FROM jobs WHERE status='open' AND f_pass=1"),
    scored: n("SELECT count(*) AS n FROM jobs WHERE status='open' AND f_pass=1 AND score IS NOT NULL"),
    to_review: n("SELECT count(*) AS n FROM jobs WHERE status='open' AND f_pass=1 AND mark IS NULL AND score>=:m", { m: min }),
    unscored: n("SELECT count(*) AS n FROM jobs WHERE status='open' AND f_pass=1 AND mark IS NULL AND score IS NULL"),
    applied: n("SELECT count(*) AS n FROM jobs WHERE mark='applied'"),
    hidden: n("SELECT count(*) AS n FROM jobs WHERE mark='hidden'"),
    jev_spent_today_usd: Math.round(spentToday() * 1e4) / 1e4,
    jev_cap_usd: cap,
    last_run: last ? JSON.parse(last.summary) : null,
    fetch_errors_last_run: all(`SELECT company, ats, error, started FROM fetch_log f WHERE started=(SELECT max(started)
      FROM fetch_log g WHERE g.company=f.company) AND error IS NOT NULL ORDER BY company`),
  };
}

export function mark(ids, m, note) {
  const val = m === "new" ? null : m;
  let n = 0;
  tx(() => {
    for (const id of ids) {
      const r = run("UPDATE jobs SET mark=:m, marked_at=:t WHERE id=:id", { m: val, t: val ? now() : null, id });
      if (note !== undefined) run("UPDATE jobs SET note=:n WHERE id=:id", { n: note || null, id });
      n += Number(r.changes);
    }
  });
  return n;
}

// ---------------------------------------------------------------- commands

const commands = {
  init() {
    mkdirSync(P.ME, { recursive: true });
    for (const f of ["profile.yaml", "filters.yaml"]) {
      const dst = join(P.ME, f);
      if (existsSync(dst)) console.log(`  me/${f} exists, left as is`);
      else { copyFileSync(join(P.EXAMPLES, f), dst); console.log(`  created me/${f} from examples/${f} (edit it, or run the setup-profile skill)`); }
    }
    if (!existsSync(P.ENV_FILE)) {
      writeFileSync(P.ENV_FILE, "# Jev (TypeSafe) API key\nTYPESAFE_API_KEY=\n");
      console.log("  created .env: put your Jev key after TYPESAFE_API_KEY=");
    }
    console.log("\nNext: fill me/profile.yaml + me/filters.yaml, then `./scout check`, then `./scout run --dry-run`.");
  },

  check() {
    let ok = true;
    for (const [label, fn] of [["profile.yaml", loadProfile], ["filters.yaml", loadFilters]]) {
      try { fn(); console.log(`  ok   me/${label}`); } catch (e) { if (!(e instanceof ConfigError)) throw e; ok = false; console.log(`  FAIL ${e.message}`); }
    }
    try {
      const on = loadCompanies().length, allc = loadCompanies({ includeDisabled: true }).length;
      console.log(`  ok   companies: ${on} enabled (${allc - on} disabled)`);
    } catch (e) { if (!(e instanceof ConfigError)) throw e; ok = false; console.log(`  FAIL ${e.message}`); }
    P.loadEnv();
    if ((process.env.TYPESAFE_API_KEY || "").trim()) console.log("  ok   TYPESAFE_API_KEY is set (value not shown)");
    else { ok = false; console.log("  FAIL TYPESAFE_API_KEY missing: add it to .env"); }
    return ok ? 0 : 1;
  },

  async run(a) {
    let res;
    try {
      res = await runPipeline({ skipFetch: a["skip-fetch"], only: a.only, dryRun: a["dry-run"], limit: a.limit ? Number(a.limit) : null });
    } catch (e) {
      if (e instanceof Locked) { console.log(`error: ${e.message}`); return 3; }
      throw e;
    }
    console.log();
    const j = res.jev;
    if (a["dry-run"] && !keySet()) j.warning = "TYPESAFE_API_KEY is not set: a real run would fetch and filter but score nothing. Add it to .env.";
    if (a.json) { out(res); return j.error ? 1 : 0; }
    if (a["dry-run"]) {
      console.log(`Dry run: ${res.passing} jobs pass the filter, ${j.pending} need Jev, would send ${j.will_send} for ~$${j.est_usd.toFixed(4)} (left today $${j.left_today_usd.toFixed(4)}).`);
      console.log("Run without --dry-run to score. Too many? Tighten me/filters.yaml and check with ./scout test-filter.");
      if (j.warning) console.log(`WARNING: ${j.warning}`);
      return 0;
    }
    if (j.error) console.log(`ERROR: Jev not run: ${j.error}`);
    console.log(`Done in ${res.seconds}s: ${res.new_jobs ?? 0} new jobs fetched, ${res.passing} pass the filter, ${j.scored ?? 0} scored by Jev, ${res.new_to_review} to review.`);
    if (j.budget_refused) console.log(`  ${j.budget_refused} jobs not scored: daily Jev cap reached. They get scored on the next run.`);
    if (res.fetch_errors?.length) console.log(`  ${res.fetch_errors.length} companies failed to fetch (see ./scout status)`);
    console.log("Next: ./scout jobs");
    return j.error ? 1 : 0; // e.g. missing/bad API key: fetched and filtered, but nothing was scored
  },

  jobs(a) {
    if (!STATUS_SQL[a.status]) { console.log(`error: --status must be one of ${Object.keys(STATUS_SQL).join(", ")}`); return 2; }
    const { rows, total } = queryJobs({ status: a.status, minScore: a["min-score"] != null ? Number(a["min-score"]) : null,
      search: a.search, company: a.company, limit: Number(a.limit) });
    if (a.json) return out({ total, shown: rows.length, jobs: rows.map((r) => jobDict(r)) });
    if (!rows.length) { console.log(`No jobs with status '${a.status}'.${a.status === "new" ? " Run ./scout run first." : ""}`); return 0; }
    const tw = Math.max(24, Math.min(60, (process.stdout.columns || 120) - 70));
    console.log(`${"id".padStart(5)} ${"score".padStart(5)}  ${pad("company", 16)} ${pad("title", tw)} ${pad("location", 22)} fit/lvl/loc`);
    for (const r of rows) {
      const b = brief(parseAnswers(r));
      const jev = r.answers ? `${b.fit}/${SHORT[b.level] ?? b.level ?? "-"}/${SHORT[b.location] ?? b.location ?? "-"}` : "-";
      const m = r.mark && !["applied", "hidden"].includes(a.status) ? ` [${r.mark}]` : "";
      console.log(`${String(r.id).padStart(5)} ${(r.score == null ? "-" : Math.round(r.score)).toString().padStart(5)}  ${pad(r.company, 16)} ${pad(r.title + m, tw)} ${pad(r.location, 22)} ${jev}`);
    }
    if (total > rows.length) console.log(`... ${total - rows.length} more (--limit ${total})`);
  },

  show(a) {
    const r = get("SELECT * FROM jobs WHERE id=:id", { id: Number(a._[0]) });
    if (!r) { console.log(`error: no job with id ${a._[0]}`); return 1; }
    const d = jobDict(r, true);
    if (a.json) return out({ ...d, description: cut(d.description, 6000) });
    console.log(`#${d.id}  ${d.title}  @ ${d.company}`);
    console.log(`  ${d.location}${d.remote ? "  (remote)" : ""}   posted ${d.posted_at || "?"}   status ${d.status}${d.mark ? "   marked " + d.mark : ""}`);
    console.log(`  ${d.url}`);
    console.log(`  filter: ${r.f_pass ? "pass" : "reject"} (${d.filter})`);
    if (d.jev_answers) {
      const b = d.jev;
      console.log(`  score ${Math.round(d.score)}/100   fit ${b.fit}/4   stack ${b.stack}/4   level ${b.level}   location ${b.location}   years asked ${b.years}   red flag ${b.red_flag}`);
    } else console.log("  not scored yet");
    if (d.note) console.log(`  note: ${d.note}`);
    console.log(d.description ? "\n" + cut(d.description, 2500) : "\n(no description in the feed)");
  },

  mark(a) {
    const m = a._.at(-1);
    const ids = a._.slice(0, -1).map(Number);
    if (!["applied", "hidden", "new"].includes(m) || !ids.length || ids.some(isNaN)) {
      console.log("usage: ./scout mark ID [ID...] applied|hidden|new [--note TEXT]");
      return 2;
    }
    const n = mark(ids, m, a.note);
    console.log(`marked ${n} job(s) ${m}`);
    return n === ids.length ? 0 : 1;
  },

  open(a) {
    const r = get("SELECT url FROM jobs WHERE id=:id", { id: Number(a._[0]) });
    if (!r) { console.log(`error: no job with id ${a._[0]}`); return 1; }
    console.log(r.url);
    if (!a["print-only"]) openUrl(r.url);
  },

  "test-filter"(a) {
    const res = sample(loadFilters(), Number(a.sample), a.seed != null ? Number(a.seed) : null);
    if (a.json) return out(res);
    if (!res.open) { console.log("No jobs in the database yet. Run `./scout run --dry-run` once to fetch (it spends nothing)."); return 0; }
    console.log(`${res.open} open jobs: ${res.pass} pass, ${res.reject} rejected.\n\nTop reject reasons:`);
    for (const [k, v] of Object.entries(res.reject_reasons)) console.log(`  ${String(v).padStart(6)}  ${k}`);
    const line = (x) => console.log(`  ${String(x.id).padStart(6)}  ${pad(x.company, 16)} ${pad(x.title, 55)} ${pad(x.location, 25)} ${x.reason}`);
    console.log(`\nRandom passes (${res.passes.length}): do these look worth a Jev call?`);
    res.passes.forEach(line);
    console.log(`\nRandom rejects that matched a title include term (${res.rejects_title_ok.length}): any you wanted?`);
    res.rejects_title_ok.forEach(line);
  },

  async companies(a) {
    const [action, name, url] = a._;
    if (!["list", "add", "remove", "enable", "test"].includes(action)) { console.log("usage: ./scout companies list|add|remove|enable|test [NAME] [URL]"); return 2; }
    if (action !== "list" && !name) { console.log(`usage: ./scout companies ${action} NAME`); return 2; }
    if (action === "list") {
      const last = new Map(all(`SELECT company, n_jobs, error, max(started) AS started FROM fetch_log GROUP BY company`).map((r) => [r.company, r]));
      const rows = loadCompanies({ includeDisabled: true }).sort((x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: "base" }))
        .map((c) => ({ name: c.name, ats: c.ats, slug: c.slug, enabled: c.enabled, source: c.source,
          last_jobs: last.get(c.name)?.n_jobs ?? null, last_error: last.get(c.name)?.error ?? null }));
      if (a.json) return out(rows);
      for (const r of rows) {
        const l = r.last_jobs == null && !r.last_error ? "" : r.last_error ? `ERROR ${cut(r.last_error, 50)}` : `${r.last_jobs} jobs`;
        console.log(`  ${r.enabled ? "on " : "off"} ${pad(r.name, 26)} ${pad(r.ats, 15)} ${pad(r.slug, 30)} ${l}`);
      }
      console.log(`\n${rows.filter((r) => r.enabled).length} enabled of ${rows.length}`);
      return 0;
    }
    if (action === "add") {
      const have = loadCompanies({ includeDisabled: true }).find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (have && !a.force) {
        console.log(have.enabled ? `${have.name} is already tracked (${have.ats}:${have.slug}). Use --force with --ats/--slug to replace its feed.`
          : `${have.name} is in the list but off. Turn it on: ./scout companies enable "${have.name}"`);
        return 1;
      }
      let found = a.ats && a.slug ? [a.ats, a.slug] : null;
      if (!found) { console.log(`detecting the job feed for ${name}...`); found = await companies.detect(name, url); }
      if (!found) {
        console.log("Could not find a public job feed. Give the careers page URL (a boards.greenhouse.io, jobs.lever.co or " +
          `jobs.ashbyhq.com link), or --ats and --slug. Supported ats: ${Object.keys((await import("./adapters/index.js")).ADAPTERS).sort().join(", ")}`);
        return 1;
      }
      const [ats, slug] = found;
      let n, samples;
      try { [n, samples] = await companies.test(name, ats, slug); } catch (e) { console.log(`Found ${ats}:${slug} but fetching failed: ${cut(e.message, 150)}`); return 1; }
      if (n === 0 && !a.force) { console.log(`${ats}:${slug} answers but has 0 open jobs. Probably the wrong slug. Use --force to add anyway.`); return 1; }
      console.log(`${name}: ${ats}:${slug}, ${n} open jobs, e.g.:`);
      samples.slice(0, 5).forEach((s) => console.log(`   - ${s}`));
      companies.add(name, ats, slug, a.notes);
      console.log(`Added to me/companies.yaml. Fetch it now: ./scout run --only "${name}"`);
      return 0;
    }
    if (action === "remove" || action === "enable") {
      const n = companies.setEnabled(name, action === "enable");
      if (!n) { console.log(`error: no company named ${JSON.stringify(name)} (see ./scout companies list)`); return 1; }
      console.log(`${n}: ${action === "enable" ? "enabled" : "removed"}`);
      return 0;
    }
    const c = loadCompanies({ includeDisabled: true }).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c) { console.log(`error: no company named ${JSON.stringify(name)}`); return 1; }
    try {
      const [n, samples] = await companies.test(c.name, c.ats, c.slug);
      console.log(`${c.name} (${c.ats}:${c.slug}): ${n} open jobs`);
      samples.forEach((s) => console.log(`   - ${s}`));
    } catch (e) { console.log(`${c.name}: FAILED ${cut(e.message, 200)}`); return 1; }
  },

  status(a) {
    const s = statusDict();
    if (a.json) return out(s);
    if (s.profile_error) console.log(`profile: ${s.profile_error}`);
    const lr = s.last_run;
    console.log(lr ? `last run:     ${lr.started.slice(0, 16).replace("T", " ")} UTC (${lr.seconds}s)` : "last run:     never");
    console.log(`jobs:         ${s.jobs_open} open, ${s.passing_filter} pass the filter, ${s.scored} scored`);
    console.log(`to review:    ${s.to_review}   (unscored ${s.unscored}, applied ${s.applied}, hidden ${s.hidden})`);
    console.log(`jev today:    $${s.jev_spent_today_usd.toFixed(4)} of $${s.jev_cap_usd.toFixed(2)}`);
    if (s.fetch_errors_last_run.length) {
      console.log(`fetch errors: ${s.fetch_errors_last_run.length}`);
      for (const e of s.fetch_errors_last_run) console.log(`  ${e.company} (${e.ats}): ${cut(e.error, 90)}`);
    }
  },

  async serve(a) {
    const { serve } = await import("./server.js");
    serve(Number(a.port), !a["no-browser"]);
    return new Promise(() => {}); // run until Ctrl+C
  },
};

export function openUrl(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try { spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch { /* no browser */ }
}

const OPTIONS = {
  json: { type: "boolean" }, "dry-run": { type: "boolean" }, "skip-fetch": { type: "boolean" }, force: { type: "boolean" },
  "print-only": { type: "boolean" }, "no-browser": { type: "boolean" }, help: { type: "boolean", short: "h" },
  limit: { type: "string" }, only: { type: "string" }, status: { type: "string" }, "min-score": { type: "string" },
  search: { type: "string" }, company: { type: "string" }, note: { type: "string" }, sample: { type: "string" },
  seed: { type: "string" }, ats: { type: "string" }, slug: { type: "string" }, notes: { type: "string" }, port: { type: "string" },
};
const DEFAULTS = { jobs: { status: "new", limit: "30" }, "test-filter": { sample: "20" }, serve: { port: "8780" } };

export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") { console.log(HELP); return 0; }
  if (!commands[cmd]) { console.log(`unknown command: ${cmd}\n\n${HELP}`); return 2; }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) { console.log(`error: ${e.message}`); return 2; }
  if (parsed.values.help) { console.log(HELP); return 0; }
  const a = { ...DEFAULTS[cmd], ...parsed.values, _: parsed.positionals };
  try {
    return (await commands[cmd](a)) ?? 0;
  } catch (e) {
    if (e instanceof ConfigError) { console.log(`config error: ${e.message}`); return 2; }
    throw e;
  }
}
