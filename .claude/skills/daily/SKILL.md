---
name: daily
description: Run jobscout-lite and go through new jobs with the user. Use when the user says "run the job search", "any new jobs?", "check jobs", "daily run", "what should I apply to", or asks to mark jobs applied or not interested.
---

# Run + review

## Run

```bash
./scout check          # once per session: config and key are fine
./scout run            # fetch (~3-5 min) -> filter -> descriptions -> Jev. Prints a summary.
```
- Run it in the background if your tool times out after 2 minutes, and wait for it to finish.
- "Daily Jev cap reached" is fine: the rest get scored on the next run.
- Fetch errors for a few companies are normal (sites go down). Repeated errors for one company: `./scout companies test "<Name>"`.
- Exit code 3 means another run is going (maybe from the web UI). Wait.
- Exit code 1 with `ERROR: Jev not run` means jobs were fetched and filtered but not scored (usually a missing or bad `TYPESAFE_API_KEY` in `.env`). Tell the user; don't report it as a successful run. A dry run prints `WARNING:` for a missing key.

## Review

```bash
./scout jobs --json --limit 20       # best first: id, score, title, company, location, jev summary
./scout show <id> --json             # full description + Jev answers
```
Present a compact list: score, title, company, location, and one line on why (Jev's fit, level and location). Flag anything with `level: too_senior`, `location: does_not_fit` or a high red flag.

Then act on what the user says:
```bash
./scout mark 12 31 40 applied --note "referral from X"
./scout mark 7 9 hidden              # not interested: never shown again
./scout mark 7 new                   # undo
./scout open 12                      # open the posting in the browser
```
Mark only the ids the user named.

## Other useful views

```bash
./scout jobs --status applied        # what they applied to
./scout jobs --min-score 0           # include low scores
./scout jobs --status unscored       # passed the filter, not scored yet (cap reached)
./scout jobs --search "remote"
./scout status                       # counts, spend today, fetch errors
./scout serve                        # web page with the same list and buttons
```

If many results are clearly wrong (wrong field, wrong place), the filter is too loose. Tighten `me/filters.yaml` with `./scout test-filter`, then `./scout run --skip-fetch`. If good jobs score low, improve `me/profile.yaml` (summary, target_roles, skills). That re-scores everything already scored on the next run, at a small Jev cost, so say that first.
