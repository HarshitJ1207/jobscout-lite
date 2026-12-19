// Client for TypeSafe's Jev decision model (POST /v1/systemone) with a SQLite answer cache and a daily spend cap.
//
// Request: {model, state, questions: {name: {type: noul|choice|score, instructions, criteria}}}.
// Every request is checked against the `spend` ledger BEFORE it is sent; identical (questions, state) pairs are
// answered from jev_cache for free. The API key is never printed.
import { createHash } from "node:crypto";
import { get, now, run } from "./db.js";
import { loadEnv } from "./paths.js";
import { sleep } from "./adapters/common.js";

const API_URL = "https://api.typesafe.ai/v1/systemone";
export const PRICE_PER_M_INPUT = 0.042; // USD per million input tokens
const CHARS_PER_TOKEN = 3.5; // conservative: measured ~4 chars/token on job postings
const RETRY = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529]);

export class JevError extends Error {
  constructor(msg, status = null) { super(msg); this.status = status; }
}
export class BudgetExceeded extends JevError {}

/** JSON with sorted keys, so equal objects hash equally. */
export function canonical(x) {
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (x && typeof x === "object") return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(",")}}`;
  return JSON.stringify(x);
}
export const sha = (s) => createHash("sha256").update(s).digest("hex");
export const estimateTokens = (body) => Math.floor(canonical(body).length / CHARS_PER_TOKEN) + 1;
export const cost = (inTok) => (inTok * PRICE_PER_M_INPUT) / 1e6;

// ---------------------------------------------------------------- spend ledger (local date)

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export const spentToday = () => get("SELECT coalesce(sum(usd),0) AS u FROM spend WHERE day=:d AND provider='jev'", { d: today() }).u;
function record(inTok, outTok) {
  run(`INSERT INTO spend (day, provider, input_tokens, output_tokens, usd) VALUES (:d,'jev',:i,:o,:u)
       ON CONFLICT(day, provider) DO UPDATE SET input_tokens=input_tokens+excluded.input_tokens,
       output_tokens=output_tokens+excluded.output_tokens, usd=usd+excluded.usd`,
  { d: today(), i: inTok, o: outTok, u: cost(inTok) });
}

// ---------------------------------------------------------------- client

export class JevClient {
  constructor({ dailyCap, model = "jev-latest", apiKey, log = (s) => process.stderr.write(s + "\n") } = {}) {
    if (apiKey == null) { loadEnv(); apiKey = process.env.TYPESAFE_API_KEY; }
    apiKey = (apiKey || "").trim();
    if (!apiKey) throw new JevError("TYPESAFE_API_KEY not set (put it in .env)");
    if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new JevError(`TYPESAFE_API_KEY is malformed (${apiKey.length} chars, value not shown)`);
    this.key = apiKey;
    this.model = model;
    this.cap = dailyCap;
    this.log = log;
    this.reserved = 0;
    this.budgetHit = false;
    this.gateUntil = 0; // pause for all workers after a 429
    this.stats = { calls: 0, cacheHits: 0, inTok: 0, outTok: 0, retries: 0, rateLimited: 0, errors: 0, refused: 0 };
  }

  reserve(body) {
    const usd = cost(estimateTokens(body));
    if (this.budgetHit) throw new BudgetExceeded("Jev daily budget reached earlier in this run");
    const left = this.cap - spentToday() - this.reserved;
    if (usd > left) {
      this.budgetHit = true;
      this.stats.refused++;
      throw new BudgetExceeded(`Jev daily budget: request needs ~$${usd.toFixed(6)}, $${Math.max(0, left).toFixed(6)} left of $${this.cap}`);
    }
    this.reserved += usd;
    return usd;
  }

  async post(body, billed) {
    let last = "";
    for (let attempt = 0; attempt <= 6; attempt++) {
      const wait = this.gateUntil - Date.now();
      if (wait > 0) await sleep(wait);
      let res;
      try {
        res = await fetch(API_URL, {
          method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(90_000),
          headers: { Authorization: `Bearer ${this.key}`, "Content-Type": "application/json", "User-Agent": "jobscout-lite/0.1" },
        });
      } catch (e) {
        last = `${e.name}: ${String(e.message).slice(0, 150)}`;
        if (e.name === "TimeoutError") billed.n++; // the server may have done (and billed) the work
      }
      if (res) {
        const text = await res.text();
        if (res.ok) {
          try { return JSON.parse(text); } catch { last = "invalid JSON in 200 response"; billed.n++; }
        } else if (RETRY.has(res.status) || res.status >= 500) {
          last = `HTTP ${res.status}: ${text.slice(0, 200)}`;
          if (res.status === 429 || res.status === 529) {
            this.stats.rateLimited++;
            const ra = Number(res.headers.get("retry-after"));
            this.gateUntil = Math.max(this.gateUntil, Date.now() + (ra > 0 ? ra * 1000 : 2000 * 2 ** attempt));
          }
        } else {
          this.stats.errors++;
          const hint = [401, 403].includes(res.status) ? " (check TYPESAFE_API_KEY)" : "";
          throw new JevError(`Jev HTTP ${res.status}${hint}: ${text.slice(0, 500)}`, res.status);
        }
      }
      if (attempt < 6) {
        this.stats.retries++;
        await sleep(Math.random() * Math.min(60_000, 1000 * 2 ** attempt)); // full jitter
      }
    }
    this.stats.errors++;
    throw new JevError(`Jev request failed after 7 attempts: ${last}`);
  }

  /** Ask `questions` about `state`. Returns {answers, usage, cached}. */
  async decide(state, questions) {
    const key = sha(canonical(questions) + this.model + canonical(state));
    const hit = get("SELECT response FROM jev_cache WHERE key=:k", { k: key });
    if (hit) { this.stats.cacheHits++; return { ...JSON.parse(hit.response), cached: true }; }
    const body = { model: this.model, state, questions };
    const reserved = this.reserve(body);
    const billed = { n: 0 };
    let resp = null;
    try {
      resp = await this.post(body, billed);
    } finally {
      this.reserved -= reserved;
      const u = resp?.usage || {};
      const inTok = (u.input_tokens || 0) + estimateTokens(body) * billed.n; // never under-record spend
      if (resp || billed.n) record(inTok, u.output_tokens || 0);
    }
    if (!resp?.answers) throw new JevError(`unexpected Jev response: ${JSON.stringify(resp).slice(0, 300)}`);
    this.stats.calls++;
    this.stats.inTok += resp.usage?.input_tokens || 0;
    this.stats.outTok += resp.usage?.output_tokens || 0;
    run("INSERT OR REPLACE INTO jev_cache (key, response, input_tokens, created_at) VALUES (:k,:r,:t,:c)",
      { k: key, r: JSON.stringify(resp), t: resp.usage?.input_tokens ?? null, c: now() });
    return { ...resp, cached: false };
  }

  /** items: [{id, state}]. Returns Map id -> response | JevError. Stops sending on a 401/403. */
  async decideMany(items, questions, workers = 8) {
    const out = new Map();
    const groups = new Map(); // identical states (duplicate postings) cost one call
    for (const it of items) {
      const k = canonical(it.state);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
    const queue = [...groups.values()];
    let i = 0, done = 0, logged = 0, fatal = null;
    const t0 = Date.now();
    const worker = async () => {
      while (i < queue.length && !fatal) {
        const group = queue[i++];
        let r;
        try {
          r = await this.decide(group[0].state, questions);
        } catch (e) {
          r = e instanceof JevError ? e : new JevError(`unexpected error: ${e.message}`);
          if ([401, 403].includes(r.status)) fatal = r;
        }
        for (const it of group) out.set(it.id, r);
        done += group.length;
        if (done - logged >= 50 || done === items.length) {
          logged = done;
          const s = this.stats;
          this.log(`  [jev] ${done}/${items.length}  api=${s.calls} cached=${s.cacheHits} in_tok=${s.inTok.toLocaleString()} 429s=${s.rateLimited} ${(done / ((Date.now() - t0) / 1000 || 1)).toFixed(1)}/s`);
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, worker));
    if (fatal) throw fatal;
    return out;
  }

  summary() {
    const s = this.stats;
    return `jev: ${s.calls} API calls, ${s.cacheHits} cache hits, ${s.inTok.toLocaleString()} input tokens (~$${cost(s.inTok).toFixed(4)}), ` +
      `${s.retries} retries, ${s.rateLimited} rate-limited, ${s.errors} errors, ${s.refused} budget-refused; ` +
      `today $${spentToday().toFixed(5)} of $${this.cap} cap`;
  }
}
