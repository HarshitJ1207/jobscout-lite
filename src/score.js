// Jev scoring: one call per job that passed the static filter, under the daily dollar cap.
// The question set is generic: it reads the candidate block (built from profile.yaml), so it works for any field.
// A job is (re)scored when it has no score yet or when what Jev would see changed (profile edit or changed
// posting). Identical states are answered from the local cache for free.
import { all, now, run, tx } from "./db.js";
import { BudgetExceeded, canonical, cost, estimateTokens, JevClient, JevError, sha, spentToday } from "./jev.js";
import { trimDescription } from "./trim.js";

export const QUESTIONS = {
  overall_fit: { type: "score", instructions: "How well the work and level fit this candidate: candidate.target_roles, " +
      "candidate.roles_to_avoid, candidate.years_experience and candidate.skills. Ignore location, visa and pay here.",
    criteria: ["poor: wrong field, or a role the candidate wants to avoid", "weak: mostly off-target or a big level gap",
      "okay: plausible, with clear gaps", "good: target work at a reachable level", "excellent: exactly the target role and level"] },
  level_fit: { type: "choice", instructions: "Compare the job's seniority (title first, then required years) with candidate.years_experience.",
    criteria: { too_junior: "clearly below the candidate (intern, new grad when they have years)",
      right_level: "matches the candidate's years", stretch: "one step above, reachable (e.g. asks 1-2 more years)",
      too_senior: "far above (staff, principal, manager, or many more years)" } },
  stack_match: { type: "score", instructions: "How well the job's main languages, tools and domain match candidate.skills.",
    criteria: ["none: different domain or stack", "little: one or two shared basics", "partial: same area, main tools differ",
      "good: main language or most tools match", "excellent: core tools all match the candidate's strong skills"] },
  location_fit: { type: "choice", instructions: "Can the candidate realistically take this job given candidate.lives_in, " +
      "candidate.location_preference and candidate.needs_visa_sponsorship_abroad? Use the job location, remote rules " +
      "and any visa or relocation lines.",
    criteria: { fits: "in a place the candidate wants, or remote and open to where they live, or abroad with " +
        "visa/relocation support when they want abroad", unclear: "cannot tell from the posting",
      does_not_fit: "onsite somewhere they don't want, remote only for other regions, or needs work authorization they lack" } },
  years_required: { type: "choice", instructions: "Minimum years of experience the posting requires (not preferred). '3+ years' is 2-3.",
    criteria: { not_stated: "no number given", "0-1": "0-1 years or new grad", "2-3": "2-3 years", "4-5": "4-5 years",
      "6-7": "6-7 years", "8+": "8 or more years" } },
  red_flags: { type: "noul", instructions: "Is there a red flag for a full-time hire: contract or temporary, staffing " +
      "agency, commission-only pay, or the role is mostly support/ops when the title says otherwise?" },
};

const LEVEL_VALUE = { right_level: 1, stretch: 0.7, too_junior: 0.5, too_senior: 0.15 };
const LOCATION_VALUE = { fits: 1, unclear: 0.75, does_not_fit: 0.3 };

export function candidate(prof) {
  return { summary: prof.summary, years_experience: Math.floor(prof.years_experience * 2) / 2,
    target_roles: prof.target_roles, roles_to_avoid: prof.avoid_roles, skills: prof.skills, lives_in: prof.lives_in,
    location_preference: prof.location_preference, needs_visa_sponsorship_abroad: prof.needs_visa_sponsorship_abroad };
}

export function buildState(cand, job) {
  const j = { company: job.company, title: job.title, location: job.location || "", remote: Boolean(job.remote),
    description: trimDescription(job.description) || "(none; judge from title, company and location)" };
  if (job.department) j.department = job.department.slice(0, 60);
  return { candidate: cand, job: j };
}

export const stateHash = (state) => sha(canonical(QUESTIONS) + canonical(state)).slice(0, 20);

function expected(ans = {}, values) {
  const p = ans.probabilities;
  if (p && Object.keys(p).length) {
    const tot = Object.values(p).reduce((a, b) => a + b, 0) || 1;
    return Object.entries(p).reduce((s, [k, v]) => s + (values[k] ?? 0) * v, 0) / tot;
  }
  return values[ans.choice] ?? 0;
}

