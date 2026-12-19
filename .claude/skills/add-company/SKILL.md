---
name: add-company
description: Add a company to jobscout-lite (or remove / re-enable one). Use when the user says "add <company>", "track <company>", "watch this careers page", gives a careers URL, or says "stop tracking <company>".
---

# Add, remove or enable a company

All changes go to `me/companies.yaml` through the CLI. Don't edit `companies.yaml` (the shipped list).

## Add

1. Check it isn't already there: `./scout companies list | grep -i <name>`. If it's listed as `off`, use `./scout companies enable "<Name>"`.
2. Try auto-detection with a careers URL if you have one (best), or the name alone:
   ```bash
   ./scout companies add "Acme" https://boards.greenhouse.io/acme
   ./scout companies add "Acme"            # probes Greenhouse, Lever, Ashby, SmartRecruiters with slug guesses
   ```
   It fetches for real and prints the job count and sample titles. Check the titles belong to that company, since a slug guess can hit a different company with the same name.
3. If detection fails, find the feed yourself. Open the company's careers page and look at where the "Apply" or job links point:
   - `boards.greenhouse.io/<slug>` or `job-boards.greenhouse.io/<slug>` → `--ats greenhouse --slug <slug>`
   - `jobs.lever.co/<slug>` → lever
   - `jobs.ashbyhq.com/<slug>` → ashby
   - `jobs.smartrecruiters.com/<slug>` → smartrecruiters
   - `<tenant>.wd<N>.myworkdayjobs.com/<site>` → `--ats workday --slug "<tenant>|wd<N>|<site>"` (Workday often blocks after a few requests)
   - Other supported systems (eightfold, phenom, icims, jobvite, oraclecloud, avature) take the slug formats documented in `src/adapters/enterprise.js` and `src/adapters/bigtech.js`.
   ```bash
   ./scout companies add "Acme" --ats lever --slug acme
   ```
4. Fetch it and see what passes: `./scout run --only "Acme"`, then `./scout jobs --company Acme`.

If the company has no public feed (custom careers site with no API), say so. Don't scrape around bot protection.

## Remove / enable

```bash
./scout companies remove "Acme"     # stops fetching; its jobs disappear from lists on the next run
./scout companies enable "NVIDIA"   # turn on a company that ships disabled (the Workday ones)
./scout companies test "Stripe"     # check that a feed still works
```
