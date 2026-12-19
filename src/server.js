// Local web UI on 127.0.0.1. Built-in http only. Runs a pipeline run in the background when asked.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { jobDict, mark, openUrl, queryJobs, STATUS_SQL, statusDict } from "./cli.js";
import { ConfigError } from "./config.js";
import { get } from "./db.js";
import { WEB } from "./paths.js";
import { Locked, runPipeline } from "./pipeline.js";

const RUN = { running: false, log: [], result: null, error: null };

function startRun(dryRun) {
  if (RUN.running) return false;
  Object.assign(RUN, { running: true, log: [], result: null, error: null });
  runPipeline({ dryRun, log: (s) => RUN.log.push(s) })
    .then((r) => { RUN.result = r; })
    .catch((e) => { RUN.error = e instanceof Locked || e instanceof ConfigError ? e.message : `${e.name}: ${e.message}`; if (!(e instanceof Locked || e instanceof ConfigError)) console.error(e); })
    .finally(() => { RUN.running = false; });
  return true;
}
const snapshot = () => ({ running: RUN.running, log: RUN.log.slice(-300), result: RUN.result, error: RUN.error });

function send(res, code, body, type = "application/json") {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(data);
}

async function readBody(req) {
  let s = "";
  for await (const chunk of req) { s += chunk; if (s.length > 1e6) break; }
  try { return JSON.parse(s || "{}"); } catch { return {}; }
}

async function handle(req, res) {
  const u = new URL(req.url, "http://localhost");
  const q = Object.fromEntries(u.searchParams);
  if (req.method === "GET") {
    if (u.pathname === "/") return send(res, 200, readFileSync(join(WEB, "index.html")), "text/html; charset=utf-8");
    if (u.pathname === "/api/jobs") {
      const status = q.status || "new";
      if (!STATUS_SQL[status]) return send(res, 400, { error: "bad status" });
      const { rows, total } = queryJobs({ status, minScore: q.min_score ? Number(q.min_score) : null, search: q.search || null, limit: Number(q.limit || 200) });
      return send(res, 200, { total, jobs: rows.map((r) => jobDict(r)) });
    }
    if (u.pathname.startsWith("/api/job/")) {
      const r = get("SELECT * FROM jobs WHERE id=:id", { id: Number(u.pathname.split("/").pop()) });
      return r ? send(res, 200, jobDict(r, true)) : send(res, 404, { error: "not found" });
    }
    if (u.pathname === "/api/status") return send(res, 200, { ...statusDict(), run: snapshot() });
    if (u.pathname === "/api/run") return send(res, 200, snapshot());
    return send(res, 404, { error: "not found" });
  }
  if (req.method === "POST") {
    // Only same-origin requests: stops other websites from poking the local API.
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: "cross-origin request refused" });
    const b = await readBody(req);
    if (u.pathname === "/api/mark") {
      if (!["applied", "hidden", "new"].includes(b.mark)) return send(res, 400, { error: "mark must be applied|hidden|new" });
      const ids = (b.ids || []).map(Number).filter(Number.isFinite);
      return send(res, 200, { ok: true, n: mark(ids, b.mark, "note" in b ? b.note : undefined) });
    }
    if (u.pathname === "/api/run") {
      return startRun(Boolean(b.dry_run)) ? send(res, 202, { started: true }) : send(res, 409, { error: "a run is already in progress" });
    }
  }
  return send(res, 404, { error: "not found" });
}

export function serve(port = 8780, openBrowser = true) {
  const srv = createServer((req, res) => handle(req, res).catch((e) => send(res, 500, { error: `${e.name}: ${e.message}` })));
  srv.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `port ${port} is busy: try ./scout serve --port ${port + 1}` : e.message); process.exit(1); });
  srv.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`jobscout-lite UI on ${url}  (Ctrl+C to stop)`);
    if (openBrowser) openUrl(url);
  });
}
