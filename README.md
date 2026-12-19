# jobscout-lite

A small job-search tool you run on your own laptop when you want fresh jobs. It is not a server that runs all day.

1. **Fetch** open jobs from ~70 companies' public career feeds (Greenhouse, Lever, Ashby, SmartRecruiters and others). You can add more.
2. **Filter** them with your own free rules: title words, locations, maximum years asked.
3. **Score** the survivors with [Jev](https://typesafe.ai) against your profile, under a daily dollar cap.
4. **Review**: the best matches first. Mark each one *applied* or *not interested*, and it won't show up again.

It never applies, emails or messages anyone. You mostly drive it from Claude Code; there's also a small web page.

## What you need

- Node.js 22.13 or newer (`node --version`; get it from nodejs.org). The only package is `yaml`.
- Your resume
- A Jev (TypeSafe) API key. Scoring costs about $0.0001 per job. A first run scores a few hundred jobs (a few cents); later runs only score new postings.

## Setup (10 minutes)

```bash
git clone <this repo> && cd jobscout-lite
npm install
./scout init                      # creates me/profile.yaml, me/filters.yaml, .env
```
Windows: use `node scout <command>` instead of `./scout <command>`.
1. Put your Jev key in `.env` (`TYPESAFE_API_KEY=...`).
2. Make your profile and filters from your resume:
   - **Claude Code**: open this folder and say *"set me up, my resume is at ~/resume.pdf"* (runs the `setup-profile` skill).
   - **Any other LLM**: use the prompt in [examples/PROFILE_PROMPT.md](examples/PROFILE_PROMPT.md) and save the two files into `me/`.
   - **By hand**: edit `me/profile.yaml` and `me/filters.yaml` (the comments explain every field).
3. Check:
   ```bash
   ./scout check
   ./scout run --dry-run             # fetches + filters, shows how many jobs Jev would score and the cost. Free.
   ./scout test-filter               # random passes and rejects with reasons, to tune filters.yaml
   ```

## Use

```bash
./scout run                         # fetch -> filter -> Jev   (3-5 min)
./scout jobs                        # best new matches
./scout show 42                     # one job in full, with Jev's answers
./scout mark 42 applied             # or: hidden (not interested), new (undo)
./scout open 42                     # open the posting
./scout serve                       # web page: same list, Applied / Not interested buttons, Run button
```
With Claude Code, just say *"any new jobs?"* or *"mark 42 and 51 as applied"* (the `daily` skill).

Companies:
```bash
./scout companies list
./scout companies add "Acme" https://jobs.lever.co/acme    # or just a name: it tries to find the feed
./scout companies remove "Acme"
./scout companies enable "NVIDIA"                          # Workday companies ship off (they block bots quickly)
```

## How the score works

Jev answers six questions per job about you and the posting: overall fit (0-4), level fit (too junior / right / stretch / too senior), stack match (0-4), location fit (fits / unclear / doesn't fit), years required, and red flags (contract, agency...). The score (0-100) is mostly overall fit, then stack and level, scaled down when the location doesn't fit or there's a red flag. See `src/score.js`. Jobs under `min_score` (profile, default 40) are hidden from the list; see them with `./scout jobs --min-score 0`.

## Your data

- Everything stays in this folder: `me/` (profile, filters, your companies), `data/jobs.db`, `.env`. All are gitignored.
- Jev receives each posting (trimmed) plus your profile's summary, years, roles, skills and location preference. It never receives your name or contact details.
- Fetching only reads public job-board APIs, at a slow rate. If a site shows a bot challenge, that site is skipped for the run.

## Files

```
scout                 the CLI
companies.yaml        default company list (don't edit; use ./scout companies ...)
examples/             profile + filters templates, prompt for other LLMs
me/                   your files (gitignored)
data/                 database (gitignored)
src/                  code: cli, pipeline, fetch, filters, score, jev, server, adapters/, web/
test/                 offline tests (npm test)
.claude/skills/       setup-profile, daily, add-company (for Claude Code)
```