/** 0-100. Mostly overall fit, then stack and level, scaled down by location and red flags. */
export function compute(a) {
  const fit = (a.overall_fit?.score ?? 0) / 4;
  const stack = (a.stack_match?.score ?? 0) / 4;
  const level = expected(a.level_fit, LEVEL_VALUE);
  const loc = expected(a.location_fit, LOCATION_VALUE);
  const red = a.red_flags?.noul ?? 0;
  return Math.round(1000 * (0.6 * fit + 0.2 * stack + 0.2 * level) * loc * (1 - 0.4 * red)) / 10;
}

/** Short human summary of Jev's answers, for the CLI and UI. */
export function brief(a) {
  if (!a) return {};
  const r = (x, d = 1) => Math.round((x ?? 0) * 10 ** d) / 10 ** d;
  return { fit: r(a.overall_fit?.score), stack: r(a.stack_match?.score), level: a.level_fit?.choice ?? null,
    location: a.location_fit?.choice ?? null, years: a.years_required?.choice ?? null, red_flag: r(a.red_flags?.noul, 2) };
}

/** Passing, open, unmarked jobs whose Jev answer is missing or out of date. Newest first. */
export function pending(prof) {
  const cand = candidate(prof);
  const rows = all(`SELECT id, company, title, location, remote, department, description, scored_hash FROM jobs
                    WHERE status='open' AND f_pass=1 AND mark IS NULL ORDER BY coalesce(posted_at, first_seen) DESC`);
  const out = [];
  for (const r of rows) {
    const state = buildState(cand, r);
    const hash = stateHash(state);
    if (r.scored_hash !== hash) out.push({ id: r.id, state, hash, rescore: r.scored_hash != null });
  }
  return out;
}

export async function scoreRun(prof, { limit = null, dryRun = false, log = console.log } = {}) {
  const items = pending(prof);
  const rescore = items.filter((x) => x.rescore).length;
  const left = Math.max(0, prof.daily_usd_cap - spentToday());
  const todo = items.slice(0, Math.min(items.length, limit ?? prof.max_jobs_per_run));
  const estTokens = todo.reduce((s, x) => s + estimateTokens({ model: "jev-latest", state: x.state, questions: QUESTIONS }), 0);
  const est = cost(estTokens);
  const summary = { pending: items.length, rescore, will_send: todo.length, est_tokens: estTokens,
    est_usd: Math.round(est * 1e4) / 1e4, cap_usd: prof.daily_usd_cap, left_today_usd: Math.round(left * 1e4) / 1e4 };
  if (rescore) log(`  note: ${rescore} already-scored jobs changed (profile or posting edited) and will be re-scored`);
  if (dryRun || !todo.length) return summary;
  if (est > left) log(`  budget: ~$${est.toFixed(4)} needed, $${left.toFixed(4)} left today; scoring newest jobs until the cap`);
  let client;
  try {
    client = new JevClient({ dailyCap: prof.daily_usd_cap, log });
  } catch (e) {
    if (e instanceof JevError) return { ...summary, error: e.message };
    throw e;
  }
  const res = await client.decideMany(todo, QUESTIONS);
  const hashes = new Map(todo.map((x) => [x.id, x.hash]));
  let ok = 0, errors = 0, refused = 0;
  tx(() => {
    for (const [id, r] of res) {
      if (r instanceof BudgetExceeded) { refused++; continue; }
      if (r instanceof Error) { errors++; process.stderr.write(`  [jev] job ${id}: ${r.message}\n`); continue; }
      run("UPDATE jobs SET score=:s, answers=:a, scored_hash=:h, scored_at=:t WHERE id=:id",
        { s: compute(r.answers), a: JSON.stringify(r.answers), h: hashes.get(id), t: now(), id });
      ok++;
    }
  });
  log("  " + client.summary());
  return { ...summary, scored: ok, errors, budget_refused: refused, spent_today_usd: Math.round(spentToday() * 1e4) / 1e4 };
}
