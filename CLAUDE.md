# jobscout-lite: notes for Claude

The user runs this job-search tool mostly through you. It fetches open jobs from ~70 companies' public career feeds, keeps the ones that pass a static filter, scores those with the Jev API, and tracks what the user applied to or hid. It never applies, emails or messages anyone.

Pipeline: `companies.yaml` (+ `me/companies.yaml`) → fetch → `me/filters.yaml` → fetch missing descriptions → filter again → Jev (reads `me/profile.yaml`, capped per day) → `data/jobs.db` → `./scout jobs` / web UI.

## Skills (use them)
- `setup-profile`: resume → `me/profile.yaml` + `me/filters.yaml`, then validate and tune. Use it first if `me/` is empty.
- `daily`: run, review new jobs, mark applied / not interested.
- `add-company`: add, remove or enable companies.

## Commands
```bash
./scout init                                   # create me/ files + .env from examples
./scout check                                  # validate config + key (run first when something's off)
./scout run [--dry-run] [--skip-fetch] [--limit N] [--only "A,B"]
./scout jobs [--status new|unscored|passing|applied|hidden|all] [--limit N] [--min-score S] [--search Q] [--company C] [--json]
./scout show ID [--json]
./scout mark ID [ID...] applied|hidden|new [--note TEXT]     # hidden = not interested; new = undo
./scout open ID
./scout test-filter [--sample N] [--json]      # free: random passes + rejects with reasons
./scout companies list|add|remove|enable|test [NAME] [URL] [--ats A --slug S]
./scout status [--json]
./scout serve [--port 8780]                    # local web UI, 127.0.0.1 only
```
- `--json` output is meant for you. Use it when reading results.
- A full `run` takes 3-5 minutes (fetching). Run it in the background if your Bash timeout is short.
- `--dry-run` fetches and filters but sends nothing to Jev, and prints the estimated cost. `--skip-fetch` reuses stored jobs, which makes it instant after editing filters or the profile.

## Rules
- Jev costs the user money (their key, `TYPESAFE_API_KEY` in `.env`). The daily cap in `me/profile.yaml` is a hard stop. Before a run that would score many jobs (first run, or after a profile edit), run `--dry-run` and tell the user the estimate.
- Editing the fields Jev reads in `me/profile.yaml` re-scores every scored job on the next run. Say so before editing.
- Editing `me/filters.yaml` is free. Check with `./scout test-filter`.
- Mark only the job ids the user named.
- Never print or commit `.env`, `me/` or `data/`; they're gitignored. Never put the user's name or contact details in the profile summary, since it's sent to Jev.
- Fetching only reads public job-board APIs. If a site answers with a bot challenge, the tool stops for that site. Don't work around it.

## Code map
Node.js (22.13+), ES modules, one dependency (`yaml`). SQLite is Node's built-in `node:sqlite`; HTTP is built-in `fetch`.
- `src/cli.js`: commands. `pipeline.js`: one run, with a lock file. `fetch.js`: feeds → DB.
- `filters.js`: static filter. `config.js`: loads and strictly validates the YAML files.
- `score.js`: Jev questions, state and formula. `jev.js`: API client, answer cache and daily spend ledger.
- `adapters/`: one module per job-board family (`boards.js`, `enterprise.js`, `bigtech.js`), `geo.js` for locations.
- `server.js` + `web/index.html`: UI. `db.js`: one table, `jobs`, holds everything: feed fields, `f_pass`/`f_reason`, `score`/`answers`, `mark`/`note`.
- Tests: `npm test` (offline).
