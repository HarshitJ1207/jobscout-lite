// File locations and the tiny .env loader.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const ME = join(ROOT, "me");               // the user's own files (gitignored)
export const DATA = join(ROOT, "data");           // database + run lock (gitignored)
export const EXAMPLES = join(ROOT, "examples");
export const DB = join(DATA, "jobs.db");
export const LOCK = join(DATA, "run.lock");
export const ENV_FILE = join(ROOT, ".env");
export const PROFILE = join(ME, "profile.yaml");
export const FILTERS = join(ME, "filters.yaml");
export const DEFAULT_COMPANIES = join(ROOT, "companies.yaml");
export const MY_COMPANIES = join(ME, "companies.yaml");
export const WEB = join(ROOT, "src", "web");

/** KEY=VALUE lines, optional `export`, quotes, # comments. Never overrides real env vars. */
export function loadEnv(path = ENV_FILE) {
  let text;
  try { text = readFileSync(path, "utf8"); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith("#")) continue;
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && v[0] === v.at(-1) && `"'`.includes(v[0])) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "");
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
